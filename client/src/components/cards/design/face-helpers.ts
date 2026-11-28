// Data shared by the card faces (docs/design/monodeal_cards.html): band
// colours, text helpers. Kept free of JSX so it can export plain values.

import {
  CardType,
  PropertyColor,
  getPropertyColorLabel,
} from "../../../types/game";
import type { Translations } from "../../../i18n";

/**
 * Action-card subtitle, the same text as `getActionSubtitle` in GameCard.tsx
 * (kept in step with it; that copy goes once GameCard renders these faces).
 * Not imported from there: exporting a function from GameCard.tsx breaks its
 * fast refresh (react-refresh/only-export-components), and the import would
 * be circular once GameCard mounts CardFace.
 */
export function actionSubtitle(
  t: Translations,
  type: CardType,
  useSocialistTheme: boolean,
): string | null {
  // The four cards whose subtitle differs between the standard and Co-Opoly
  // decks read from socialist.cardFaces; the rest are shared.
  const faces = useSocialistTheme
    ? { ...t.cardFaces, ...t.socialist.cardFaces }
    : t.cardFaces;
  const rent = useSocialistTheme ? t.socialist.rent : t.actions.rent.toLowerCase();
  switch (type) {
    case CardType.DebtCollector:
      return faces.payFive;
    case CardType.Birthday:
      return faces.everyonePays;
    case CardType.PassGo:
      return faces.drawTwo;
    case CardType.DoubleTheRent:
      return `2× ${rent}`;
    case CardType.SlyDeal:
      return faces.stealOneProperty;
    case CardType.ForceDeal:
      return faces.swapProperties;
    case CardType.DealBreaker:
      return faces.stealFullSet;
    case CardType.JustSayNo:
      return faces.blockAction;
    case CardType.House:
      return `+3M ${rent}`;
    case CardType.Hotel:
      return `+4M ${rent}`;
    default:
      return null;
  }
}

/**
 * Band colour for each property colour. The app's --p-* tokens (index.css,
 * mirrored by PROPERTY_COLOR_VAR in GameCard.tsx) come first so themes still
 * recolour the bands; the HTML's `COLORS[].c` is the fallback.
 */
export const BAND_BG: Record<PropertyColor, string> = {
  [PropertyColor.Brown]: "var(--p-brown, #8b4a2b)",
  [PropertyColor.LightBlue]: "var(--p-skyblue, #aee1f7)",
  [PropertyColor.Pink]: "var(--p-pink, #d6338f)",
  [PropertyColor.Orange]: "var(--p-orange, #f5921e)",
  [PropertyColor.Red]: "var(--p-red, #e8202a)",
  [PropertyColor.Yellow]: "var(--p-yellow, #f6e817)",
  [PropertyColor.Green]: "var(--p-green, #22a85a)",
  [PropertyColor.DarkBlue]: "var(--p-darkblue, #1e6fc0)",
  [PropertyColor.Railroad]: "var(--p-railroad, #111)",
  [PropertyColor.Utility]: "var(--p-utility, #c9e4c5)",
  [PropertyColor.Unassigned]: "#8b5cf6",
};

/** Text colour on each band: the values of PROPERTY_BAND_FG in GameCard.tsx. */
export const BAND_FG: Record<PropertyColor, string> = {
  [PropertyColor.Brown]: "#fff",
  [PropertyColor.LightBlue]: "#0e2230",
  [PropertyColor.Pink]: "#fff",
  [PropertyColor.Orange]: "#fff",
  [PropertyColor.Red]: "#fff",
  [PropertyColor.Yellow]: "#3a2a08",
  [PropertyColor.Green]: "#fff",
  [PropertyColor.DarkBlue]: "#fff",
  [PropertyColor.Railroad]: "#fff",
  [PropertyColor.Utility]: "#fff",
  [PropertyColor.Unassigned]: "#fff",
};

/** The ten real colours in the HTML's rainbow order. */
export const RAINBOW: PropertyColor[] = [
  PropertyColor.Brown,
  PropertyColor.LightBlue,
  PropertyColor.Pink,
  PropertyColor.Orange,
  PropertyColor.Red,
  PropertyColor.Yellow,
  PropertyColor.Green,
  PropertyColor.DarkBlue,
  PropertyColor.Railroad,
  PropertyColor.Utility,
];

/** "RENT" as the old faces word it (socialist deck: "LEVY"). */
export function rentWord(t: Translations, useSocialistTheme: boolean): string {
  return (useSocialistTheme ? t.socialist.rent : t.actions.rent).toUpperCase();
}

/** Upper-cased colour name, socialist-aware, as the old wild bands show it. */
export function colorWord(
  t: Translations,
  color: PropertyColor,
  useSocialistTheme: boolean,
): string {
  return getPropertyColorLabel(t, color, useSocialistTheme).toUpperCase();
}

/**
 * Split a name before its last word, the HTML's line break for card names
 * (`'St. Charles|Place'`, `'It’s My|Birthday'`). A single word splits after
 * its last hyphen ("Counter-|Intelligence"); otherwise it stays one line.
 */
export function splitLastWord(text: string): [string, string | null] {
  const trimmed = text.trim();
  const space = trimmed.lastIndexOf(" ");
  if (space > 0) return [trimmed.slice(0, space), trimmed.slice(space + 1)];
  const hyphen = trimmed.lastIndexOf("-");
  if (hyphen > 0 && hyphen < trimmed.length - 1) {
    return [trimmed.slice(0, hyphen + 1), trimmed.slice(hyphen + 1)];
  }
  return [trimmed, null];
}

/**
 * Font size that keeps the longest line of `lines` within `maxWidth` px,
 * never above `base`. Estimated from an average bold capital of 0.75 em,
 * because translated labels can be much longer than the English ones the
 * design was drawn for.
 */
export function fitSize(
  lines: (string | null)[],
  base: number,
  maxWidth: number,
): number {
  const longest = Math.max(...lines.map((l) => (l ? [...l].length : 0)));
  const estimate = longest * base * 0.75;
  return estimate > maxWidth
    ? Math.round(((base * maxWidth) / estimate) * 10) / 10
    : base;
}
