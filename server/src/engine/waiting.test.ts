import { describe, expect, it } from "bun:test";
import { GameEngine } from "./game-engine.ts";
import {
  type Card,
  type GameState,
  type Player,
  CardType,
  GamePhase,
  PropertyColor,
  TurnPhase,
  SET_SIZE,
} from "../models/types.ts";

/**
 * Tables that must never be left waiting on something that cannot happen:
 * rent, Debt Collector, Birthday, Just Say No chains, wildcards handed over as
 * payment, players who are not there.
 */

let serial = 0;
const money = (value: number): Card => ({
  id: `w${++serial}`,
  type: CardType.Money,
  value,
});
const prop = (color: PropertyColor, value = 1): Card => ({
  id: `w${++serial}`,
  type: CardType.Property,
  value,
  colors: [color],
});
const wild = (colors: PropertyColor[], value = 0): Card => ({
  id: `w${++serial}`,
  type: CardType.PropertyWildcard,
  value,
  colors,
});
const act = (type: CardType, extra: Partial<Card> = {}): Card => ({
  id: `w${++serial}`,
  type,
  value: 1,
  ...extra,
});

function table(
  humans: number,
  bots = 0,
  settings: Partial<GameState["settings"]> = {},
) {
  const engine = new GameEngine();
  const state = engine.createGame("WAIT");
  state.settings = { ...state.settings, turnTimer: 0, ...settings };
  const players: Player[] = [];
  for (let i = 0; i < humans + bots; i++) {
    const p = engine.addPlayer(state, `P${i}`);
    if (i >= humans) p.isBot = true;
    players.push(p);
  }
  engine.startGame(state);
  // Seat 0 holds the turn with a clean slate, whatever the shuffle dealt.
  state.currentPlayerIndex = 0;
  state.turn!.playerId = players[0]!.id;
  for (const p of players) p.hand = [];
  return { engine, state, players, owner: players[0]!, others: players.slice(1) };
}

/** `owner` holds a Brown pair to charge rent on, and a rent card for it. */
function withRent(owner: Player): Card {
  owner.properties.push({
    color: PropertyColor.Brown,
    cards: [prop(PropertyColor.Brown), prop(PropertyColor.Brown)],
    house: null,
    hotel: null,
  });
  const rent = act(CardType.RentDual, {
    colors: [PropertyColor.Brown, PropertyColor.LightBlue],
  });
  owner.hand.push(rent);
  return rent;
}

const playRent = (engine: GameEngine, state: GameState, owner: Player, rent: Card) =>
  engine.playActionCard(state, owner.id, {
    action: "rentDual",
    cardId: rent.id,
    color: PropertyColor.Brown,
  });

describe("an action with nobody to answer it", () => {
  it("a Birthday at a table where everyone else is away does not wait", () => {
    const { engine, state, owner, others } = table(2, 0);
    for (const p of others) p.connected = false;
    const birthday = act(CardType.Birthday);
    owner.hand.push(birthday);

    engine.playActionCard(state, owner.id, {
      action: "birthday",
      cardId: birthday.id,
    });

    expect(state.turn!.pendingAction).toBeNull();
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("a rent at a table where everyone else is away does not wait", () => {
    const { engine, state, owner, others } = table(2, 0);
    const rent = withRent(owner);
    for (const p of others) p.connected = false;

    playRent(engine, state, owner, rent);

    expect(state.turn!.pendingAction).toBeNull();
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });
});

describe("a target nobody could ever answer for", () => {
  it.each(["debtCollector", "rentWild"] as const)(
    "%s aimed at yourself is refused and the card stays in hand",
    (kind) => {
      const { engine, state, owner } = table(2, 0);
      const card =
        kind === "debtCollector"
          ? act(CardType.DebtCollector)
          : act(CardType.RentWild, { colors: Object.values(PropertyColor) });
      owner.hand.push(card);
      withRent(owner);
      const before = structuredClone(state);

      expect(() =>
        engine.playActionCard(
          state,
          owner.id,
          kind === "debtCollector"
            ? { action: kind, cardId: card.id, targetPlayerId: owner.id }
            : {
                action: kind,
                cardId: card.id,
                color: PropertyColor.Brown,
                targetPlayerId: owner.id,
              },
        ),
      ).toThrow("You cannot target yourself");

      expect(state).toEqual(before);
    },
  );

  it("an action aimed at somebody who is not at the table is refused", () => {
    const { engine, state, owner } = table(2, 0);
    const dc = act(CardType.DebtCollector);
    owner.hand.push(dc);

    expect(() =>
      engine.playActionCard(state, owner.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: "nobody",
      }),
    ).toThrow("Player not found");

    expect(owner.hand).toContain(dc);
    expect(state.turn!.pendingAction).toBeNull();
  });

  it("a Sly Deal for a card that is not on the target's table is refused up front", () => {
    const { engine, state, owner, others } = table(2, 0);
    const sly = act(CardType.SlyDeal);
    owner.hand.push(sly);

    expect(() =>
      engine.playActionCard(state, owner.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: others[0]!.id,
        targetCardId: "not-there",
      }),
    ).toThrow("Target card not found on table");

    expect(owner.hand).toContain(sly);
    expect(state.turn!.cardsPlayed).toBe(0);
  });
});

describe("Just Say No", () => {
  function rentAgainstTwo() {
    const t = table(3, 0);
    const rent = withRent(t.owner);
    for (const p of t.others) p.bank = [money(2), money(2), money(1)];
    t.others[0]!.hand = [act(CardType.JustSayNo)];
    playRent(t.engine, t.state, t.owner, rent);
    return t;
  }

  it("cannot be said by the player whose own action it is", () => {
    const { engine, state, owner } = rentAgainstTwo();
    owner.hand.push(act(CardType.JustSayNo));

    expect(() => engine.respondJustSayNo(state, owner.id)).toThrow(
      "You are not a target of this action",
    );

    expect(state.turn!.pendingAction!.justSayNoChain).toBeUndefined();
  });

  it("cannot be said by somebody who has already answered", () => {
    const { engine, state, others } = rentAgainstTwo();
    const [first, second] = others as [Player, Player];
    engine.respondPayWithCards(state, first.id, first.bank.map((c) => c.id));
    second.hand = [act(CardType.JustSayNo)];
    first.hand = [act(CardType.JustSayNo)];

    expect(() => engine.respondJustSayNo(state, first.id)).toThrow();

    expect(state.turn!.pendingAction!.justSayNoChain).toBeUndefined();
  });

  it("cannot be said twice in a row by the same player", () => {
    const { engine, state, others } = rentAgainstTwo();
    const [first] = others as [Player];
    first.hand = [act(CardType.JustSayNo), act(CardType.JustSayNo)];
    engine.respondJustSayNo(state, first.id);
    const chain = { ...state.turn!.pendingAction!.justSayNoChain! };

    expect(() => engine.respondJustSayNo(state, first.id)).toThrow();

    expect(state.turn!.pendingAction!.justSayNoChain).toEqual(chain);
    expect(first.hand).toHaveLength(1);
  });

  it("a bystander cannot answer for the players in a chain", () => {
    const { engine, state, others } = rentAgainstTwo();
    const [first, second] = others as [Player, Player];
    engine.respondJustSayNo(state, first.id);
    second.hand = [act(CardType.JustSayNo)];

    expect(() => engine.respondJustSayNo(state, second.id)).toThrow(
      "not involved",
    );
    expect(() => engine.respondAcceptAction(state, second.id)).toThrow(
      "not involved",
    );
  });
});

describe("accepting a payment", () => {
  it("is not a way out of paying: whoever owes it has to pay", () => {
    const { engine, state, owner, others } = table(2, 0);
    const rent = withRent(owner);
    const payer = others[0]!;
    payer.bank = [money(5)];
    playRent(engine, state, owner, rent);

    expect(() => engine.respondAcceptAction(state, payer.id)).toThrow(
      "You have to pay what you owe",
    );

    expect(state.turn!.pendingAction).not.toBeNull();
    expect(payer.bank).toHaveLength(1);
  });

  it("is how somebody with nothing on the table answers", () => {
    const { engine, state, owner, others } = table(2, 0);
    const rent = withRent(owner);
    playRent(engine, state, owner, rent);

    engine.respondAcceptAction(state, others[0]!.id);

    expect(state.turn!.pendingAction).toBeNull();
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("paying nothing is fine for somebody with nothing to pay", () => {
    const { engine, state, owner, others } = table(2, 0);
    const rent = withRent(owner);
    playRent(engine, state, owner, rent);

    engine.respondPayWithCards(state, others[0]!.id, []);

    expect(state.turn!.pendingAction).toBeNull();
  });
});

describe("wildcards handed over", () => {
  /** A Force Deal in which both sides receive a multi-colour wildcard. */
  function bothReceiveWildcards() {
    const t = table(2, 0);
    const mine = wild(Object.values(PropertyColor).filter((c) => c !== PropertyColor.Unassigned), 0);
    const theirs = wild(Object.values(PropertyColor).filter((c) => c !== PropertyColor.Unassigned), 0);
    t.owner.properties.push({
      color: PropertyColor.Unassigned,
      cards: [mine],
      house: null,
      hotel: null,
    });
    const target = t.others[0]!;
    target.properties.push({
      color: PropertyColor.Unassigned,
      cards: [theirs],
      house: null,
      hotel: null,
    });
    const fd = act(CardType.ForceDeal);
    t.owner.hand.push(fd);
    t.engine.playActionCard(t.state, t.owner.id, {
      action: "forceDeal",
      cardId: fd.id,
      myCardId: mine.id,
      targetPlayerId: target.id,
      targetCardId: theirs.id,
    });
    t.engine.respondAcceptAction(t.state, target.id);
    return { ...t, target, mine, theirs };
  }

  it("each side is asked to place the card they received", () => {
    const { state, owner, target } = bothReceiveWildcards();

    expect(state.turn!.pendingWildcardAssignments!.map((a) => a.playerId).sort()).toEqual(
      [owner.id, target.id].sort(),
    );
    expect(state.turn!.phase).toBe(TurnPhase.ActionPending);
  });

  it("the second player's wildcard can be placed before the first player's", () => {
    const { engine, state, owner, target, mine } = bothReceiveWildcards();
    const theirs = state.turn!.pendingWildcardAssignments!.find(
      (a) => a.playerId === target.id,
    )!;

    engine.assignReceivedWildcard(state, target.id, theirs.cardId, theirs.availableColors[0]!);
    expect(state.turn!.phase).toBe(TurnPhase.ActionPending);
    const first = state.turn!.pendingWildcardAssignments![0]!;
    expect(first.playerId).toBe(owner.id);
    engine.assignReceivedWildcard(state, owner.id, first.cardId, first.availableColors[0]!);

    expect(state.turn!.pendingWildcardAssignments).toEqual([]);
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    void mine;
  });
});

describe("how long the table waits for an answer", () => {
  it("a player who never answers a rent pays it when their time is up", () => {
    const { engine, state, owner, others } = table(2, 0, { turnTimer: 30 });
    const rent = withRent(owner);
    const payer = others[0]!;
    payer.bank = [money(2), money(1)];
    state.turn!.expiresAt = Date.now() + 20_000;
    playRent(engine, state, owner, rent);
    const turn = state.turn!;
    // The turn clock is paused; there is a deadline for the answer instead.
    expect(turn.expiresAt).toBeNull();
    expect(turn.responseExpiresAt).toBeGreaterThan(Date.now());
    expect(turn.pausedTimeLeft).toBeGreaterThan(0);

    turn.responseExpiresAt = Date.now() - 1;
    engine.handleTurnTimeout(state);

    expect(state.turn!.pendingAction).toBeNull();
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
    expect(owner.bank.reduce((n, c) => n + c.value, 0)).toBe(2);
    // Their turn clock carries on from where it stopped.
    expect(state.turn!.expiresAt).toBeGreaterThan(Date.now());
    expect(state.turn!.responseExpiresAt).toBeNull();
  });

  it("an unanswered Just Say No is settled when time is up", () => {
    const { engine, state, owner, others } = table(2, 0, { turnTimer: 30 });
    const rent = withRent(owner);
    const payer = others[0]!;
    payer.bank = [money(2)];
    payer.hand = [act(CardType.JustSayNo)];
    playRent(engine, state, owner, rent);
    engine.respondJustSayNo(state, payer.id);
    expect(state.turn!.pendingAction!.justSayNoChain).toBeDefined();

    state.turn!.responseExpiresAt = Date.now() - 1;
    engine.handleTurnTimeout(state);

    // The owner did not answer the no, so it stands: nothing is paid.
    expect(state.turn!.pendingAction).toBeNull();
    expect(payer.bank).toHaveLength(1);
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("an unplaced wildcard is placed when time is up", () => {
    const { engine, state, owner, others } = table(2, 0, { turnTimer: 30 });
    const rent = withRent(owner);
    const payer = others[0]!;
    const w = wild(
      Object.values(PropertyColor).filter((c) => c !== PropertyColor.Unassigned),
      0,
    );
    payer.properties.push({
      color: PropertyColor.Red,
      cards: [w],
      house: null,
      hotel: null,
    });
    playRent(engine, state, owner, rent);
    engine.respondPayWithCards(state, payer.id, [w.id]);
    expect(state.turn!.pendingWildcardAssignments).toHaveLength(1);
    expect(state.turn!.phase).toBe(TurnPhase.ActionPending);

    state.turn!.responseExpiresAt = Date.now() - 1;
    engine.handleTurnTimeout(state);

    expect(state.turn!.pendingWildcardAssignments).toEqual([]);
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("a room without a turn timer sets no deadline", () => {
    const { engine, state, owner } = table(2, 0, { turnTimer: 0 });
    const rent = withRent(owner);
    playRent(engine, state, owner, rent);
    expect(state.turn!.responseExpiresAt ?? null).toBeNull();
  });

  it("the watchdog does not answer for a person who is still at the table", () => {
    const { engine, state, others } = table(1, 1);
    const bot = others[0]!;
    const human = state.players.find((p) => !p.isBot)!;
    // The bot has the turn and has charged the human rent; the human is deciding.
    state.currentPlayerIndex = state.players.indexOf(bot);
    state.turn!.playerId = bot.id;
    bot.properties.push({
      color: PropertyColor.Brown,
      cards: [prop(PropertyColor.Brown), prop(PropertyColor.Brown)],
      house: null,
      hotel: null,
    });
    const rent = act(CardType.RentDual, {
      colors: [PropertyColor.Brown, PropertyColor.LightBlue],
    });
    bot.hand.push(rent);
    human.bank = [money(2), money(1)];
    engine.playActionCard(state, bot.id, {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    state.lastActivityAt = Date.now() - 45_000;

    engine.handleTurnTimeout(state);

    expect(state.turn!.pendingAction).not.toBeNull();
    expect(human.bank).toHaveLength(2);
  });

  it("the watchdog still frees a bot that is stuck waiting on another bot", () => {
    const { engine, state, others } = table(1, 2);
    const [a, b] = others as [Player, Player];
    state.currentPlayerIndex = state.players.indexOf(a);
    state.turn!.playerId = a.id;
    const dc = act(CardType.DebtCollector);
    a.hand.push(dc);
    engine.playActionCard(state, a.id, {
      action: "debtCollector",
      cardId: dc.id,
      targetPlayerId: b.id,
    });
    state.lastActivityAt = Date.now() - 45_000;

    engine.handleTurnTimeout(state);

    expect(state.turn!.pendingAction).toBeNull();
  });
});

describe("a turn left waiting on nothing", () => {
  it("is put right: marked as waiting with nothing to wait for", () => {
    const { engine, state } = table(2, 0);
    state.turn!.phase = TurnPhase.ActionPending;

    expect(engine.healTurn(state)).toBe(true);

    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("is put right: an action whose targets have all answered", () => {
    const { engine, state, owner, others } = table(2, 0);
    state.turn!.phase = TurnPhase.ActionPending;
    state.turn!.pendingAction = {
      type: "rent",
      sourcePlayerId: owner.id,
      targetPlayerIds: [others[0]!.id],
      respondedPlayerIds: [others[0]!.id],
      amount: 2,
    };

    engine.healTurn(state);

    expect(state.turn!.pendingAction).toBeNull();
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("is put right: a wildcard for a player who is gone", () => {
    const { engine, state } = table(2, 0);
    state.turn!.phase = TurnPhase.ActionPending;
    state.turn!.pendingWildcardAssignments = [
      { playerId: "gone", cardId: "x", availableColors: [PropertyColor.Red] },
    ];
    state.turn!.pendingWildcardAssignment = state.turn!.pendingWildcardAssignments[0]!;

    engine.healTurn(state);

    expect(state.turn!.pendingWildcardAssignments).toEqual([]);
    expect(state.turn!.pendingWildcardAssignment).toBeNull();
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });

  it("is put right: a Just Say No chain that nobody is left to answer", () => {
    const { engine, state, owner, others } = table(2, 0);
    state.turn!.phase = TurnPhase.ActionPending;
    state.turn!.pendingAction = {
      type: "rent",
      sourcePlayerId: owner.id,
      targetPlayerIds: [others[0]!.id],
      respondedPlayerIds: [],
      amount: 2,
      // Said no to their own action: the chain waits on the one who said it.
      justSayNoChain: {
        targetPlayerId: owner.id,
        initiatorTargetId: owner.id,
        depth: 1,
      },
    };

    engine.healTurn(state);

    expect(state.turn!.pendingAction!.justSayNoChain).toBeUndefined();
  });

  it("leaves a table that is really waiting alone", () => {
    const { engine, state, owner } = table(2, 0);
    const rent = withRent(owner);
    playRent(engine, state, owner, rent);
    const before = structuredClone(state.turn);

    expect(engine.healTurn(state)).toBe(false);

    expect(state.turn).toEqual(before);
  });

  it("ends a turn whose plays are used up and that nothing ended", () => {
    const { engine, state, owner } = table(2, 0);
    state.turn!.cardsPlayed = state.settings.movesPerTurn;
    const id = owner.id;

    expect(engine.healTurn(state)).toBe(true);

    expect(state.turn!.playerId).not.toBe(id);
  });
});

describe("a player who leaves mid chain", () => {
  it("does not leave the action waiting on their answer", () => {
    const { engine, state, owner, others } = table(3, 0);
    const rent = withRent(owner);
    const [a, b] = others as [Player, Player];
    a.hand = [act(CardType.JustSayNo)];
    b.bank = [money(2)];
    playRent(engine, state, owner, rent);
    engine.respondJustSayNo(state, a.id);

    engine.removePlayer(state, a.id);

    // The chain went with them; the one other target still owes the rent.
    const action = state.turn!.pendingAction!;
    expect(action.justSayNoChain).toBeUndefined();
    expect(action.targetPlayerIds).toEqual([b.id]);
    engine.respondPayWithCards(state, b.id, b.bank.map((c) => c.id));
    expect(state.turn!.pendingAction).toBeNull();
    expect(state.turn!.phase as TurnPhase).toBe(TurnPhase.Play);
  });
});

describe("the plays a turn allows", () => {
  const complete = (color: PropertyColor): Card[] =>
    Array.from({ length: SET_SIZE[color] }, () => prop(color));

  it("Pass Go is a play like any other", () => {
    const { engine, state, owner } = table(2, 0, { movesPerTurn: 3, maxHandSize: 999 });
    const go = act(CardType.PassGo);
    owner.hand = [go, money(1), money(1), money(1), money(1)];
    state.deck = Array.from({ length: 10 }, () => money(1));

    engine.playActionCard(state, owner.id, { action: "passGo", cardId: go.id });
    expect(state.turn!.cardsPlayed).toBe(1);
    engine.playCardToBank(state, owner.id, owner.hand[0]!.id);
    engine.playCardToBank(state, owner.id, owner.hand[0]!.id);

    // Three plays, the third of them the last: the turn is over.
    expect(state.turn!.playerId).not.toBe(owner.id);
    expect(owner.hand.length).toBeGreaterThan(0);
  });

  it("a hand over the limit keeps the turn open for discards, never for a fourth play", () => {
    const { engine, state, owner } = table(2, 0, { movesPerTurn: 3, maxHandSize: 7 });
    const go = act(CardType.PassGo);
    owner.hand = [
      go,
      ...Array.from({ length: 8 }, () => money(1)),
    ];
    state.deck = Array.from({ length: 10 }, () => money(1));

    engine.playActionCard(state, owner.id, { action: "passGo", cardId: go.id });
    engine.playCardToBank(state, owner.id, owner.hand[0]!.id);
    engine.playCardToBank(state, owner.id, owner.hand[0]!.id);
    // Hand: 8 + 2 drawn - 2 banked = 8, over the limit of 7: the turn stays.
    expect(state.turn!.playerId).toBe(owner.id);
    expect(state.turn!.cardsPlayed).toBe(3);

    for (const attempt of [
      () => engine.playCardToBank(state, owner.id, owner.hand[0]!.id),
      () =>
        engine.playCardToProperty(
          state,
          owner.id,
          (owner.hand.find((c) => c.type === CardType.Money) ?? owner.hand[0]!).id,
          PropertyColor.Red,
        ),
      () => engine.endTurn(state, owner.id),
    ]) {
      expect(attempt).toThrow();
    }
    expect(state.turn!.cardsPlayed).toBe(3);
  });

  it("Double the Rent cannot be played while the table waits on an answer", () => {
    const { engine, state, owner } = table(2, 0);
    const rent = withRent(owner);
    const dtr = act(CardType.DoubleTheRent);
    owner.hand.push(dtr);
    playRent(engine, state, owner, rent);
    expect(state.turn!.pendingAction).not.toBeNull();

    expect(() =>
      engine.playActionCard(state, owner.id, {
        action: "doubleTheRent",
        cardId: dtr.id,
      }),
    ).toThrow("Must resolve pending action first");

    expect(owner.hand).toContain(dtr);
    expect(state.turn!.rentMultiplier).toBe(1);
  });

  it("a wildcard flip that costs a move is refused once the moves are spent", () => {
    const { engine, state, owner } = table(2, 0, {
      movesPerTurn: 3,
      maxHandSize: 7,
      wildcardFlipCountsAsMove: true,
    });
    const w = wild([PropertyColor.Red, PropertyColor.Yellow], 0);
    owner.properties.push({
      color: PropertyColor.Red,
      cards: [w],
      house: null,
      hotel: null,
    });
    owner.hand = Array.from({ length: 9 }, () => money(1));
    for (let i = 0; i < 3; i++) {
      engine.playCardToBank(state, owner.id, owner.hand[0]!.id);
    }
    // Hand of 6 is within the limit: the turn ended. Put it back over, open.
    state.currentPlayerIndex = state.players.indexOf(owner);
    state.turn = {
      ...state.turn!,
      playerId: owner.id,
      cardsPlayed: 3,
      phase: TurnPhase.Play,
    };
    owner.hand = Array.from({ length: 9 }, () => money(1));
    const before = structuredClone(state);

    expect(() =>
      engine.rearrangeProperty(state, owner.id, w.id, PropertyColor.Yellow),
    ).toThrow("Already played maximum cards this turn");

    expect(state).toEqual(before);
    expect(state.phase).toBe(GamePhase.Playing);
  });

  it("flipping a wildcard to the colour it already is does not cost a move", () => {
    const { engine, state, owner } = table(2, 0, { wildcardFlipCountsAsMove: true });
    const w = wild([PropertyColor.Red, PropertyColor.Yellow], 0);
    owner.properties.push({
      color: PropertyColor.Red,
      cards: [w, ...complete(PropertyColor.Red).slice(0, 1)],
      house: null,
      hotel: null,
    });

    expect(() =>
      engine.rearrangeProperty(state, owner.id, w.id, PropertyColor.Red),
    ).toThrow("Already that colour");

    expect(state.turn!.cardsPlayed).toBe(0);
  });
});

describe("the hand limit", () => {
  function overLimitBy(excess: number, settings = {}) {
    const t = table(2, 0, { maxHandSize: 7, ...settings });
    t.owner.hand = Array.from({ length: 7 + excess }, () => money(1));
    return t;
  }

  it("discards down to the limit", () => {
    const { engine, state, owner } = overLimitBy(2);

    engine.discardCards(state, owner.id, owner.hand.slice(0, 2).map((c) => c.id));

    expect(owner.hand).toHaveLength(7);
    expect(state.discardPile).toHaveLength(2);
  });

  it("refuses to throw away more than the excess, and loses nothing", () => {
    const { engine, state, owner } = overLimitBy(1);
    const before = structuredClone(state);

    expect(() =>
      engine.discardCards(state, owner.id, owner.hand.slice(0, 2).map((c) => c.id)),
    ).toThrow("only have to discard down to 7 cards");

    expect(state).toEqual(before);
  });

  it("treats a second discard on a hand already at the limit as late, not wrong", () => {
    const { engine, state, owner } = overLimitBy(1);
    const [first, second] = owner.hand as [Card, Card];
    engine.discardCards(state, owner.id, [first.id]);

    // The second tap was on its way before the screen heard the first had worked.
    expect(() => engine.discardCards(state, owner.id, [second.id])).toThrow(
      "already within the limit",
    );
    expect(() => engine.discardCards(state, owner.id, [first.id])).toThrow(
      "already played",
    );

    expect(owner.hand).toHaveLength(7);
    expect(owner.hand).toContain(second);
  });

  it("there is nothing to discard in a room with no hand limit", () => {
    const { engine, state, owner } = overLimitBy(3, { maxHandSize: 999 });

    expect(() => engine.discardCards(state, owner.id, [owner.hand[0]!.id])).toThrow(
      "already within the limit",
    );

    expect(owner.hand).toHaveLength(10);
  });

  it("is not done while the table waits on an answer", () => {
    const { engine, state, owner } = overLimitBy(2);
    const rent = withRent(owner);
    playRent(engine, state, owner, rent);
    expect(state.turn!.pendingAction).not.toBeNull();

    expect(() => engine.discardCards(state, owner.id, [owner.hand[0]!.id])).toThrow(
      "Must resolve pending action first",
    );
  });
});
