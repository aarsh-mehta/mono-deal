// Action card face: `actionCard()` / `actionBody()` in
// docs/design/monodeal_cards.html. The printed rule sentences are replaced by
// the existing translated subtitle (`actionSubtitle`).

import type { CSSProperties, ReactNode } from "react";
import { type Card, CardType, getCardTypeLabel } from "../../../types/game";
import { useI18n } from "../../../i18n";
import { actionSubtitle, fitSize, splitLastWord } from "./face-helpers";
import { CakeIcon, HotelArt, HouseArt } from "./icons";
import { FaceRoot, Money } from "./parts";

/** Panel colour per card: the HTML's `ACTIONS[].bg`. */
const ACTION_BG: Partial<Record<CardType, string>> = {
  [CardType.DealBreaker]: "#a99ad8",
  [CardType.JustSayNo]: "#8fb8d4",
  [CardType.SlyDeal]: "#d3d8d2",
  [CardType.ForceDeal]: "#d3d8d2",
  [CardType.DebtCollector]: "#d3d8d2",
  [CardType.Birthday]: "#d8cfc4",
  [CardType.DoubleTheRent]: "#ddd8b8",
  [CardType.PassGo]: "#ddd8c4",
  [CardType.House]: "#d3d8d2",
  [CardType.Hotel]: "#a9c7de",
};

/** Inner width of the circle (150 px less its 4 px border), with a margin. */
const CIRCLE_TEXT_W = 128;
/** Text under the house/hotel art or above the Pass Go box sits off the
    circle's middle, where the circle is narrower. */
const CIRCLE_EDGE_TEXT_W = 92;

function PassGo({ label }: { label: string }) {
  const [head, last] = splitLastWord(label.toUpperCase());
  const small = last != null ? head : null;
  const em = last ?? head;
  return (
    <div className="passgo" dir="auto">
      {small != null && (
        <small style={{ fontSize: fitSize([small], 19, CIRCLE_EDGE_TEXT_W) }}>
          {small}
        </small>
      )}
      {/* 6 px padding and 3 px border each side come off the width. */}
      <em style={{ fontSize: fitSize([em], 36, CIRCLE_TEXT_W - 18) }}>{em}</em>
      <svg viewBox="0 0 64 14" aria-hidden="true">
        <path
          d="M62 7H8M16 1 6 7l10 6"
          fill="none"
          stroke="#d6232a"
          strokeWidth={3.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function Body({ type, label }: { type: CardType; label: string }) {
  if (type === CardType.PassGo) return <PassGo label={label} />;
  let art: ReactNode = null;
  if (type === CardType.House) art = <HouseArt c="#2da44e" d="#176b32" />;
  else if (type === CardType.Hotel) art = <HotelArt c="#e03a3a" d="#8f1c1c" />;
  else if (type === CardType.Birthday) art = <CakeIcon />;
  const [line1, line2] = splitLastWord(label);
  return (
    <>
      {art}
      <b
        dir="auto"
        style={{
          fontSize: fitSize(
            [line1, line2],
            20,
            art != null ? CIRCLE_EDGE_TEXT_W : CIRCLE_TEXT_W,
          ),
        }}
      >
        {line1}
        {line2 != null && (
          <>
            <br />
            {line2}
          </>
        )}
      </b>
    </>
  );
}

export function ActionFace({
  card,
  mini,
  useSocialistTheme,
}: {
  card: Card;
  mini: boolean;
  useSocialistTheme: boolean;
}) {
  const { t } = useI18n();
  const label = getCardTypeLabel(t, card.type, useSocialistTheme);
  const subtitle = actionSubtitle(t, card.type, useSocialistTheme);
  const bg = ACTION_BG[card.type] ?? "#d3d8d2";
  return (
    <FaceRoot kind="act" mini={mini} style={{ "--bg": bg } as CSSProperties}>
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
      <div className="circle">
        <Body type={card.type} label={label} />
      </div>
      {subtitle && (
        <div className="desc" dir="auto">
          {subtitle}
        </div>
      )}
    </FaceRoot>
  );
}
