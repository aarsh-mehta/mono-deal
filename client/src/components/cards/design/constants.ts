// Card design constants. The new card faces (docs/design/monodeal_cards.html)
// are laid out at exactly this size and scaled down with a CSS transform.

/** Width of the `.mdc` root in CSS px: the unscaled design size. */
export const CARD_DESIGN_W = 220;
/** Height of the `.mdc` root in CSS px: the unscaled design size. */
export const CARD_DESIGN_H = 370;
/** Height / width of a card, for sizing boxes: `height = width * CARD_ASPECT`. */
export const CARD_ASPECT = CARD_DESIGN_H / CARD_DESIGN_W;
/** Cards narrower than this render the `data-mini` variant (see card-design.css). */
export const MINI_WIDTH = 132;
