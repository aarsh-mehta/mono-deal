// A card face from docs/design/monodeal_cards.html, picked by card type.
// Renders the `.mdc` root at the 220 x 370 design size (CARD_DESIGN_W x
// CARD_DESIGN_H); the caller scales it to `width` with a CSS transform.

import { memo, type JSX } from "react";
import { type Card, CardType, PropertyColor } from "../../../types/game";
import { MINI_WIDTH } from "./constants";
import { ActionFace } from "./ActionFace";
import { MoneyFace } from "./MoneyFace";
import { MultiWildFace } from "./MultiWildFace";
import { PropertyFace } from "./PropertyFace";
import { RentFace } from "./RentFace";
import { WildFace } from "./WildFace";

type CardFaceProps = {
  card: Card;
  /** Two-colour wildcards: "bottom" puts the second colour on top. */
  orientation?: "top" | "bottom";
  /** On-screen width in px; below MINI_WIDTH the mini variant is used. */
  width: number;
  useSocialistTheme: boolean;
};

/**
 * Same face: the fields a face reads (type, value, name, colors) match.
 * Every server state update sends fresh card objects, so identity alone
 * would re-render every face on the table after each move.
 */
function sameFace(a: CardFaceProps, b: CardFaceProps): boolean {
  const ca = a.card;
  const cb = b.card;
  const sameCard =
    ca === cb ||
    (ca.id === cb.id &&
      ca.type === cb.type &&
      ca.value === cb.value &&
      ca.name === cb.name &&
      (ca.colors ?? []).length === (cb.colors ?? []).length &&
      (ca.colors ?? []).every((c, i) => c === cb.colors?.[i]));
  return (
    sameCard &&
    a.orientation === b.orientation &&
    a.width === b.width &&
    a.useSocialistTheme === b.useSocialistTheme
  );
}

// Memoized (see sameFace): a table re-render (drag start/end, a state
// update) would otherwise rebuild every SVG-rich face on the board. The
// faces read the locale from the useI18n store, whose subscription still
// re-renders them when the language changes.
export const CardFace = memo(function CardFace({
  card,
  orientation,
  width,
  useSocialistTheme,
}: CardFaceProps): JSX.Element {
  const mini = width < MINI_WIDTH;
  switch (card.type) {
    case CardType.Money:
      return <MoneyFace card={card} mini={mini} />;
    case CardType.Property:
      return (
        <PropertyFace
          card={card}
          mini={mini}
          useSocialistTheme={useSocialistTheme}
        />
      );
    case CardType.PropertyWildcard: {
      const colors = card.colors ?? [];
      // Same test as the old WildcardPropertyContent's rainbow branch.
      if (colors.length > 2 || colors[0] === PropertyColor.Unassigned) {
        return <MultiWildFace mini={mini} />;
      }
      return (
        <WildFace
          card={card}
          orientation={orientation}
          mini={mini}
          useSocialistTheme={useSocialistTheme}
        />
      );
    }
    case CardType.RentDual:
    case CardType.RentWild:
      return (
        <RentFace card={card} mini={mini} useSocialistTheme={useSocialistTheme} />
      );
    default:
      return (
        <ActionFace
          card={card}
          mini={mini}
          useSocialistTheme={useSocialistTheme}
        />
      );
  }
}, sameFace);
