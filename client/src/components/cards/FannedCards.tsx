import { useState, useEffect, useRef, useLayoutEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import type { Card } from "../../types/game";
import { GameCard, CardBack } from "./GameCard";
import { CARD_ASPECT } from "./design/constants";
import { useHaptics } from "../../hooks/useHaptics";
import { zoomScaleOf } from "../../utils/zoom-scale";
import { useI18n } from "../../i18n";
import { PeekHandTouch } from "./peek-hand-touch";
import { fanX, fanZ, peekFan } from "../../utils/peek-fan";
import type { TouchDropSpec } from "../../utils/drop-zone";

// ────────────────────────────────────────────────────────────────────
// FannedCards — collapsed-by-default fan that expands on hover/tap.
// Used in compact card displays (player areas, end-game stats, etc.).
// ────────────────────────────────────────────────────────────────────

interface FannedCardsProps {
  cards: Card[];
  cardWidth?: number; // Target card width (will scale down if needed)
  showBacks?: boolean;
  maxVisible?: number;
  onCardClick?: (card: Card) => void;
  onPointerDown?: (e: React.PointerEvent, card: Card) => void;
  draggable?: (card: Card) => boolean;
  orientation?: "top" | "bottom";
  getCardOrientation?: (card: Card) => "top" | "bottom" | undefined;
  useSocialistTheme?: boolean;
}

export function FannedCards({
  cards,
  cardWidth: targetCardWidth = 96, // Default target width
  showBacks = false,
  maxVisible = 10,
  onCardClick,
  onPointerDown,
  draggable,
  orientation,
  getCardOrientation,
  useSocialistTheme = false,
}: FannedCardsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [isHovered, setIsHovered] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [collapseTimeout, setCollapseTimeout] = useState<number | null>(null);
  const [isTouchDevice, setIsTouchDevice] = useState(false);

  const cardCount = cards.length;
  const visibleCount = Math.min(cardCount, maxVisible);

  // Detect touch device
  useEffect(() => {
    setIsTouchDevice(
      "ontouchstart" in window || navigator.maxTouchPoints > 0,
    );
  }, []);

  // Card dimensions (the card design's aspect, CARD_ASPECT)
  const CARD_WIDTH = targetCardWidth;
  const CARD_HEIGHT = Math.round(targetCardWidth * CARD_ASPECT);
  const COLLAPSED_SPREAD = targetCardWidth * 0.125; // 12.5% of card width
  const EXPANDED_SPREAD = CARD_WIDTH + 4;
  const spread = isHovered || isExpanded ? EXPANDED_SPREAD : COLLAPSED_SPREAD;

  // Calculate scale to fit container
  useEffect(() => {
    if (!containerRef.current || visibleCount === 0) return;

    const updateScale = () => {
      const containerWidth = containerRef.current!.offsetWidth;
      const requiredWidth = CARD_WIDTH + (visibleCount - 1) * COLLAPSED_SPREAD;
      const newScale = Math.min(1, containerWidth / requiredWidth);
      setScale(newScale);
    };

    updateScale();
    window.addEventListener("resize", updateScale);
    return () => window.removeEventListener("resize", updateScale);
  }, [visibleCount, CARD_WIDTH, COLLAPSED_SPREAD]);

  const scaledCardWidth = CARD_WIDTH * scale;
  const scaledCardHeight = CARD_HEIGHT * scale;
  const scaledSpread = spread * scale;

  // Handle tap to expand on mobile
  const handleTap = () => {
    if (!isTouchDevice) return;

    if (isExpanded) {
      return;
    }

    setIsExpanded(true);
    if (collapseTimeout) {
      window.clearTimeout(collapseTimeout);
    }
    const timeout = window.setTimeout(() => {
      setIsExpanded(false);
    }, 3000);
    setCollapseTimeout(timeout);
  };

  const handleCardClick = (card: Card) => {
    if (isTouchDevice && !isExpanded) {
      handleTap();
      return;
    }
    if (onCardClick) {
      onCardClick(card);
    }
  };

  const getTransform = (index: number) => {
    const totalWidth = (visibleCount - 1) * scaledSpread;
    const centerOffset = -totalWidth / 2;
    const x = centerOffset + index * scaledSpread;

    return {
      x,
      y: 0,
      rotate: 0,
      scale: 1,
      zIndex: isHovered || isExpanded ? 100 + index : index,
    };
  };

  if (cardCount === 0) return null;

  const containerWidth =
    scaledCardWidth + (visibleCount - 1) * (COLLAPSED_SPREAD * scale);

  return (
    <div
      ref={containerRef}
      className="relative flex items-center justify-center w-full"
      style={{
        minWidth: `${containerWidth}px`,
        height: `${scaledCardHeight}px`,
        zIndex: isHovered || isExpanded ? 100 : "auto",
      }}
      onMouseEnter={() => !isTouchDevice && setIsHovered(true)}
      onMouseLeave={() => !isTouchDevice && setIsHovered(false)}
      onClick={handleTap}
    >
      {cards.slice(0, maxVisible).map((card, index) => {
        const isDraggable = draggable ? draggable(card) : false;
        return (
          <motion.div
            key={card.id}
            className={`absolute ${isDraggable ? "cursor-grab active:cursor-grabbing touch-none" : ""}`}
            initial={{ opacity: 1 }}
            animate={getTransform(index)}
            transition={{ type: "spring", stiffness: 300, damping: 25 }}
            onPointerDown={
              isDraggable && onPointerDown
                ? (e) => onPointerDown(e as unknown as React.PointerEvent, card)
                : undefined
            }
            style={{
              transformOrigin: "center center",
              left: "50%",
              top: "50%",
              marginLeft: `${-scaledCardWidth / 2}px`,
              marginTop: `${-scaledCardHeight / 2}px`,
            }}
          >
            {showBacks ? (
              <CardBack
                scale={scale}
                useSocialistTheme={useSocialistTheme}
                width={CARD_WIDTH}
              />
            ) : (
              <GameCard
                card={card}
                onClick={onCardClick ? () => handleCardClick(card) : undefined}
                orientation={
                  getCardOrientation ? getCardOrientation(card) : orientation
                }
                scale={scale}
                useSocialistTheme={useSocialistTheme}
                width={CARD_WIDTH}
              />
            )}
          </motion.div>
        );
      })}

      {cardCount > maxVisible && (
        <div className="absolute -bottom-2 -right-2 bg-gray-800 text-white text-xs font-bold rounded-full w-6 h-6 flex items-center justify-center shadow-lg border-2 border-white z-50">
          +{cardCount - maxVisible}
        </div>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// HoverFanHand — desktop hand display.
// Cards arc-fan along the bottom. As the cursor moves over the rail,
// the nearest card is "peeked": lifted, un-rotated, vertically centered
// in the fan. Non-peeked neighbors slide aside to make room.
// Spread is dynamic — more cards = tighter spacing — so the whole fan
// always fits within its container at any count.
// ────────────────────────────────────────────────────────────────────

export interface HandRenderItem {
  id: string;
  /** Pre-rendered card element (caller controls width/orientation/disabled). */
  node: React.ReactNode;
  /** Shown in place of `node` while the card is peeked: a larger render, so its
   *  full face (rent table and all) can be read. Desktop hover fan only. */
  peekNode?: React.ReactNode;
  /** Whether this card is legal to play this turn. Drives illegal styling AND blocks drag/click. */
  legal?: boolean;
  /** Whether this card can be dragged. */
  draggable?: boolean;
  onClick?: () => void;
  /** Pointer-based drag initiation (replaces HTML5 drag). */
  onPointerDown?: (e: React.PointerEvent) => void;
}

interface HoverFanHandProps {
  items: HandRenderItem[];
  spread?: number | null;
  selectedId?: string | null;
  cardWidth?: number;
  cardHeight?: number;
  /** Initial peek (0-indexed) for screenshots / non-pointer devices. */
  peekedDefault?: number | null;
  /** When this prop changes, the hand un-peeks. Wire it to a counter that
   *  ticks whenever a card is played, a dialog opens, etc. */
  resetSignal?: number | string | null;
}

/**
 * Hand of cards that "peeks" the nearest card under the cursor.
 *
 * @param items list of cards to render with per-card drag/click hooks
 * @param spread base px between fan centers (auto if null)
 * @param selectedId card id rendered "selected"
 * @param cardWidth card width in px (default 116 — desktop large)
 * @param cardHeight card height in px (default 116 * CARD_ASPECT)
 */
export function HoverFanHand({
  items,
  spread = null,
  selectedId = null,
  cardWidth = 116,
  cardHeight = Math.round(116 * CARD_ASPECT),
  peekedDefault = null,
  resetSignal = null,
}: HoverFanHandProps) {
  const n = items.length;
  const mid = (n - 1) / 2;
  const railRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<number | null>(peekedDefault);

  useEffect(() => {
    setHovered(peekedDefault);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: only react to resetSignal
  }, [resetSignal]);
  const [railW, setRailW] = useState(700);

  const fanHeight = cardHeight + 44;

  // Measure rail width via ResizeObserver so the fan fits at any container size.
  useLayoutEffect(() => {
    const el = railRef.current;
    if (!el) return;
    // Layout width, not getBoundingClientRect: inside ZoomToFit the rail is
    // drawn scaled and the fan is laid out in unscaled px.
    const measure = () => setRailW(el.offsetWidth || 700);
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const sideMargin = 12;
  const effective = Math.max(240, railW - 2 * sideMargin);
  const pushHeadroom = Math.min(cardWidth * 0.45, effective * 0.12);
  const fitSpread =
    n <= 1 ? 0 : (effective - cardWidth - pushHeadroom * 2) / (n - 1);
  const fallbackSpread = Math.max(34, 96 - n * 5);
  const requested = spread != null ? spread : fallbackSpread;
  const baseSpread = Math.max(20, Math.min(requested, fitSpread));
  const tiltStep = 2.2;
  const minPush = Math.max(0, cardWidth * 0.3 - baseSpread + 8);
  const pushAmount = Math.max(minPush, Math.min(baseSpread * 0.9 + 12, pushHeadroom));
  const cardLift = (fanHeight - cardHeight) / 2 + 6;

  const onMove = (e: React.MouseEvent) => {
    const el = railRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // Screen px to layout px (the rail may be scaled by ZoomToFit).
    const x = (e.clientX - r.left) / zoomScaleOf(el);
    const center = el.offsetWidth / 2;
    const offsetFromCenter = x - center;
    const i = Math.round(offsetFromCenter / Math.max(1, baseSpread) + mid);
    setHovered(Math.max(0, Math.min(n - 1, i)));
  };

  return (
    <div
      ref={railRef}
      data-fan-hand
      style={{
        position: "relative",
        height: fanHeight,
        width: "100%",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
      }}
      onMouseMove={onMove}
      onMouseLeave={() => setHovered(peekedDefault)}
    >
      <AnimatePresence initial={false}>
        {items.map((item, i) => {
          const off = i - mid;
          const tilt = off * tiltStep;
          let x = off * baseSpread;
          let y = Math.abs(off) * 2;
          let extraTilt = 0;
          let z = i;

          if (hovered != null) {
            if (i === hovered) {
              // A card that opens to a larger face grows upward from the rail's
              // bottom instead of lifting too, so it does not cover the turn row.
              y -= item.peekNode ? 0 : cardLift;
              extraTilt = -tilt;
              z = 100;
            } else {
              const dist = i - hovered;
              const sign = dist > 0 ? 1 : -1;
              const falloff = 1 / Math.max(1, Math.abs(dist) * 0.6);
              x += sign * pushAmount * falloff;
            }
          } else if (selectedId === item.id) {
            y -= cardLift * 0.6;
          }

          return (
            <motion.div
              key={item.id}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onMouseEnter={() => setHovered(i)}
              style={{
                position: "absolute",
                bottom: 0,
                left: "50%",
                transform: `translateX(calc(-50% + ${x}px)) translateY(${y}px) rotate(${tilt + extraTilt}deg)`,
                transformOrigin: "bottom center",
                zIndex: z,
                transition:
                  "transform var(--d-base, 220ms) var(--ease-out-soft, cubic-bezier(.22,.9,.32,1))",
                filter:
                  hovered != null && hovered !== i
                    ? "brightness(0.88)"
                    : "none",
              }}
            >
              <div
                onClick={item.onClick}
                onPointerDown={item.draggable ? item.onPointerDown : undefined}
                style={{
                  touchAction: item.draggable ? "none" : undefined,
                  cursor: item.onClick || item.draggable ? "pointer" : "default",
                }}
              >
                {i === hovered && item.peekNode ? item.peekNode : item.node}
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// DragPeekHand — mobile/touch hand display.
// Horizontal rail. Touch a card → it peeks. Slide sideways → peek
// follows the finger across cards. Pull up (straight or at a slant, or a
// slide that has risen far enough) → the card detaches and follows the
// finger freely in 2D. Release over a [data-touch-drop] zone → the drop
// dispatches via onTouchDrop. Release elsewhere → the card goes home. A
// plain tap → onClick. The gesture itself lives in peek-hand-touch.ts.
// ────────────────────────────────────────────────────────────────────

// TouchDropSpec and findDropZoneAt are now in ../../utils/drop-zone.ts
// Re-export TouchDropSpec for consumers that imported from here.
export type { TouchDropSpec } from "../../utils/drop-zone";

interface DragPeekHandProps {
  items: HandRenderItem[];
  peekedIdx?: number | null;
  selectedId?: string | null;
  cardWidth?: number;
  cardHeight?: number;
  /** When this prop changes, the hand un-peeks. Wire it to a counter that
   *  ticks whenever a card is played, a dialog opens, etc. so the lifted
   *  card returns to its slot. */
  resetSignal?: number | string | null;
  /** Fired when the user releases a dragged card over a drop zone. The
   *  spec comes from the zone's `data-touch-drop` attribute. */
  onTouchDrop?: (item: HandRenderItem, spec: TouchDropSpec) => void;
  /** Fired when a touch-drag enters lift mode (so the parent can mark
   *  the global "dragging" state, the same way HTML5 drag does on
   *  desktop). */
  onTouchDragStart?: (item: HandRenderItem) => void;
  /** Fired on touchend regardless of whether a drop happened. */
  onTouchDragEnd?: () => void;
}

export function DragPeekHand({
  items,
  peekedIdx = null,
  selectedId = null,
  cardWidth = 96,
  cardHeight = Math.round(96 * CARD_ASPECT),
  resetSignal = null,
  onTouchDrop,
  onTouchDragStart,
  onTouchDragEnd,
}: DragPeekHandProps) {
  const { t } = useI18n();
  const n = items.length;
  const mid = (n - 1) / 2;
  const railRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<number | null>(peekedIdx);
  const { haptic } = useHaptics();

  // The peeked card, kept in a ref too: the touch gesture reads it between
  // renders. A peek past the end (the hand shrank) is no peek.
  const hoveredRef = useRef<number | null>(peekedIdx);
  const peek = hovered != null && hovered >= 0 && hovered < n ? hovered : null;

  // Track the last index we fired a peek-tap haptic on so we only
  // pulse when the peek SLOT actually changes — not on every
  // touchmove that lands on the same card.
  const lastHapticIdx = useRef<number | null>(peekedIdx ?? null);

  const setPeek = (next: number | null, buzz = false) => {
    // Don't pulse on the very first peek of the gesture — only when the
    // user crosses from one card to another. Use the smallest tier
    // ("micro") since these fire repeatedly across a scrub gesture and
    // would otherwise feel noisy.
    if (
      buzz &&
      next != null &&
      next !== lastHapticIdx.current &&
      lastHapticIdx.current != null
    ) {
      haptic("micro");
    }
    lastHapticIdx.current = next;
    hoveredRef.current = next;
    setHovered(next);
  };

  const [railW, setRailW] = useState(360);

  useLayoutEffect(() => {
    const el = railRef.current;
    if (!el) return;
    const measure = () => setRailW(el.offsetWidth || 360); // layout px, see above
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  // The fan always fits the rail, whatever the hand size and rail width, and
  // every card keeps a strip on top to touch (see peek-fan.ts).
  const fan = peekFan({ n, railW, cardWidth, cardHeight });
  const { tiltStep, overlap } = fan;
  const railHeight = cardHeight + 24;
  const cardLift = (railHeight - cardHeight) / 2;

  // ─── Touch gesture ────────────────────────────────────────────────
  // HTML5 drag is disabled (kills the ghost during peek scrubs) and the
  // gesture is run by PeekHandTouch (peek-hand-touch.ts), which explains
  // the rules: press peeks a card, a slide scrubs the peek, a pull lifts the
  // card to a [data-touch-drop] zone, a plain tap falls through to the
  // card's onClick (tap to play).
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [liftedId, setLiftedId] = useState<string | null>(null);

  const itemsRef = useRef(items);
  const nRef = useRef(n);
  const cbRef = useRef({ onTouchDrop, onTouchDragStart, onTouchDragEnd });
  const peekAtXRef = useRef<(x: number) => void>(() => {});
  useLayoutEffect(() => {
    itemsRef.current = items;
    nRef.current = n;
    cbRef.current = { onTouchDrop, onTouchDragStart, onTouchDragEnd };
    // Update peek index from a clientX coordinate (cross-card scrub).
    peekAtXRef.current = (clientX: number) => {
      const el = railRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      // Screen px to layout px (the rail may be scaled by ZoomToFit).
      const x = (clientX - r.left) / zoomScaleOf(el);
      const center = el.offsetWidth / 2;
      const i = Math.round((x - center) / Math.max(1, overlap) + mid);
      setPeek(Math.max(0, Math.min(nRef.current - 1, i)), true);
    };
  });

  const touchRef = useRef<PeekHandTouch | null>(null);
  if (!touchRef.current) {
    touchRef.current = new PeekHandTouch(() => ({
      cardCount: () => nRef.current,
      cardEl: (i) => cardRefs.current[i] ?? null,
      idAt: (i) => itemsRef.current[i]?.id,
      hovered: () => hoveredRef.current,
      peekIndex: (i) => setPeek(i),
      peekAtX: (x) => peekAtXRef.current(x),
      liftedChanged: setLiftedId,
      onLiftStart: (id) => {
        const item = itemsRef.current.find((it) => it.id === id);
        if (item) cbRef.current.onTouchDragStart?.(item);
      },
      onDrop: (id, spec) => {
        const item = itemsRef.current.find((it) => it.id === id);
        if (item) cbRef.current.onTouchDrop?.(item, spec);
      },
      onLiftEnd: () => cbRef.current.onTouchDragEnd?.(),
    }));
  }
  const touch = touchRef.current;

  // Clear peek state when resetSignal changes (parent triggers it on play /
  // dialog open), and let go of any gesture.
  useEffect(() => {
    touch.cancel();
    setPeek(peekedIdx);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: only react to resetSignal
  }, [resetSignal]);

  // Whatever a render leaves: a gesture on a card that is gone ends, and no
  // card is left off its slot.
  useLayoutEffect(() => {
    touch.syncCards();
    touch.settle();
  });

  // Not a touch event, but the end of the gesture all the same: the page is
  // hidden, the phone turned, the app switched.
  useEffect(() => {
    const stop = () => touch.cancel();
    const settle = () => touch.settle();
    const onVisibility = () => {
      if (document.visibilityState !== "visible") stop();
    };
    window.addEventListener("pagehide", stop);
    window.addEventListener("orientationchange", stop);
    window.addEventListener("resize", settle);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("orientationchange", stop);
      window.removeEventListener("resize", settle);
      document.removeEventListener("visibilitychange", onVisibility);
      touch.dispose();
    };
  }, [touch]);

  const onMouseMove = (e: React.MouseEvent) => peekAtXRef.current(e.clientX);

  return (
    <div
      ref={railRef}
      data-peek-hand
      style={{
        position: "relative",
        width: "100%",
        height: railHeight + 24,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        paddingBottom: 22,
        // While in lift mode the card may travel above the rail's box;
        // keep overflow visible. The drag layer below is fixed-position
        // anyway, so it isn't clipped here.
        overflow: "visible",
      }}
      onMouseMove={onMouseMove}
      onMouseLeave={() => setPeek(peekedIdx)}
    >
      <div style={{ position: "relative", height: railHeight, width: "100%" }}>
        {items.map((item, i) => {
          const off = i - mid;
          const tilt = off * tiltStep;
          const x = fanX(fan, i, peek);
          const z = fanZ(fan, i, peek);
          let y = Math.abs(off) * 1.5;
          let extraTilt = 0;

          const isPeeked = peek === i;
          if (isPeeked) {
            y -= cardLift;
            extraTilt = -tilt;
          } else if (peek == null && selectedId === item.id) {
            y -= cardLift * 0.6;
          }

          // Lift mode: the lifted card gets a boosted z-index + heavy
          // shadow. Where it is held is --lift-x / --lift-y, set straight on
          // the element by the gesture (no React render per frame) and added
          // to the slot transform here, so React's transform is always the
          // slot and removing the variables is all it takes to come home.
          const isLifted = liftedId === item.id;

          return (
            <div
              key={item.id}
              ref={(el) => {
                cardRefs.current[i] = el;
              }}
              data-hand-card
              onMouseEnter={() => setPeek(i)}
              onTouchStart={(e) => touch.touchStart(e, i)}
              onPointerDown={item.draggable ? (e: React.PointerEvent) => {
                // Only use the pointer drag hook for mouse — touch has
                // its own lift gesture (PeekHandTouch) from onTouchStart.
                if (e.pointerType === "mouse" && item.onPointerDown) {
                  item.onPointerDown(e);
                }
              } : undefined}
              draggable={false}
              onClick={item.onClick}
              style={{
                position: "absolute",
                bottom: 0,
                left: "50%",
                transform: `translateX(calc(-50% + ${x}px + var(--lift-x, 0px))) translateY(calc(${y}px + var(--lift-y, 0px))) rotate(${isLifted ? 0 : tilt + extraTilt}deg)`,
                transformOrigin: "bottom center",
                zIndex: isLifted ? 200 : z,
                transition: isLifted
                  ? "none"
                  : "transform var(--d-base, 220ms) var(--ease-out-soft, cubic-bezier(.22,.9,.32,1))",
                cursor: item.onClick ? "pointer" : "default",
                filter: isLifted
                  ? "drop-shadow(0 18px 28px rgba(0,0,0,0.7))"
                  : isPeeked
                    ? "drop-shadow(0 8px 16px rgba(0,0,0,0.6))"
                    : peek != null
                      ? "brightness(0.92)"
                      : "none",
                WebkitTouchCallout: "none",
                WebkitUserSelect: "none",
                userSelect: "none",
                // We handle pans ourselves; tell the browser not to
                // interpret them as scroll/zoom gestures.
                touchAction: "none",
              }}
            >
              {item.node}
            </div>
          );
        })}
      </div>
      <div
        style={{
          position: "absolute",
          bottom: 4,
          left: "50%",
          transform: "translateX(-50%)",
          fontFamily: "var(--font-mono)",
          fontSize: 9,
          color: "rgba(245,234,208,0.45)",
          letterSpacing: "0.08em",
          whiteSpace: "nowrap",
          pointerEvents: "none",
        }}
      >
        {t.game.dragHint}
      </div>
    </div>
  );
}
