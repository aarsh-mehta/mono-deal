/**
 * Geometry of the phone hand (DragPeekHand): a fan of `n` cards on a rail
 * `railW` layout px wide. Cards overlap, each tilted a little more than the
 * one before it from the middle out; peeking one lifts it, un-tilts it and
 * slides the others aside.
 *
 * Pure, so the rules can be tested: whatever the hand size and rail width, the
 * fan fits the rail (as far as the minimum overlap allows) and every card keeps
 * a strip of itself on top for a finger to land on, peeked or not.
 */

/** The rail's margin, each side. */
export const SIDE_MARGIN = 8;
/** The outermost card never leans more than this (degrees). */
export const MAX_TILT = 8;
/** Tilt per card from the middle, for a small hand. */
export const TILT_STEP = 1.6;
/** Neighbouring cards are at least this far apart (layout px): a card's tappable strip. */
export const MIN_OVERLAP = 10;
/** ...and at most this, however much room there is. */
export const MAX_OVERLAP = 56;
/** While a card is peeked, neighbours stay at least this far apart (or their overlap, if less). */
export const MIN_STEP = 16;

export interface PeekFan {
  /** Degrees of tilt per card from the middle. */
  tiltStep: number;
  /** Distance between neighbouring card centres, at rest. */
  overlap: number;
  /** How far the cards `d` places from the peeked one slide aside, d = 0..n. */
  pushes: number[];
  /** Dense fan: the cards right of the peek stack nearest-on-top while one is peeked. */
  stackTowardPeek: boolean;
  /** How far a card at index `i` sits from the middle of the rail at rest (layout px). */
  baseX: (i: number) => number;
  /** How far the outer cards' top corners swing out with their tilt. */
  swing: number;
}

export function peekFan({
  n,
  railW,
  cardWidth,
  cardHeight,
}: {
  n: number;
  railW: number;
  cardWidth: number;
  cardHeight: number;
}): PeekFan {
  const mid = (n - 1) / 2;
  const tiltStep = Math.min(TILT_STEP, mid > 0 ? MAX_TILT / mid : TILT_STEP);
  const swing = cardHeight * Math.sin((mid * tiltStep * Math.PI) / 180);
  const effective = Math.max(220, railW - 2 * SIDE_MARGIN);
  const pushHeadroom = Math.min(cardWidth * 0.45, effective * 0.12);
  const overlap =
    n <= 1
      ? 0
      : Math.max(
          MIN_OVERLAP,
          Math.min(
            MAX_OVERLAP,
            (effective - cardWidth - pushHeadroom * 2 - swing * 2) / (n - 1),
          ),
        );
  const minPush = Math.max(0, cardWidth * 0.3 - overlap + 8);
  const pushAmount = Math.max(minPush, Math.min(overlap * 0.9 + 12, pushHeadroom));

  // The push fades with distance, but never faster than the overlap can spare:
  // in a dense hand a quick fade would squeeze the cards beside the peek into
  // the one on top of them, leaving nothing of them to touch.
  const minStep = Math.min(overlap, MIN_STEP);
  const pushes: number[] = [0];
  for (let d = 1; d <= n; d++) {
    const faded = pushAmount / Math.max(1, d * 0.6);
    pushes.push(d === 1 ? faded : Math.max(faded, pushes[d - 1] - (overlap - minStep)));
  }
  // Each card overlaps the one before it, so to the right of the peeked card
  // the nearest ones would be buried between it and their own neighbour once
  // the fan is dense.
  const stackTowardPeek = n > 2 && 2 * overlap + pushes[2] < cardWidth + minStep;

  return { tiltStep, overlap, pushes, stackTowardPeek, baseX: (i) => (i - mid) * overlap, swing };
}

/** A card's x offset from the rail's middle with card `peek` peeked (null: none). */
export function fanX(fan: PeekFan, i: number, peek: number | null): number {
  const x = fan.baseX(i);
  if (peek == null || i === peek) return x;
  const dist = i - peek;
  return x + (dist > 0 ? 1 : -1) * fan.pushes[Math.abs(dist)];
}

/** A card's stacking order with card `peek` peeked: higher is on top. */
export function fanZ(fan: PeekFan, i: number, peek: number | null): number {
  if (peek == null) return i;
  if (i === peek) return 100;
  const dist = i - peek;
  return dist > 0 && fan.stackTowardPeek ? 100 - dist : i;
}
