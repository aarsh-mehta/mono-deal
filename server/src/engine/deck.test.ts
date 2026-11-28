import { describe, it, expect } from "bun:test";
import { createDeck } from "./deck.ts";
import { type Card, CardType } from "../models/types.ts";

const RENT_TYPES = [CardType.RentDual, CardType.RentWild];

function counts(deck: Card[]) {
  return {
    money: deck.filter((c) => c.type === CardType.Money).length,
    property: deck.filter((c) => c.type === CardType.Property).length,
    wildcards: deck.filter((c) => c.type === CardType.PropertyWildcard).length,
    rent: deck.filter((c) => RENT_TYPES.includes(c.type)).length,
    actions: deck.filter(
      (c) =>
        c.type !== CardType.Money &&
        c.type !== CardType.Property &&
        c.type !== CardType.PropertyWildcard &&
        !RENT_TYPES.includes(c.type),
    ).length,
  };
}

/** Cards of each type, so a repeated deck can be compared group by group. */
function byType(deck: Card[]): Map<CardType, number> {
  const tally = new Map<CardType, number>();
  for (const card of deck) tally.set(card.type, (tally.get(card.type) ?? 0) + 1);
  return tally;
}

describe("createDeck", () => {
  it("builds one official 106-card deck by default", () => {
    const deck = createDeck();
    expect(deck).toHaveLength(106);
    expect(counts(deck)).toEqual({
      money: 20,
      property: 28,
      wildcards: 11,
      actions: 34,
      rent: 13,
    });
  });

  it("gives every card in one deck a unique id", () => {
    const deck = createDeck();
    expect(new Set(deck.map((c) => c.id)).size).toBe(106);
  });

  it("builds three full decks for createDeck(3), every id unique", () => {
    const deck = createDeck(3);
    expect(deck).toHaveLength(318);
    expect(new Set(deck.map((c) => c.id)).size).toBe(318);
  });

  it("makes every group exactly 3x the single-deck count for createDeck(3)", () => {
    const single = counts(createDeck());
    const triple = counts(createDeck(3));
    expect(triple).toEqual({
      money: single.money * 3,
      property: single.property * 3,
      wildcards: single.wildcards * 3,
      actions: single.actions * 3,
      rent: single.rent * 3,
    });

    const singleByType = byType(createDeck());
    for (const [type, count] of byType(createDeck(3))) {
      expect(count).toBe(singleByType.get(type)! * 3);
    }
  });
});
