// Two-colour property wildcard face: `wildCard()` in
// docs/design/monodeal_cards.html. The top colour reads right way up; the
// bottom banner and the left half of the shared rent table are printed
// upside down, so flipping the card brings the other colour up.

import type { CSSProperties } from "react";
import {
  type Card,
  PropertyColor,
  RENT_VALUES,
} from "../../../types/game";
import { useI18n } from "../../../i18n";
import { BAND_BG, BAND_FG, colorWord, rentWord } from "./face-helpers";
import { BulbIcon, RailIcon } from "./icons";
import { Fan, FaceRoot, Money } from "./parts";

/** One half-row of the rent table: rent for `n` cards of `color`, or blank. */
function Cell({
  color,
  n,
  side,
  setWord,
}: {
  color: PropertyColor;
  n: number;
  side: "l" | "r";
  setWord: string;
}) {
  const rents = RENT_VALUES[color] ?? [];
  if (n < 1 || n > rents.length) return <div className={`cell ${side}`} />;
  return (
    <div className={`cell ${side}`}>
      <Fan n={n} color={BAND_BG[color]} />
      <span className="lead" />
      {n === rents.length && (
        <span className="full" dir="auto">
          {setWord}
        </span>
      )}
      <Money v={rents[n - 1]!} />
    </div>
  );
}

/**
 * Mini variant of the rent table (see "mini rent ladders" in card-design.css):
 * one row per owned-count, the count in the middle and each colour's rent on
 * its own side (the top colour on the left), all upright. The printed table
 * (two colours sharing rows, one half upside down, fans and leader dots)
 * cannot be read at phone sizes, and two stacked ladders of up to 7 rows
 * would not fit between the banners.
 */
function MiniCell({
  color,
  n,
  side,
}: {
  color: PropertyColor;
  n: number;
  side: "l" | "r";
}) {
  const rent = (RENT_VALUES[color] ?? [])[n - 1];
  if (rent == null) return <div />;
  return (
    <div className={`mc ${side}`} style={{ "--c": BAND_BG[color] } as CSSProperties}>
      <Money v={rent} />
    </div>
  );
}

function Banner({
  color,
  pos,
  useSocialistTheme,
}: {
  color: PropertyColor;
  pos: "top" | "bot";
  useSocialistTheme: boolean;
}) {
  const { t } = useI18n();
  const icon =
    color === PropertyColor.Railroad ? (
      <RailIcon />
    ) : color === PropertyColor.Utility ? (
      <BulbIcon />
    ) : null;
  return (
    <div
      className={`banner ${pos}`}
      style={{ background: BAND_BG[color], color: BAND_FG[color] }}
    >
      <span className="t1">
        {icon}
        <span dir="auto">{t.cardFaces.property}</span>
      </span>
      <span className="t2" dir="auto">
        {t.cardFaces.wildcard}
      </span>
      {/* The HTML prints "(Use card either way up.)" here; there is no
          translation for it, so the slot names the colour instead, as the
          old wild bands did. */}
      <span className="t3" dir="auto">
        {colorWord(t, color, useSocialistTheme)}
      </span>
    </div>
  );
}

export function WildFace({
  card,
  orientation,
  mini,
  useSocialistTheme,
}: {
  card: Card;
  orientation?: "top" | "bottom";
  mini: boolean;
  useSocialistTheme: boolean;
}) {
  const { t } = useI18n();
  const c1 = card.colors?.[0] ?? PropertyColor.Brown;
  const c2 = card.colors?.[1] ?? PropertyColor.Brown;
  // Same rule as the old face and PropertySetDisplay.getCardOrientation:
  // "bottom" means the card is filed under its second colour.
  const top = orientation === "bottom" ? c2 : c1;
  const bot = orientation === "bottom" ? c1 : c2;
  const lt = (RENT_VALUES[top] ?? []).length;
  const lb = (RENT_VALUES[bot] ?? []).length;
  const rent = rentWord(t, useSocialistTheme);
  const setWord = t.cardFaces.set;

  const rows = [];
  for (let i = 0; i < Math.max(lt, lb); i++) {
    rows.push(
      <div className="wrow" key={i}>
        <Cell color={bot} n={lb - i} side="l" setWord={setWord} />
        <Cell color={top} n={i + 1} side="r" setWord={setWord} />
      </div>,
    );
  }

  return (
    <FaceRoot kind="wild" mini={mini}>
      <div
        className="inner"
        style={{
          position: "absolute",
          inset: 10,
          border: "1px solid #2b2b5a",
          borderRadius: 7,
        }}
      />
      <Banner color={top} pos="top" useSocialistTheme={useSocialistTheme} />
      <Banner color={bot} pos="bot" useSocialistTheme={useSocialistTheme} />
      <div className="badge tl">
        <Money v={card.value} />
      </div>
      <div className="badge br" style={{ transform: "rotate(180deg)" }}>
        <Money v={card.value} />
      </div>
      {mini ? (
        <div className="mrent">
          {Array.from({ length: Math.max(lt, lb) }, (_, i) => (
            <div className="mrow" key={i}>
              <MiniCell color={top} n={i + 1} side="l" />
              <span className="mcnt" aria-hidden="true">
                {i + 1}
              </span>
              <MiniCell color={bot} n={i + 1} side="r" />
            </div>
          ))}
        </div>
      ) : (
        <div className="table">
          <div className="rt">{rent}</div>
          {rows}
          <div
            className="rt inv"
            style={{
              textAlign: "right",
              paddingRight: 0,
              paddingLeft: 6,
              direction: "rtl",
            }}
          >
            {rent}
          </div>
        </div>
      )}
    </FaceRoot>
  );
}
