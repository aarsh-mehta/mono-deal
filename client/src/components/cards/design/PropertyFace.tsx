// Property card face: `propertyCard()` in docs/design/monodeal_cards.html.

import type { ReactNode } from "react";
import {
  type Card,
  PropertyColor,
  RENT_VALUES,
  SET_SIZE,
  getPropertyColorLabel,
  getPropertyName,
} from "../../../types/game";
import { useI18n } from "../../../i18n";
import { BAND_BG, BAND_FG, rentWord, splitLastWord } from "./face-helpers";
import { BulbIcon, RailIcon, TapIcon } from "./icons";
import { Fan, FaceRoot, Money } from "./parts";

/** The HTML's `SETICON`: railroads by colour, the two utilities by name. */
function setIcon(color: PropertyColor, name: string | undefined): ReactNode {
  if (color === PropertyColor.Railroad) return <RailIcon />;
  if (name === "Water Works") return <TapIcon />;
  if (name === "Electric Company") return <BulbIcon />;
  return null;
}

export function PropertyFace({
  card,
  mini,
  useSocialistTheme,
}: {
  card: Card;
  mini: boolean;
  useSocialistTheme: boolean;
}) {
  const { t } = useI18n();
  const color = card.colors?.[0] ?? PropertyColor.Brown;
  const rents = RENT_VALUES[color] ?? [];
  const setSize = SET_SIZE[color] ?? rents.length;
  // Same naming as the old PropertyCardContent (socialist names included).
  const name = card.name
    ? getPropertyName(card.name, useSocialistTheme)
    : getPropertyColorLabel(t, color, useSocialistTheme);
  const [line1, line2] = splitLastWord(name.toUpperCase());
  const long = [line1, line2].some((l) => l != null && l.length > 10);
  const band = BAND_BG[color];

  return (
    <FaceRoot kind="prop" mini={mini}>
      <div className="inner" />
      <div
        className={`banner${long ? " long" : ""}`}
        style={{ background: band, color: BAND_FG[color] }}
      >
        {setIcon(color, card.name)}
        <span dir="auto">
          {line1}
          {line2 != null && (
            <>
              <br />
              {line2}
            </>
          )}
        </span>
      </div>
      <div className="badge tl">
        <Money v={card.value} />
      </div>
      <div
        className={`rentbox${color === PropertyColor.Railroad ? " rail-rows" : ""}`}
        // The mini ladder sizes its rows by how many there are.
        data-rows={mini ? rents.length : undefined}
      >
        <div className="hd">
          <span />
          <b dir="auto">{rentWord(t, useSocialistTheme)}</b>
        </div>
        {rents.map((rent, i) => (
          <div className="row" key={i}>
            <Fan n={i + 1} color={band} />
            <span className="lead" />
            {i + 1 === setSize && (
              <span className="full" dir="auto">
                {t.cardFaces.set}
              </span>
            )}
            <Money v={rent} />
          </div>
        ))}
      </div>
    </FaceRoot>
  );
}
