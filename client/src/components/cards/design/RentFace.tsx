// Rent card face: `rentCard()` in docs/design/monodeal_cards.html. Two-colour
// cards split the circle between their colours; the wild rent card uses the
// rainbow ring.

import type { CSSProperties } from "react";
import { type Card, CardType, PropertyColor } from "../../../types/game";
import { useI18n } from "../../../i18n";
import { BAND_BG, colorWord, fitSize, rentWord } from "./face-helpers";
import { FaceRoot, Money } from "./parts";

/** Width inside the circle's inner disc (150 px less 2 x 20 px inset), less a margin. */
const DISC_TEXT_W = 96;

export function RentFace({
  card,
  mini,
  useSocialistTheme,
}: {
  card: Card;
  mini: boolean;
  useSocialistTheme: boolean;
}) {
  const { t } = useI18n();
  const isWild = card.type === CardType.RentWild;
  const a = card.colors?.[0] ?? PropertyColor.Brown;
  const b = card.colors?.[1] ?? PropertyColor.Brown;
  const rent = rentWord(t, useSocialistTheme);
  const word = (
    <b dir="auto" style={{ fontSize: fitSize([rent], 30, DISC_TEXT_W) }}>
      {rent}
    </b>
  );
  // The old RentCardContent's subtitle: the two colour names, or "any colour".
  const desc = isWild
    ? t.cardFaces.anyColor
    : `${colorWord(t, a, useSocialistTheme)} / ${colorWord(t, b, useSocialistTheme)}`;

  return (
    <FaceRoot
      kind="act"
      mini={mini}
      style={{ "--bg": "#d9d4b3" } as CSSProperties}
    >
      <div className="frame" />
      <div className="badge tl red">
        <Money v={card.value} />
      </div>
      <div className="badge br red">
        <Money v={card.value} />
      </div>
      <div className="title" dir="auto">
        {t.cardFaces.action}
      </div>
      {isWild ? (
        <div className="circle all">{word}</div>
      ) : (
        <div
          className="circle split"
          style={{ "--a": BAND_BG[a], "--b": BAND_BG[b] } as CSSProperties}
        >
          {word}
        </div>
      )}
      <div className="desc" dir="auto">
        {desc}
      </div>
    </FaceRoot>
  );
}
