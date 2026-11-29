import { describe, it, expect } from "bun:test";
import {
  CardType,
  PropertyColor as C,
} from "../../models/types.ts";
import { createDeck } from "../deck.ts";
import { buildView } from "./view.ts";
import { cloneState, toSimState } from "./sim.ts";
import {
  applyStep,
  generateCandidates,
  type Candidate,
  type Step,
} from "./candidates.ts";
import { card, dealCard, giveSet, makeTable } from "./test-helpers.ts";

type Table = ReturnType<typeof makeTable>;

function candidatesOf(t: Table): Candidate[] {
  return generateCandidates(toSimState(buildView(t.state, t.me.id)), t.me.id);
}
const ops = (c: Candidate) => c.steps.map((s) => s.op);
const actions = (c: Candidate) =>
  c.steps.flatMap((s) => (s.op === "action" ? [s.payload.action] : []));

describe("generateCandidates", () => {
  it("offers bank, property, each colour for a wildcard, and rent", () => {
    const t = makeTable();
    giveSet(t.me, C.Red, 1);
    const money = card.money(1);
    const red = card.prop(C.Red);
    const wild = card.wild([C.Red, C.Yellow]);
    const rent = card.rent(C.Red, C.Yellow);
    t.me.hand = [money, red, wild, rent];
    const found = candidatesOf(t);

    const has = (pred: (s: Step) => boolean) => found.some((c) => c.steps.length === 1 && pred(c.steps[0]!));
    expect(has((s) => s.op === "bank" && s.cardId === money.id)).toBe(true);
    expect(has((s) => s.op === "property" && s.cardId === red.id && s.color === C.Red)).toBe(true);
    expect(has((s) => s.op === "property" && s.cardId === wild.id && s.color === C.Red)).toBe(true);
    expect(has((s) => s.op === "property" && s.cardId === wild.id && s.color === C.Yellow)).toBe(true);
    expect(has((s) => s.op === "action" && s.payload.action === "rentDual" && s.payload.color === C.Red)).toBe(true);
    expect(has((s) => s.op === "action" && s.payload.action === "rentDual" && s.payload.color === C.Yellow)).toBe(false);
    expect(has((s) => s.op === "bank" && s.cardId === red.id)).toBe(false);
  });

  it("Double the Rent appears only inside a compound with a rent card and enough moves", () => {
    const t = makeTable();
    giveSet(t.me, C.Red, 2);
    t.me.hand = [card.action(CardType.DoubleTheRent), card.rent(C.Red, C.Yellow)];
    const withMoves = candidatesOf(t);
    const compound = withMoves.find((c) => actions(c).join() === "doubleTheRent,rentDual");
    expect(compound?.moves).toBe(2);
    expect(withMoves.every((c) => c.steps.length > 1 || actions(c)[0] !== "doubleTheRent")).toBe(true);

    t.state.turn!.cardsPlayed = t.state.settings.movesPerTurn - 1; // one move left
    expect(candidatesOf(t).some((c) => actions(c).includes("doubleTheRent"))).toBe(false);

    const u = makeTable();
    giveSet(u.me, C.Red, 2);
    u.me.hand = [card.action(CardType.DoubleTheRent), card.action(CardType.DoubleTheRent), card.rent(C.Red, C.Yellow)];
    expect(candidatesOf(u).some((c) => actions(c).join() === "doubleTheRent,doubleTheRent,rentDual" && c.moves === 3)).toBe(true);
  });

  it("identical cards count once", () => {
    const t = makeTable();
    t.me.hand = [card.money(1), card.money(1)];
    const banks = candidatesOf(t).filter((c) => ops(c)[0] === "bank");
    expect(banks).toHaveLength(1);
  });

  it("opponents with identical tables count once; different tables count twice", () => {
    const t = makeTable({ players: 3 });
    giveSet(t.others[0]!, C.Red, 1);
    giveSet(t.others[1]!, C.Red, 1);
    t.me.hand = [card.action(CardType.SlyDeal)];
    const slyTargets = (x: Table) =>
      candidatesOf(x).filter((c) => actions(c)[0] === "slyDeal");
    expect(slyTargets(t)).toHaveLength(1);

    giveSet(t.others[1]!, C.Brown, 1);
    expect(slyTargets(t).length).toBe(3); // Red from the first, Red and Brown from the second
  });

  it("never targets a disconnected opponent; with nobody connected only bank, property and Pass Go remain", () => {
    const t = makeTable();
    giveSet(t.others[0]!, C.Red, 1);
    t.others[0]!.connected = false;
    t.me.hand = [
      card.money(1),
      card.action(CardType.PassGo),
      card.action(CardType.SlyDeal),
      card.action(CardType.DebtCollector),
      card.action(CardType.Birthday),
      card.prop(C.Green),
    ];
    const found = candidatesOf(t);
    const played = found.flatMap(actions);
    expect(played).toEqual(["passGo"]);
    expect(found.some((c) => ops(c)[0] === "bank")).toBe(true);
    expect(found.some((c) => ops(c)[0] === "property")).toBe(true);
  });

  it("flips are free unless wildcardFlipCountsAsMove", () => {
    const build = (flip: boolean) => {
      const t = makeTable({ settings: { wildcardFlipCountsAsMove: flip } });
      giveSet(t.me, C.Red, 1);
      t.me.properties.push({ color: C.Yellow, cards: [card.wild([C.Red, C.Yellow])], house: null, hotel: null });
      return candidatesOf(t).filter((c) => ops(c)[0] === "rearrange");
    };
    const free = build(false);
    expect(free.length).toBeGreaterThan(0);
    expect(free.every((c) => c.free && c.moves === 0)).toBe(true);
    const costly = build(true);
    expect(costly.every((c) => !c.free && c.moves === 1)).toBe(true);
  });

  it("offers a House for a complete set without one, and building moves", () => {
    const t = makeTable();
    giveSet(t.me, C.Red);
    t.me.properties[0]!.house = card.action(CardType.House);
    giveSet(t.me, C.Green);
    t.me.hand = [card.action(CardType.House)];
    const found = candidatesOf(t);
    const houses = found.filter((c) => actions(c)[0] === "house");
    expect(houses.map((c) => (c.steps[0] as { payload: { setColor: C } }).payload.setColor)).toEqual([C.Green]);
    const moves = found.filter((c) => ops(c)[0] === "moveBuilding");
    expect(moves.length).toBe(2); // to the bank and to Green
  });

  it("prices a building move at one move per card, whatever the flip setting", () => {
    for (const flip of [false, true]) {
      const t = makeTable({ settings: { wildcardFlipCountsAsMove: flip } });
      giveSet(t.me, C.Red);
      t.me.properties[0]!.house = card.action(CardType.House);
      t.me.properties[0]!.hotel = card.action(CardType.Hotel);
      giveSet(t.me, C.Green);
      giveSet(t.me, C.DarkBlue);
      t.me.properties[2]!.house = card.action(CardType.House);
      const moves = candidatesOf(t).filter((c) => ops(c)[0] === "moveBuilding");
      const cost = (from: string) =>
        moves.filter((c) => c.label.includes(`${from}`)).map((c) => `${c.moves}${c.free ? "free" : ""}`);
      // The Red house+hotel costs 2; the lone Dark Blue house costs 1; neither is free.
      expect(new Set(cost(C.Red))).toEqual(new Set(["2"]));
      expect(new Set(cost(C.DarkBlue))).toEqual(new Set(["1"]));
      expect(moves.some((c) => c.free)).toBe(false);
    }
  });

  it("does not offer a building move the turn has too few moves left for", () => {
    const t = makeTable();
    giveSet(t.me, C.Red);
    t.me.properties[0]!.house = card.action(CardType.House);
    t.me.properties[0]!.hotel = card.action(CardType.Hotel);
    giveSet(t.me, C.Green);
    t.state.turn!.cardsPlayed = t.state.settings.movesPerTurn - 1; // one move left
    const moves = candidatesOf(t).filter((c) => ops(c)[0] === "moveBuilding");
    expect(moves).toEqual([]);
  });

  it("offers nothing once the turn is not the bot's or the game is over", () => {
    const t = makeTable();
    t.me.hand = [card.money(1)];
    const sim = toSimState(buildView(t.state, t.me.id));
    expect(generateCandidates(sim, t.me.id).length).toBeGreaterThan(0);

    sim.turn!.playerId = t.others[0]!.id;
    expect(generateCandidates(sim, t.me.id)).toEqual([]);
  });

  it("does not offer Pass Go when fewer than two cards can be drawn", () => {
    const t = makeTable();
    t.me.hand = [card.action(CardType.PassGo)];
    t.state.deck = t.state.deck.slice(0, 1);
    t.state.discardPile = [];
    expect(candidatesOf(t).some((c) => actions(c)[0] === "passGo")).toBe(false);
    t.state.deck = t.state.deck.concat(createDeck(1).slice(0, 5));
    expect(candidatesOf(t).some((c) => actions(c)[0] === "passGo")).toBe(true);
  });

  it("does not offer a House the engine would put on a set that already has one", () => {
    // Two complete Dark Blue sets, the first built up: the engine takes the first complete set of a colour.
    const t = makeTable();
    giveSet(t.me, C.DarkBlue);
    t.me.properties[0]!.house = card.action(CardType.House);
    giveSet(t.me, C.DarkBlue);
    t.me.hand = [card.action(CardType.House)];
    expect(candidatesOf(t).some((c) => actions(c)[0] === "house")).toBe(false);
  });

  it("never plays a placeholder card", () => {
    const t = makeTable();
    t.me.hand = [card.money(1)];
    const sim = toSimState(buildView(t.state, t.me.id));
    sim.players.find((p) => p.id === t.me.id)!.hand.push({ id: "hidden_x", type: CardType.Money, value: 0 });
    const found = generateCandidates(sim, t.me.id);
    expect(JSON.stringify(found)).not.toContain("hidden_x");
  });

  it("every candidate is accepted by the engine on random positions", () => {
    let seed = 5;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let tried = 0;
    for (let n = 0; n < 300; n++) {
      const t = makeTable({ players: 2 + Math.floor(rng() * 3), settings: { wildcardFlipCountsAsMove: rng() < 0.5, requireHouseBeforeHotel: rng() < 0.5 } });
      const pile = createDeck(1).sort(() => rng() - 0.5);
      for (const p of t.state.players) {
        for (const c of pile.splice(0, 10)) dealCard(p, c, p === t.me, rng);
      }
      const sim = toSimState(buildView(t.state, t.me.id));
      for (const cand of generateCandidates(sim, t.me.id)) {
        const copy = cloneState(sim);
        for (const step of cand.steps) applyStep(t.engine, copy, t.me.id, step);
        tried++;
      }
    }
    expect(tried).toBeGreaterThan(1000);
  });
});
