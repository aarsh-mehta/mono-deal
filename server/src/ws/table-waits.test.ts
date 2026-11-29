import { afterEach, describe, expect, it, jest } from "bun:test";
import {
  CardType,
  GamePhase,
  PropertyColor,
  TurnPhase,
} from "../models/types.ts";
import {
  action,
  createTable,
  giveSet,
  money,
  playerOf,
  property,
  wildcard,
  type Table,
} from "./test-harness.ts";

let table: Table;
afterEach(() => {
  table?.destroy();
  jest.useRealTimers();
});

const rentCard = () => ({
  ...action(CardType.RentDual),
  colors: [PropertyColor.Brown, PropertyColor.LightBlue],
});

describe("rent played from a phone", () => {
  it("against bots is paid and the turn carries on", async () => {
    table = createTable();
    const { game, clients, code } = table.start({ humans: ["Owner"], bots: 2 });
    const [owner] = clients as [(typeof clients)[0]];
    const me = playerOf(game, owner!.id);
    giveSet(me, PropertyColor.Brown);
    const rent = rentCard();
    me.hand = [rent, money(1), money(1), money(1)];
    for (const p of game.players) {
      if (p.isBot) {
        p.hand = [];
        p.bank = [money(1), money(1), money(1)];
      }
    }

    owner!.send("PLAY_ACTION_CARD", {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    await table.botsIdle(code);

    expect(owner!.errors()).toEqual([]);
    expect(game.turn!.pendingAction).toBeNull();
    expect(game.turn!.phase).not.toBe(TurnPhase.ActionPending);
    // Each bot paid its share (the Brown pair charges 3 for a complete set).
    expect(me.bank.length).toBeGreaterThan(0);
  });

  it("against a player who has nothing to pay with does not wait", async () => {
    table = createTable();
    const { game, clients, code } = table.start({ humans: ["Owner", "Pauper"] });
    const [owner, pauper] = clients as [(typeof clients)[0], (typeof clients)[0]];
    const me = playerOf(game, owner!.id);
    giveSet(me, PropertyColor.Brown);
    const rent = rentCard();
    me.hand = [rent];
    const broke = playerOf(game, pauper!.id);
    broke.bank = [];
    broke.properties = [];

    owner!.send("PLAY_ACTION_CARD", {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    // Their screen offers "can't pay" and sends an empty payment.
    pauper!.send("PAY_WITH_CARDS", { cardIds: [] });
    await table.botsIdle(code);

    expect(pauper!.errors()).toEqual([]);
    expect(game.turn!.pendingAction).toBeNull();
    expect(game.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("against a player with a wildcard to hand over leaves nobody unable to place it", async () => {
    table = createTable();
    const { game, clients, code } = table.start({ humans: ["Owner", "Payer"] });
    const [owner, payer] = clients as [(typeof clients)[0], (typeof clients)[0]];
    const me = playerOf(game, owner!.id);
    giveSet(me, PropertyColor.Brown);
    const rent = rentCard();
    me.hand = [rent];
    const rainbow = wildcard(
      Object.values(PropertyColor).filter((c) => c !== PropertyColor.Unassigned),
      0,
    );
    const rich = playerOf(game, payer!.id);
    rich.bank = [];
    rich.properties = [
      { color: PropertyColor.Red, cards: [rainbow, property(PropertyColor.Red, 3)], house: null, hotel: null },
    ];

    owner!.send("PLAY_ACTION_CARD", {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    payer!.send("PAY_WITH_CARDS", {
      cardIds: rich.properties[0]!.cards.map((c) => c.id),
    });
    await table.botsIdle(code);

    // The owner is the one asked to place the wildcard, and is shown it.
    const asked = owner!.state().turn!.pendingWildcardAssignments!;
    expect(asked).toHaveLength(1);
    expect(asked[0]!.playerId).toBe(owner!.id);
    owner!.send("ASSIGN_RECEIVED_WILDCARD", {
      cardId: asked[0]!.cardId,
      color: asked[0]!.availableColors[0],
    });

    expect(owner!.errors()).toEqual([]);
    expect(game.turn!.phase).not.toBe(TurnPhase.ActionPending);
  });
});

describe("players who stop answering", () => {
  it("a connection that drops mid rent does not hold the table for good", () => {
    jest.useFakeTimers();
    table = createTable();
    const { game, clients } = table.start({ humans: ["Owner", "Gone", "Here"] });
    const [owner, gone, here] = clients as [
      (typeof clients)[0],
      (typeof clients)[0],
      (typeof clients)[0],
    ];
    const me = playerOf(game, owner!.id);
    giveSet(me, PropertyColor.Brown);
    const rent = rentCard();
    me.hand = [rent];
    playerOf(game, gone!.id).bank = [money(2)];
    playerOf(game, here!.id).bank = [money(2)];
    owner!.send("PLAY_ACTION_CARD", {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    here!.send("PAY_WITH_CARDS", { cardIds: playerOf(game, here!.id).bank.map((c) => c.id) });
    // The phone locked: its socket closes while the rent is still owed.
    table.drop(gone!);
    expect(game.turn!.pendingAction).not.toBeNull();

    jest.advanceTimersByTime(61_000);

    expect(game.turn!.pendingAction).toBeNull();
    expect(game.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    expect(game.phase).toBe(GamePhase.Playing);
  });

  it("somebody who leaves their screen open and never answers is made to pay in time", () => {
    jest.useFakeTimers();
    table = createTable();
    const { game, clients } = table.start({
      humans: ["Owner", "Asleep"],
      settings: { turnTimer: 30 },
    });
    const [owner, asleep] = clients as [(typeof clients)[0], (typeof clients)[0]];
    const me = playerOf(game, owner!.id);
    giveSet(me, PropertyColor.Brown);
    const rent = rentCard();
    me.hand = [rent];
    const sleeper = playerOf(game, asleep!.id);
    sleeper.bank = [money(2), money(1)];
    owner!.send("PLAY_ACTION_CARD", {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    expect(game.turn!.pendingAction).not.toBeNull();

    jest.advanceTimersByTime(29_000);
    expect(game.turn!.pendingAction).not.toBeNull();
    jest.advanceTimersByTime(3_000);

    expect(game.turn!.pendingAction).toBeNull();
    expect(game.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    expect(sleeper.bank.map((c) => c.value)).toEqual([1]);
    // Both screens were told.
    expect(asleep!.state().turn!.pendingAction).toBeNull();
    expect(owner!.state().turn!.pendingAction).toBeNull();
  });
});

describe("a turn left waiting on nothing", () => {
  it("is put right on the next tick and everyone is told", () => {
    jest.useFakeTimers();
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    // Whatever left it like this: marked as waiting with nothing to wait for.
    game.turn!.phase = TurnPhase.ActionPending;
    ann!.clear();
    bob!.clear();

    jest.advanceTimersByTime(1_100);

    expect(game.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    expect(ann!.state().turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    expect(bob!.state().turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("is put right when the player's screen asks where things are", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    game.turn!.phase = TurnPhase.ActionPending;
    ann!.clear();
    bob!.clear();

    ann!.send("SYNC");

    expect(game.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    // Both screens, not just the one that asked.
    expect(ann!.state().turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    expect(bob!.state().turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("an unchanged table is answered to the one who asked and nobody else", () => {
    table = createTable();
    const { clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    ann!.clear();
    bob!.clear();

    ann!.send("SYNC");

    expect(ann!.updates()).toBe(1);
    expect(bob!.updates()).toBe(0);
    expect(ann!.errors()).toEqual([]);
  });
});

describe("what the table hears when something other than a play changes it", () => {
  it("placing the last wildcard of a turn announces the next turn", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    const me = playerOf(game, ann!.id);
    const w = wildcard([PropertyColor.Red, PropertyColor.Yellow, PropertyColor.Green], 0);
    me.properties = [{ color: PropertyColor.Unassigned, cards: [w], house: null, hotel: null }];
    game.turn!.cardsPlayed = game.settings.movesPerTurn; // that was the last play
    game.turn!.phase = TurnPhase.ActionPending;
    game.turn!.pendingWildcardAssignments = [
      { playerId: ann!.id, cardId: w.id, availableColors: [PropertyColor.Red, PropertyColor.Unassigned] },
    ];
    game.turn!.pendingWildcardAssignment = game.turn!.pendingWildcardAssignments[0]!;
    me.hand = [];
    ann!.clear();
    bob!.clear();

    ann!.send("ASSIGN_RECEIVED_WILDCARD", { cardId: w.id, color: PropertyColor.Red });

    expect(game.turn!.playerId).toBe(bob!.id);
    const told = bob!.ws.inbox.filter((m) => m.type === "TURN_STARTED");
    expect(told).toHaveLength(1);
  });

  it("placing the wildcard that completes the winning set announces the winner", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    const me = playerOf(game, ann!.id);
    game.settings.setsToWin = 1;
    const w = wildcard([PropertyColor.Brown, PropertyColor.LightBlue], 1);
    me.properties = [
      { color: PropertyColor.Brown, cards: [property(PropertyColor.Brown)], house: null, hotel: null },
      { color: PropertyColor.Unassigned, cards: [w], house: null, hotel: null },
    ];
    game.turn!.phase = TurnPhase.ActionPending;
    game.turn!.pendingWildcardAssignments = [
      { playerId: ann!.id, cardId: w.id, availableColors: [PropertyColor.Brown, PropertyColor.LightBlue] },
    ];
    game.turn!.pendingWildcardAssignment = game.turn!.pendingWildcardAssignments[0]!;
    ann!.clear();
    bob!.clear();

    ann!.send("ASSIGN_RECEIVED_WILDCARD", { cardId: w.id, color: PropertyColor.Brown });

    expect(game.phase).toBe(GamePhase.Finished);
    expect(bob!.ws.inbox.filter((m) => m.type === "GAME_ENDED")).toHaveLength(1);
  });

  it("a building move that uses the last play announces the next turn", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"], settings: { movesPerTurn: 1 } });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    const me = playerOf(game, ann!.id);
    const [red] = [giveSet(me, PropertyColor.Red)];
    giveSet(me, PropertyColor.Green);
    me.properties[0]!.house = action(CardType.House, 3);
    void red;
    me.hand = [money(1)];
    ann!.clear();
    bob!.clear();

    ann!.send("MOVE_BUILDING", {
      cardId: me.properties[0]!.house!.id,
      to: { kind: "set", color: PropertyColor.Green },
    });

    expect(game.turn!.playerId).toBe(bob!.id);
    expect(bob!.ws.inbox.filter((m) => m.type === "TURN_STARTED")).toHaveLength(1);
  });
});

describe("announcing whose turn it is", () => {
  it("a bot handing the turn to a person says so", async () => {
    table = createTable();
    const { game, clients, code } = table.start({ humans: ["Ann"], bots: 1 });
    const [ann] = clients as [(typeof clients)[0]];
    const me = playerOf(game, ann!.id);
    me.hand = [money(1)];
    ann!.send("END_TURN");
    ann!.clear();

    await table.botsIdle(code);

    // The bot played its turn and the turn came back to Ann: she was told.
    expect(game.turn!.playerId).toBe(ann!.id);
    const told = ann!.ws.inbox.filter(
      (m) => m.type === "TURN_STARTED" && m.payload.playerId === ann!.id,
    );
    expect(told).toHaveLength(1);
  });

  it("a turn that ran out of time is announced to the next player", () => {
    jest.useFakeTimers();
    table = createTable();
    const { game, clients } = table.start({
      humans: ["Ann", "Bob"],
      settings: { turnTimer: 30 },
    });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    ann!.clear();
    bob!.clear();

    jest.advanceTimersByTime(31_000);

    expect(game.turn!.playerId).toBe(bob!.id);
    const told = bob!.ws.inbox.filter(
      (m) => m.type === "TURN_STARTED" && m.payload.playerId === bob!.id,
    );
    expect(told).toHaveLength(1);
  });

  it("a rematch announces the first turn once", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann, bob] = clients as [(typeof clients)[0], (typeof clients)[0]];
    game.phase = GamePhase.Finished;
    game.winner = ann!.id;
    ann!.clear();
    bob!.clear();

    ann!.send("REMATCH");

    expect(bob!.ws.inbox.filter((m) => m.type === "TURN_STARTED")).toHaveLength(1);
  });
});

describe("the plays a turn allows, over the wire", () => {
  /** Ann holds the turn with a Pass Go and money; a deck to draw from. */
  function passGoTable(settings: Record<string, unknown> = {}) {
    table = createTable();
    const t = table.start({ humans: ["Ann", "Bob"], settings });
    const [ann, bob] = t.clients as [(typeof t.clients)[0], (typeof t.clients)[0]];
    const me = playerOf(t.game, ann!.id);
    const go = action(CardType.PassGo);
    const cash = Array.from({ length: 8 }, () => money(1));
    me.hand = [go, ...cash];
    t.game.deck = Array.from({ length: 12 }, () => money(1));
    return { ...t, ann: ann!, bob: bob!, me, go, cash };
  }

  it("moves per turn 3: Pass Go and two more cards end the turn, and a fourth is not played", () => {
    const { game, ann, bob, me, go, cash } = passGoTable({ movesPerTurn: 3, maxHandSize: 999 });

    ann.send("PLAY_ACTION_CARD", { action: "passGo", cardId: go.id });
    expect(game.turn!.cardsPlayed).toBe(1);
    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[0]!.id });
    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[1]!.id });

    expect(game.turn!.playerId).toBe(bob.id);
    // The fourth card was already on its way.
    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[2]!.id });

    expect(ann.errors()).toEqual([]);
    expect(me.hand.map((c) => c.id)).toContain(cash[2]!.id);
    expect(me.bank).toHaveLength(2);
  });

  it("moves per turn 3 with a hand over the limit: the turn stays for discards, and still no fourth play", () => {
    const { game, ann, me, go, cash } = passGoTable({ movesPerTurn: 3, maxHandSize: 7 });

    ann.send("PLAY_ACTION_CARD", { action: "passGo", cardId: go.id });
    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[0]!.id });
    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[1]!.id });
    expect(game.turn!.playerId).toBe(ann.id);
    expect(me.hand.length).toBeGreaterThan(7);
    ann.clear();

    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[2]!.id });
    ann.send("PLAY_ACTION_CARD", { action: "doubleTheRent", cardId: cash[3]!.id });

    expect(ann.errors().length).toBeGreaterThan(0);
    expect(me.hand.map((c) => c.id)).toContain(cash[2]!.id);
    expect(game.turn!.cardsPlayed).toBe(3);
  });

  it("the same Pass Go sent twice is one play", () => {
    const { game, ann, go } = passGoTable({ movesPerTurn: 3, maxHandSize: 999 });

    ann.send("PLAY_ACTION_CARD", { action: "passGo", cardId: go.id });
    ann.send("PLAY_ACTION_CARD", { action: "passGo", cardId: go.id });

    expect(ann.errors()).toEqual([]);
    expect(game.turn!.cardsPlayed).toBe(1);
  });

  it("discarding down to the limit ends the turn without waiting for End Turn, and a late End Turn is quiet", () => {
    jest.useFakeTimers();
    const { game, ann, bob, me, go, cash } = passGoTable({ movesPerTurn: 3, maxHandSize: 7 });
    ann.send("PLAY_ACTION_CARD", { action: "passGo", cardId: go.id });
    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[0]!.id });
    ann.send("PLAY_CARD_TO_BANK", { cardId: cash[1]!.id });
    const excess = me.hand.length - 7;
    expect(excess).toBeGreaterThan(0);

    ann.send("DISCARD_CARDS", { cardIds: me.hand.slice(0, excess).map((c) => c.id) });
    jest.advanceTimersByTime(1_100);
    expect(game.turn!.playerId).toBe(bob.id);
    ann.send("END_TURN");

    expect(ann.errors()).toEqual([]);
    expect(game.turn!.playerId).toBe(bob.id);
  });
});
