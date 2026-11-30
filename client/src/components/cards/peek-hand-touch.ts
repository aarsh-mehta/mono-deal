// Touch gesture for the phone hand (DragPeekHand): press a card to peek it,
// slide along the rail to scrub the peek, pull a card up and it detaches and
// follows the finger to a [data-touch-drop] zone.
//
// Written as a plain controller rather than component state because a touch
// outlives renders: the table re-renders every second (the turn clock) and
// whenever the hand changes, while a finger is still down. The rules it keeps:
//
//  - One finger owns the gesture, by Touch.identifier. Touch events carry
//    every finger on the screen, and a second one (the thumb holding the
//    phone, a palm) must neither steer the card nor end the gesture.
//  - Nothing here writes a card's `transform`. React renders the slot
//    transform, and React writes a style only when its value changes, so an
//    inline transform left on an element is never put right (that is how a
//    card ended up stranded in mid-air). A lifted card moves by the CSS
//    variables --lift-x / --lift-y, which that transform adds, and is flagged
//    with data-lifting / data-dropped (see index.css). Taking them off is all
//    it takes for the card to be where React put it.
//  - move / end / cancel are listened for on the document for as long as a
//    gesture lasts, not on the card, so they still arrive when the finger
//    leaves the card, and the gesture ends however the touch does: lifted,
//    cancelled by the system, or the card removed from under it.
//  - settle() sends every card that is not held by a gesture (or waiting out
//    a drop) back to its slot. It runs after every gesture, on every render,
//    at every new touch, and when the page is hidden or rotated, so a card
//    cannot stay displaced.

import {
  findDropZoneAt,
  setActiveDropZone,
  type TouchDropSpec,
} from "../../utils/drop-zone";
import { zoomScaleOf } from "../../utils/zoom-scale";

/** Movement (screen px) before the gesture is told apart. */
const AXIS_DECISION_PX = 10;
/** At that point a pull this steep (rise / run) lifts the card; flatter scrubs. */
const LIFT_SLOPE = 0.5;
/** A scrub that has risen this far (screen px)... */
const PROMOTE_UP_PX = 24;
/** ...and is not merely a slide (rise / run) becomes a lift. */
const PROMOTE_SLOPE = 0.25;
/** A dropped card whose play was refused comes back after this. */
export const DROP_RESTORE_MS = 2000;

type Kind = "pending" | "horizontal" | "lift";

interface Gesture {
  touchId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  /** The card the finger went down on. */
  idx: number;
  id: string;
  kind: Kind;
  lift: {
    id: string;
    el: HTMLElement;
    /** The screen point of the card that stays under the finger. */
    baseX: number;
    baseY: number;
  } | null;
  /** Drop zone currently highlighted. */
  zone: HTMLElement | null;
}

/** What the hand gives the controller; read afresh on every use. */
export interface PeekHandHost {
  cardCount(): number;
  cardEl(i: number): HTMLElement | null;
  idAt(i: number): string | undefined;
  /** The card currently peeked. */
  hovered(): number | null;
  /** Peek card `i`: a finger went down on it. */
  peekIndex(i: number): void;
  /** Scrub: peek whichever card is under screen x. */
  peekAtX(clientX: number): void;
  /** The lifted card changed (null: none). */
  liftedChanged(id: string | null): void;
  onLiftStart(id: string): void;
  onDrop(id: string, spec: TouchDropSpec): void;
  /** A lift ended, dropped or not. */
  onLiftEnd(): void;
}

/** What a DOM Touch and a React one have in common. */
interface TouchLike {
  identifier: number;
  clientX: number;
  clientY: number;
}

function touchById(list: ArrayLike<TouchLike>, id: number): TouchLike | null {
  for (let i = 0; i < list.length; i++) {
    if (list[i].identifier === id) return list[i];
  }
  return null;
}

export class PeekHandTouch {
  private g: Gesture | null = null;
  private readonly drops = new Map<
    HTMLElement,
    { fade: Animation | null; timer: ReturnType<typeof setTimeout> }
  >();

  private readonly host: () => PeekHandHost;

  constructor(host: () => PeekHandHost) {
    this.host = host;
  }

  // ── Entry points ────────────────────────────────────────────────────

  /** `onTouchStart` of card `i`. */
  touchStart(e: React.TouchEvent, i: number): void {
    const t = e.changedTouches[0];
    if (!t) return;
    const cur = this.g;
    if (cur) {
      // A gesture that is going on (its finger still down) is not taken over
      // by a second finger once it has been decided: the thumb that holds the
      // phone must not steer it. One that never moved is a finger resting on
      // a card, and the new finger replaces it.
      const held = touchById(e.touches, cur.touchId);
      if (held && cur.kind !== "pending") return;
      // (Or its finger is gone and the end never came: clean up.)
      this.finish(null);
    }

    const h = this.host();
    const id = h.idAt(i);
    if (!id) return;
    const el = h.cardEl(i);
    if (el) this.restoreDropped(el); // touching a dropped card takes it back
    this.settle();

    this.g = {
      touchId: t.identifier,
      startX: t.clientX,
      startY: t.clientY,
      x: t.clientX,
      y: t.clientY,
      idx: i,
      id,
      kind: "pending",
      lift: null,
      zone: null,
    };
    h.peekIndex(i);
    this.listen(true);
  }

  /** The page was hidden or rotated, a dialog opened: drop the gesture. */
  cancel(): void {
    this.finish(null);
  }

  /** Every card not held by a gesture or waiting out a drop goes home. */
  settle(): void {
    const h = this.host();
    const held = this.g?.lift?.el ?? null;
    for (let i = 0; i < h.cardCount(); i++) {
      const el = h.cardEl(i);
      if (!el || el === held || this.drops.has(el)) continue;
      this.clearLift(el);
    }
  }

  /** The hand's cards changed: a gesture on a card that is gone ends. */
  syncCards(): void {
    const g = this.g;
    if (!g) return;
    const h = this.host();
    const present = new Set<string>();
    for (let i = 0; i < h.cardCount(); i++) {
      const id = h.idAt(i);
      if (id) present.add(id);
    }
    if (!present.has(g.lift ? g.lift.id : g.id)) this.finish(null);
  }

  dispose(): void {
    this.finish(null);
    this.drops.forEach(({ fade, timer }) => {
      clearTimeout(timer);
      fade?.cancel();
    });
    this.drops.clear();
  }

  // ── Document listeners, for as long as a finger owns a gesture ──────

  private listen(on: boolean): void {
    if (on) {
      // Not passive: a lifted card must stop the page from panning or bouncing.
      document.addEventListener("touchmove", this.onMove, { passive: false });
      document.addEventListener("touchend", this.onEnd, { passive: false });
      document.addEventListener("touchcancel", this.onCancel);
    } else {
      document.removeEventListener("touchmove", this.onMove);
      document.removeEventListener("touchend", this.onEnd);
      document.removeEventListener("touchcancel", this.onCancel);
    }
  }

  private readonly onMove = (e: TouchEvent): void => {
    const g = this.g;
    if (!g) return;
    const t = touchById(e.touches, g.touchId);
    if (!t) return; // another finger moved
    g.x = t.clientX;
    g.y = t.clientY;
    const dx = g.x - g.startX;
    const dy = g.y - g.startY;
    const h = this.host();

    if (g.kind === "pending") {
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);
      if (adx > AXIS_DECISION_PX || ady > AXIS_DECISION_PX) {
        if (dy < 0 && ady >= adx * LIFT_SLOPE) this.startLift(g, false);
        else g.kind = "horizontal";
      }
    } else if (g.kind === "horizontal") {
      // A pull toward a zone that began as a slide (the bank can be well off
      // to the side of the card) turns into a lift once it has really risen.
      if (-dy >= PROMOTE_UP_PX && -dy >= Math.abs(dx) * PROMOTE_SLOPE) {
        this.startLift(g, true);
      }
    }

    if (g.kind === "lift" && g.lift) {
      this.place(g);
      const zone = findDropZoneAt(g.x, g.y);
      this.setZone(g, zone?.el ?? null);
      if (e.cancelable) e.preventDefault();
    } else if (g.kind === "horizontal") {
      // (Not prevented: a tap that wandered a little must still click.)
      h.peekAtX(g.x);
    }
  };

  private readonly onEnd = (e: TouchEvent): void => {
    const g = this.g;
    if (!g) return;
    const t = touchById(e.changedTouches, g.touchId);
    if (!t) {
      // Another finger lifted. If ours is not on the screen either, its end
      // was lost.
      if (!touchById(e.touches, g.touchId)) this.finish(null);
      return;
    }
    // A drag that ends must not turn into a tap (a click would play the card
    // again, or open its dialog).
    if (g.kind === "lift" && e.cancelable) e.preventDefault();
    this.finish(t);
  };

  private readonly onCancel = (e: TouchEvent): void => {
    const g = this.g;
    if (!g) return;
    if (touchById(e.changedTouches, g.touchId) || !touchById(e.touches, g.touchId)) {
      this.finish(null);
    }
  };

  // ── Lifting and letting go ──────────────────────────────────────────

  private startLift(g: Gesture, fromScrub: boolean): void {
    const h = this.host();
    // After a scrub the card under the finger is the peeked one.
    const idx = fromScrub ? (h.hovered() ?? g.idx) : g.idx;
    const el = h.cardEl(idx);
    const id = h.idAt(idx);
    if (!el || !id) {
      g.kind = "horizontal";
      return;
    }
    let baseX = g.startX;
    let baseY = g.startY;
    if (idx !== g.idx) {
      // Not the card the finger went down on: it comes to the finger.
      const r = el.getBoundingClientRect();
      baseX = r.left + r.width / 2;
      baseY = r.top + r.height / 2;
    }
    g.kind = "lift";
    g.lift = { id, el, baseX, baseY };
    el.setAttribute("data-lifting", "");
    h.liftedChanged(id);
    h.onLiftStart(id);
  }

  /** Put the lifted card where the finger has taken it (layout px). */
  private place(g: Gesture): void {
    const { el, baseX, baseY } = g.lift!;
    const k = zoomScaleOf(el); // the finger moves in screen px, the card in layout px
    el.style.setProperty("--lift-x", `${(g.x - baseX) / k}px`);
    el.style.setProperty("--lift-y", `${(g.y - baseY) / k}px`);
  }

  private setZone(g: Gesture, next: HTMLElement | null): void {
    setActiveDropZone(g.zone, next);
    g.zone = next;
  }

  /**
   * End the gesture. `end` is the touch that lifted off (the card is dropped
   * where it is, if that is a zone); null is a cancel: the card goes home.
   */
  private finish(end: TouchLike | null): void {
    const g = this.g;
    if (!g) return;
    this.g = null;
    this.listen(false);
    this.setZone(g, null);
    if (!g.lift) {
      this.settle();
      return;
    }

    const h = this.host();
    const { el, id } = g.lift;
    const zone = end ? findDropZoneAt(end.clientX, end.clientY) : null;
    if (zone) {
      // Dropped: fade out where it was let go instead of flying back into the
      // hand while the play is on its way to the server. It must not catch
      // taps meant for the table while it is invisible.
      el.removeAttribute("data-lifting");
      el.setAttribute("data-dropped", "");
      const fade =
        typeof el.animate === "function"
          ? el.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: 120,
              easing: "ease-out",
            })
          : null;
      // If it is still in the hand after this (the play was refused) it
      // returns to its slot.
      const timer = setTimeout(() => this.restoreDropped(el), DROP_RESTORE_MS);
      this.drops.set(el, { fade, timer });
      const spec = zone.spec;
      Promise.resolve().then(() => h.onDrop(id, spec));
    } else {
      this.clearLift(el); // the CSS transition glides it back
    }
    h.liftedChanged(null);
    h.onLiftEnd();
    this.settle();
  }

  private restoreDropped(el: HTMLElement): void {
    const pending = this.drops.get(el);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.fade?.cancel();
    this.drops.delete(el);
    el.removeAttribute("data-dropped");
    this.clearLift(el);
  }

  private clearLift(el: HTMLElement): void {
    el.removeAttribute("data-lifting");
    el.style.removeProperty("--lift-x");
    el.style.removeProperty("--lift-y");
  }
}
