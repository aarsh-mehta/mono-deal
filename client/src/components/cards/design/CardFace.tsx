// A card face from docs/design/monodeal_cards.html, picked by card type.
// Renders the `.mdc` root at the 220 x 370 design size (CARD_DESIGN_W x
// CARD_DESIGN_H); the caller scales it to `width` with a CSS transform.

import type { JSX } from "react";
import { type Card, CardType, PropertyColor } from "../../../types/game";
import { MINI_WIDTH } from "./constants";
import { ActionFace } from "./ActionFace";
import { MoneyFace } from "./MoneyFace";
import { MultiWildFace } from "./MultiWildFace";
import { PropertyFace } from "./PropertyFace";
import { RentFace } from "./RentFace";
import { WildFace } from "./WildFace";

export function CardFace({
  card,
  orientation,
  width,
  useSocialistTheme,
}: {
  card: Card;
  /** Two-colour wildcards: "bottom" puts the second colour on top. */
  orientation?: "top" | "bottom";
  /** On-screen width in px; below MINI_WIDTH the mini variant is used. */
  width: number;
  useSocialistTheme: boolean;
}): JSX.Element {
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
}
