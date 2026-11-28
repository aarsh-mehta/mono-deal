// Small pieces shared by the card faces: the `.mdc` root, labelled money
// amounts and the fanned rent icon (`fan()` in docs/design/monodeal_cards.html).

import type { CSSProperties, ReactNode } from "react";
import { Mm } from "./MoneyText";

export type FaceKind = "prop" | "wild" | "multi" | "act" | "money";

/** The card root at the 220 x 370 design size (see card-design.css). */
export function FaceRoot({
  kind,
  mini,
  style,
  children,
}: {
  kind: FaceKind;
  mini: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    // `[data-mini]` matches any value, so the attribute is left off entirely
    // rather than set to "false".
    <div className={`mdc ${kind}`} data-mini={mini ? "" : undefined} style={style}>
      {children}
    </div>
  );
}

/**
 * A money amount as printed (`Mm`), read out as "$5M": the struck-through
 * M and the small trailing M read oddly to a screen reader.
 */
export function Money({ v }: { v: number }) {
  return (
    <span role="img" aria-label={`$${v}M`}>
      <Mm v={v} />
    </span>
  );
}

/** `n` mini cards fanned out, the front one numbered, in band colour `color`. */
export function Fan({ n, color }: { n: number; color: string }) {
  const cards = [];
  for (let k = 0; k < n; k++) {
    const d = n - 1 - k;
    cards.push(
      <i
        key={k}
        style={
          {
            "--c": color,
            transform: `rotate(${-d * 13}deg) translateX(${-d * 3}px)`,
          } as CSSProperties
        }
      >
        {d === 0 ? <b>{n}</b> : null}
      </i>,
    );
  }
  return (
    <span className="fan" aria-hidden="true">
      {cards}
    </span>
  );
}
