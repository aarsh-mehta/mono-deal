import { describe, it, expect } from "bun:test";
import { CardType, PropertyColor as C } from "../../models/types.ts";
import { buildView } from "./view.ts";
import { makeEvalContext } from "./evaluate.ts";
import { chooseDiscards, scoreTurnEnd, settleTurnEnd } from "./discard.ts";
import { card, makeTable } from "./test-helpers.ts";

function ctxOf(t: ReturnType<typeof makeTable>) {
  return makeEvalContext(buildView(t.state, t.me.id));
}

function eightCards() {
  const lowest = card.money(1);
  const hand = [
    card.action(CardType.JustSayNo),
    card.action(CardType.DealBreaker),
    card.money(5),
    card.money(3),
    card.money(2),
    card.prop(C.Red),
    lowest,
    card.action(CardType.Birthday),
  ];
  return { hand, lowest };
}

describe("hand limit", () => {
  it("discards the least valuable card and keeps Just Say No and Deal Breaker", () => {
    const t = makeTable({ players: 3 });
    const { hand, lowest } = eightCards();
    t.me.hand = hand;

    expect(chooseDiscards(t.state, t.me.id, ctxOf(t))).toEqual([lowest.id]);
  });

  it("discards nothing at maxHandSize 999, or when within the limit", () => {
    const t = makeTable({ settings: { maxHandSize: 999 } });
    t.me.hand = eightCards().hand;
    expect(chooseDiscards(t.state, t.me.id, ctxOf(t))).toEqual([]);

    const u = makeTable();
    u.me.hand = eightCards().hand.slice(0, 7);
    expect(chooseDiscards(u.state, u.me.id, ctxOf(u))).toEqual([]);
  });

  it("discards as many as the hand is over the limit", () => {
    const t = makeTable({ settings: { maxHandSize: 5 } });
    t.me.hand = eightCards().hand;
    expect(chooseDiscards(t.state, t.me.id, ctxOf(t))).toHaveLength(3);
  });

  it("settleTurnEnd applies the discards to a copy and leaves the original alone", () => {
    const t = makeTable();
    t.me.hand = eightCards().hand;
    const settled = settleTurnEnd(t.state, t.me.id, ctxOf(t));

    expect(settled.players.find((p) => p.id === t.me.id)!.hand).toHaveLength(7);
    expect(settled.discardPile).toHaveLength(1);
    expect(t.me.hand).toHaveLength(8);
  });

  it("ending the turn with eight cards scores below banking a 2M and ending with seven", () => {
    const ending = makeTable();
    ending.me.hand = eightCards().hand;
    const endScore = scoreTurnEnd(ending.state, ending.me.id, ctxOf(ending));

    const banking = makeTable();
    const { hand } = eightCards();
    const twoM = hand.find((c) => c.type === CardType.Money && c.value === 2)!;
    banking.me.hand = hand.filter((c) => c !== twoM);
    banking.me.bank = [twoM];
    const bankScore = scoreTurnEnd(banking.state, banking.me.id, ctxOf(banking));

    expect(bankScore).toBeGreaterThan(endScore);
  });
});
