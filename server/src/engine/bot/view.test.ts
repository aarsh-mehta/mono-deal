import { describe, it, expect } from "bun:test";
import { CardType } from "../../models/types.ts";
import { cardSignature } from "../deck.ts";
import {
  buildView,
  justSayNoOdds,
  jsnOdds,
  unseenCounts,
  unseenTotal,
  averageUnseenValue,
} from "./view.ts";
import { card, makeTable, bank } from "./test-helpers.ts";

const JSN_SIG = cardSignature(card.action(CardType.JustSayNo));

describe("buildView", () => {
  it("carries no hidden card", () => {
    const { state, me, others } = makeTable({ players: 3 });
    me.hand = [card.money(1)];
    others[0]!.hand = [card.money(2), card.action(CardType.JustSayNo)];
    const view = buildView(state, me.id);
    const json = JSON.stringify(view);

    for (const hidden of [...others.flatMap((o) => o.hand), ...state.deck]) {
      expect(json).not.toContain(`"${hidden.id}"`);
    }
    expect(json).toContain(`"${me.hand[0]!.id}"`);
    expect(view.opponents[0]!.handCount).toBe(2);
    expect(view.deckCount).toBe(state.deck.length);
  });

  it("is identical when opponent hands and the deck are shuffled", () => {
    const { state, me, others } = makeTable({ players: 3 });
    others[0]!.hand = [card.money(2), card.money(3), card.money(4)];
    const before = buildView(state, me.id);

    others[0]!.hand.reverse();
    state.deck.reverse();

    expect(buildView(state, me.id)).toEqual(before);
  });

  it("knows whose turn it is and its own seat", () => {
    const { state, me } = makeTable({ players: 3 });
    const view = buildView(state, me.id);
    expect(view.turnPlayerId).toBe(me.id);
    expect(view.meIndex).toBe(state.players.indexOf(me));
    expect(view.turn.movesLeft).toBe(state.settings.movesPerTurn);
  });
});

describe("unseen cards", () => {
  it("removes own hand, banks, tables and the discard pile", () => {
    const { state, me, others } = makeTable();
    me.hand = [card.action(CardType.JustSayNo)];
    others[0]!.bank = [card.action(CardType.JustSayNo)];
    state.discardPile = [card.action(CardType.JustSayNo)];
    const view = buildView(state, me.id);

    expect(unseenCounts(view).get(JSN_SIG)).toBe(0);
    expect(unseenTotal(view)).toBe(106 - 3);
  });

  it("four decks multiply", () => {
    const { state, me } = makeTable({ settings: { deckCount: 4 } });
    const view = buildView(state, me.id);
    expect(unseenCounts(view).get(JSN_SIG)).toBe(12);
    expect(unseenTotal(view)).toBe(106 * 4);
  });

  it("still adds up with an empty deck and a full discard pile", () => {
    const { state, me } = makeTable();
    bank(me, 1, 2);
    state.deck = [];
    state.discardPile = [card.money(1), card.money(5)];
    const view = buildView(state, me.id);

    expect(view.deckCount).toBe(0);
    expect(unseenTotal(view)).toBe(106 - 4);
  });

  it("averages the value of what is unseen", () => {
    const { state, me } = makeTable();
    const avg = averageUnseenValue(buildView(state, me.id));
    // 106 cards worth 218M... only check it is a sane positive number
    expect(avg).toBeGreaterThan(1);
    expect(avg).toBeLessThan(4);
  });
});

describe("justSayNoOdds", () => {
  it("is 0 when no Just Say No is unseen or the hand is empty", () => {
    expect(jsnOdds(10, 0, 5)).toBe(0);
    expect(jsnOdds(10, 1, 0)).toBe(0);
  });
  it("matches the hypergeometric chance", () => {
    expect(jsnOdds(10, 1, 5)).toBeCloseTo(0.5, 10);
    expect(jsnOdds(10, 1, 10)).toBeCloseTo(1, 10);
    expect(jsnOdds(10, 2, 1)).toBeCloseTo(0.2, 10);
  });
  it("reads the target's hand size from the view", () => {
    const { state, me, others } = makeTable({ players: 3 });
    others[0]!.hand = [card.money(1), card.money(1)];
    const view = buildView(state, me.id);
    const odds = justSayNoOdds(view, others[0]!.id);
    expect(odds).toBeGreaterThan(0);
    expect(odds).toBeLessThan(0.2);
    expect(justSayNoOdds(view, others[1]!.id)).toBe(0);
  });
});
