// Money card face: `moneyCard()` in docs/design/monodeal_cards.html.

import type { CSSProperties } from "react";
import type { Card } from "../../../types/game";
import { FaceRoot, Money } from "./parts";

/** Panel colour per denomination: the HTML's `MONEY[].bg`. */
const MONEY_BG: Record<number, string> = {
  1: "#d9dfc9",
  2: "#d5c9cc",
  3: "#d3dad3",
  4: "#a8c6de",
  5: "#8f7fcf",
  10: "#e6c35a",
};

export function MoneyFace({ card, mini }: { card: Card; mini: boolean }) {
  const v = card.value;
  return (
    <FaceRoot
      kind="money"
      mini={mini}
      style={{ "--bg": MONEY_BG[v] ?? MONEY_BG[1] } as CSSProperties}
    >
      <div className="frame" />
      <div
        className="badge tl red"
        style={{ borderColor: "#2b2b5a", borderWidth: 1.5 }}
      >
        <Money v={v} />
      </div>
      <div className="badge br" style={{ bottom: 14 }}>
        <Money v={v} />
      </div>
      <div className="circle">
        <Money v={v} />
      </div>
    </FaceRoot>
  );
}
