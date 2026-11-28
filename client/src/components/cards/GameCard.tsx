import { motion } from "framer-motion";
import type { Card } from "../../types/game";
import { useI18n } from "../../i18n";
import { CardFace } from "./design/CardFace";
import { CARD_ASPECT, CARD_DESIGN_H, CARD_DESIGN_W } from "./design/constants";

interface GameCardProps {
  card: Card;
  onClick?: () => void;
  selected?: boolean;
  disabled?: boolean;
  orientation?: "top" | "bottom"; // For two-color wildcards, which color is on top
  disableHover?: boolean; // Disable hover animation when card is scaled
  scale?: number; // Scale factor (0-1) to shrink the card
  useSocialistTheme?: boolean;
  width?: number; // Target width in pixels (default 96)
}

/** The design's corner radius (`.mdc` border-radius) in design px. */
const DESIGN_RADIUS = 16;

/**
 * A playing card: the face from docs/design/monodeal_cards.html (CardFace,
 * laid out at CARD_DESIGN_W x CARD_DESIGN_H) scaled down to `width * scale`.
 * Supports all card states via the selected/disabled props:
 *   - rest:     visible depth, no lift
 *   - hover:    handled by Framer Motion (whileHover)
 *   - selected: ring + lift
 *   - disabled: light dim, no lift. Colours stay readable so a hand can
 *               still be planned while it isn't your turn.
 */
export function GameCard({
  card,
  onClick,
  selected,
  disabled,
  orientation,
  disableHover,
  scale = 1,
  useSocialistTheme = false,
  width = 96,
}: GameCardProps) {
  // Effective on-screen width: also decides CardFace's mini variant.
  const cardWidth = width * scale;
  const cardHeight = cardWidth * CARD_ASPECT;
  const k = cardWidth / CARD_DESIGN_W;
  const radius = DESIGN_RADIUS * k;

  const interactive = !!onClick && !disabled;
  const baseShadow = "var(--sh-object), var(--sh-inner-edge)";
  const liftedShadow = "var(--sh-lifted), var(--sh-inner-edge)";

  return (
    <motion.div
      whileHover={
        interactive && !disableHover
          ? { y: -8, rotate: 1, transition: { duration: 0.18 } }
          : undefined
      }
      whileTap={interactive ? { scale: 0.97 } : undefined}
      onClick={disabled ? undefined : onClick}
      style={{
        width: `${cardWidth}px`,
        height: `${cardHeight}px`,
      }}
      className={interactive ? "cursor-pointer" : ""}
    >
      <div
        style={{
          width: "100%",
          height: "100%",
          borderRadius: `${radius}px`,
          position: "relative",
          overflow: "hidden",
          boxShadow: selected
            ? `0 0 0 3px var(--accent, #f0c14a), ${liftedShadow}`
            : baseShadow,
          filter: disabled ? "brightness(0.8)" : undefined,
          transition:
            "transform var(--d-base) var(--ease-out-soft), box-shadow var(--d-base) var(--ease-out-soft), filter var(--d-base) var(--ease-out-soft)",
        }}
        className="select-none shrink-0"
      >
        {/* The face at design size, scaled to the box. Absolutely
            positioned so its 220 x 370 layout box adds no size. */}
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: CARD_DESIGN_W,
            height: CARD_DESIGN_H,
            transform: `scale(${k})`,
            transformOrigin: "top left",
          }}
        >
          <CardFace
            card={card}
            orientation={orientation}
            width={cardWidth}
            useSocialistTheme={useSocialistTheme}
          />
        </div>
      </div>
    </motion.div>
  );
}

/**
 * Card back. Two-shadow object with diagonal pattern + branding.
 */
export function CardBack({
  scale = 1,
  useSocialistTheme = false,
  width = 96,
}: {
  scale?: number;
  useSocialistTheme?: boolean;
  width?: number;
}) {
  const { t } = useI18n();
  const cardWidth = width * scale;
  const cardHeight = cardWidth * CARD_ASPECT;
  const fontScale = Math.max(0.7, Math.min(1.4, width / 96));

  return (
    <div
      style={{
        width: `${cardWidth}px`,
        height: `${cardHeight}px`,
        borderRadius: `${DESIGN_RADIUS * (cardWidth / CARD_DESIGN_W)}px`,
        background:
          "linear-gradient(160deg, var(--card-back-1) 0%, var(--card-back-2) 100%)",
        color: "#f8e8c4",
        position: "relative",
        boxShadow: "var(--sh-object), var(--sh-inner-edge)",
      }}
      className="select-none shrink-0"
    >
      <div
        style={{
          position: "absolute",
          inset: 6,
          borderRadius: 5,
          border: "1px solid rgba(255, 220, 180, 0.18)",
          boxShadow: "inset 0 0 0 3px rgba(0,0,0,0.18)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundImage:
            "repeating-linear-gradient(45deg, transparent 0 6px, rgba(0,0,0,0.06) 6px 7px), repeating-linear-gradient(-45deg, transparent 0 6px, rgba(255,255,255,0.04) 6px 7px)",
        }}
      >
        {useSocialistTheme ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 4,
            }}
          >
            <svg
              style={{
                width: 32 * fontScale,
                height: 32 * fontScale,
                color: "rgba(248,232,196,0.7)",
              }}
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path d="M12.5,2.5 L14,5 L17,5 L15.5,7.5 L17,10 L14,10 L12.5,12.5 L11,10 L8,10 L9.5,7.5 L8,5 L11,5 L12.5,2.5 Z M6,14 C6,17.31 8.69,20 12,20 C15.31,20 18,17.31 18,14 L16,14 C16,16.21 14.21,18 12,18 C9.79,18 8,16.21 8,14 L6,14 Z M10,14 L14,14 L12,17 L10,14 Z" />
            </svg>
            <span
              style={{
                fontFamily: "var(--font-display)",
                fontWeight: 800,
                fontSize: 7 * fontScale,
                letterSpacing: "0.08em",
                color: "rgba(248,232,196,0.8)",
              }}
            >
              {useSocialistTheme ? "CO-OPOLY" : "MONOPOLY"}
            </span>
          </div>
        ) : (
          <div
            style={{
              fontFamily: "var(--font-display)",
              fontWeight: 800,
              fontSize: 11 * fontScale,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "#f8e8c4",
              textShadow: "0 1px 0 rgba(0,0,0,0.4)",
              textAlign: "center",
              lineHeight: 1.1,
            }}
          >
            {useSocialistTheme ? "Co-Opoly" : "Monopoly"}
            <br />
            <span
              style={{
                fontSize: 7 * fontScale,
                letterSpacing: "0.08em",
                opacity: 0.8,
              }}
            >
              {t.cardFaces.deal}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
