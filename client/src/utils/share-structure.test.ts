import { describe, expect, test } from "bun:test";
import { shareStructure } from "./share-structure";

/** What the server sends: parsed fresh each time, so nothing is shared. */
const fresh = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const state = {
  id: "ABC123",
  turn: { playerId: "a", cardsPlayed: 1 },
  settings: { setsToWin: 3, movesPerTurn: 3 },
  players: [
    { id: "a", bank: [{ id: "c1", value: 1 }], properties: [{ color: "red", cards: [{ id: "c2" }] }] },
    { id: "b", bank: [], properties: [] },
  ],
  discardPile: [{ id: "d1" }, { id: "d2" }],
};

describe("shareStructure", () => {
  test("an identical update comes back as the same object", () => {
    expect(shareStructure(state, fresh(state))).toBe(state);
  });

  test("a change replaces only the path down to it", () => {
    const next = fresh(state);
    next.players[0].bank.push({ id: "c9", value: 2 });
    const shared = shareStructure(state, next);

    expect(shared).toEqual(next);
    expect(shared).not.toBe(state);
    expect(shared.players).not.toBe(state.players);
    expect(shared.players[0]).not.toBe(state.players[0]);
    expect(shared.players[0].bank).not.toBe(state.players[0].bank);
    // Everything beside the change keeps its identity.
    expect(shared.players[0].bank[0]).toBe(state.players[0].bank[0]);
    expect(shared.players[0].properties).toBe(state.players[0].properties);
    expect(shared.players[1]).toBe(state.players[1]);
    expect(shared.turn).toBe(state.turn);
    expect(shared.settings).toBe(state.settings);
    expect(shared.discardPile).toBe(state.discardPile);
  });

  test("a changed primitive replaces its parents but not its siblings", () => {
    const next = fresh(state);
    next.turn.cardsPlayed = 2;
    const shared = shareStructure(state, next);
    expect(shared.turn).not.toBe(state.turn);
    expect(shared.turn.cardsPlayed).toBe(2);
    expect(shared.players).toBe(state.players);
  });

  test("arrays that gain, lose or reorder items are new, their equal items are kept", () => {
    const grown = shareStructure(state, { ...fresh(state), discardPile: [{ id: "d1" }, { id: "d2" }, { id: "d3" }] });
    expect(grown.discardPile).toHaveLength(3);
    expect(grown.discardPile[0]).toBe(state.discardPile[0]);

    const shrunk = shareStructure(state, { ...fresh(state), discardPile: [{ id: "d1" }] });
    expect(shrunk.discardPile).toEqual([{ id: "d1" }]);
    expect(shrunk.discardPile[0]).toBe(state.discardPile[0]);

    const swapped = shareStructure(state, { ...fresh(state), discardPile: [{ id: "d2" }, { id: "d1" }] });
    expect(swapped.discardPile).toEqual([{ id: "d2" }, { id: "d1" }]);
    expect(swapped.discardPile).not.toBe(state.discardPile);
  });

  test("added and removed keys count as changes", () => {
    const added = shareStructure({ a: 1 }, { a: 1, b: 2 });
    expect(added).toEqual({ a: 1, b: 2 });
    const removed = shareStructure({ a: 1, b: 2 }, { a: 1 });
    expect(removed).toEqual({ a: 1 });
    const swapped = shareStructure({ a: 1, b: 2 }, { a: 1, c: 2 });
    expect(swapped).toEqual({ a: 1, c: 2 });
  });

  test("nothing to compare against, or a different shape, returns the update as is", () => {
    const next = fresh(state);
    expect(shareStructure(null, next)).toBe(next);
    expect(shareStructure(undefined, next)).toBe(next);
    expect(shareStructure({ players: {} }, { players: [] })).toEqual({ players: [] });
    expect(shareStructure([1], { 0: 1 })).toEqual({ 0: 1 });
    expect(shareStructure({ x: null }, { x: { y: 1 } })).toEqual({ x: { y: 1 } });
    expect(shareStructure({ x: { y: 1 } }, { x: null })).toEqual({ x: null });
  });

  test("the previous state is never modified", () => {
    const before = JSON.stringify(state);
    const next = fresh(state);
    next.players[1].bank.push({ id: "z", value: 5 });
    shareStructure(state, next);
    expect(JSON.stringify(state)).toBe(before);
  });
});
