import { describe, it, expect } from "bun:test";
import { buildView } from "./view.ts";
import {
  cloneState,
  isPlaceholder,
  positionHash,
  toSimState,
} from "./sim.ts";
import { card, makeTable } from "./test-helpers.ts";

function simFor(setup: (t: ReturnType<typeof makeTable>) => void = () => {}) {
  const table = makeTable({ players: 3 });
  setup(table);
  const view = buildView(table.state, table.me.id);
  return { ...table, view, sim: toSimState(view) };
}

describe("toSimState", () => {
  it("opponent hands are placeholders of the right length", () => {
    const { sim, me, others } = simFor(({ me, others }) => {
      me.hand = [card.money(1)];
      others[0]!.hand = [card.money(2), card.money(3), card.money(4), card.money(5)];
    });
    const mine = sim.players.find((p) => p.id === me.id)!;
    const theirs = sim.players.find((p) => p.id === others[0]!.id)!;
    expect(mine.hand.map((c) => c.id)).toEqual([me.hand[0]!.id]);
    expect(theirs.hand).toHaveLength(4);
    expect(theirs.hand.every(isPlaceholder)).toBe(true);
  });

  it("keeps the seat order and the turn", () => {
    const { sim, state, me } = simFor();
    expect(sim.players.map((p) => p.id)).toEqual(state.players.map((p) => p.id));
    expect(sim.players[sim.currentPlayerIndex]!.id).toBe(me.id);
    expect(sim.turn!.playerId).toBe(me.id);
  });

  it("deck is at most 12 placeholders and sized by what can be drawn", () => {
    const big = simFor(({ state }) => {
      state.deck = state.deck.slice(0, 50);
    });
    expect(big.sim.deck).toHaveLength(12);
    expect(big.sim.deck.every(isPlaceholder)).toBe(true);

    const empty = simFor(({ state }) => {
      state.deck = [];
      state.discardPile = [];
    });
    expect(empty.sim.deck).toHaveLength(0);

    const reshuffle = simFor(({ state }) => {
      state.deck = state.deck.slice(0, 5);
      state.discardPile = [card.money(1), card.money(2)];
    });
    expect(reshuffle.sim.deck).toHaveLength(7);
    expect(reshuffle.sim.discardPile).toHaveLength(0);
  });
});

describe("cloneState", () => {
  it("does not change the original", () => {
    const { sim, engine, me } = simFor(({ me }) => {
      me.hand = [card.money(3)];
    });
    const copy = cloneState(sim);
    engine.playCardToBank(copy, me.id, me.hand[0]!.id);

    const original = sim.players.find((p) => p.id === me.id)!;
    expect(original.bank).toHaveLength(0);
    expect(original.hand).toHaveLength(1);
    expect(copy.players.find((p) => p.id === me.id)!.bank).toHaveLength(1);
  });
});

describe("positionHash", () => {
  it("ignores the order the same cards were played in", () => {
    const a = card.money(1);
    const b = card.money(2);
    const { sim, engine, me } = simFor(({ me }) => {
      me.hand = [a, b];
    });
    const ab = cloneState(sim);
    engine.playCardToBank(ab, me.id, a.id);
    engine.playCardToBank(ab, me.id, b.id);
    const ba = cloneState(sim);
    engine.playCardToBank(ba, me.id, b.id);
    engine.playCardToBank(ba, me.id, a.id);
    const justA = cloneState(sim);
    engine.playCardToBank(justA, me.id, a.id);

    expect(positionHash(ab, me.id)).toBe(positionHash(ba, me.id));
    expect(positionHash(ab, me.id)).not.toBe(positionHash(justA, me.id));
  });
});
