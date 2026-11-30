import { describe, it, expect, beforeEach } from "bun:test";
import { GameEngine, StaleRequestError } from "./game-engine.ts";
import { createDeck } from "./deck.ts";
import {
  type Card,
  type GameState,
  type Player,
  type PropertySet,
  type BuildingDestination,
  CardType,
  GamePhase,
  TurnPhase,
  PropertyColor,
  SET_SIZE,
  RENT_VALUES,
  bankTotal,
  isSetComplete,
} from "../models/types.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createTestGame(playerCount = 2) {
  const engine = new GameEngine();
  const state = engine.createGame("TEST");
  const players: Player[] = [];
  for (let i = 0; i < playerCount; i++) {
    players.push(engine.addPlayer(state, `Player ${i + 1}`));
  }
  return { state, engine, players };
}

function startTestGame(playerCount = 2) {
  const result = createTestGame(playerCount);
  result.engine.startGame(result.state);
  return result;
}

function givePlayerCard(player: Player, card: Partial<Card>): Card {
  const fullCard: Card = {
    id: `test_${Math.random().toString(36).slice(2)}`,
    type: CardType.Money,
    value: 0,
    ...card,
  };
  player.hand.push(fullCard);
  return fullCard;
}

function makeProperty(
  color: PropertyColor,
  value?: number,
  name?: string,
): Partial<Card> {
  return {
    type: CardType.Property,
    value: value ?? 1,
    colors: [color],
    name: name ?? `Test ${color}`,
  };
}

function makeWildcard(colors: PropertyColor[], value = 0): Partial<Card> {
  return {
    type: CardType.PropertyWildcard,
    value,
    colors,
  };
}

function makeMoney(value: number): Partial<Card> {
  return { type: CardType.Money, value };
}

function makeAction(type: CardType, value = 0): Partial<Card> {
  return { type, value };
}

function makeRentDual(
  color1: PropertyColor,
  color2: PropertyColor,
): Partial<Card> {
  return { type: CardType.RentDual, value: 1, colors: [color1, color2] };
}

function makeRentWild(): Partial<Card> {
  return {
    type: CardType.RentWild,
    value: 3,
    colors: Object.values(PropertyColor),
  };
}

/** Fill a property set on a player so it's complete. */
function giveCompleteSet(
  player: Player,
  color: PropertyColor,
  value = 1,
): Card[] {
  const size = SET_SIZE[color];
  const cards: Card[] = [];
  for (let i = 0; i < size; i++) {
    const card: Card = {
      id: `set_${color}_${i}_${Math.random().toString(36).slice(2)}`,
      type: CardType.Property,
      value,
      colors: [color],
      name: `${color} prop ${i}`,
    };
    cards.push(card);
  }
  player.properties.push({ color, cards, house: null, hotel: null });
  return cards;
}

/** Return current player from state */
function currentPlayer(state: GameState): Player {
  return state.players.find((p) => p.id === state.turn!.playerId)!;
}

// ===========================================================================
// Tests
// ===========================================================================

describe("GameEngine", () => {
  // -------------------------------------------------------------------------
  // 1. Game Setup
  // -------------------------------------------------------------------------
  describe("Game Setup", () => {
    it("creates a game with correct initial state", () => {
      const engine = new GameEngine();
      const state = engine.createGame("ROOM1");
      expect(state.id).toBe("ROOM1");
      expect(state.players).toHaveLength(0);
      expect(state.deck).toHaveLength(0);
      expect(state.discardPile).toHaveLength(0);
      expect(state.currentPlayerIndex).toBe(0);
      expect(state.phase).toBe(GamePhase.Waiting);
      expect(state.turn).toBeNull();
      expect(state.winner).toBeNull();
    });

    it("adds players up to the limit of 6", () => {
      const { state, engine } = createTestGame(0);
      for (let i = 0; i < 6; i++) {
        engine.addPlayer(state, `P${i}`);
      }
      expect(state.players).toHaveLength(6);
    });

    it("throws when adding a 7th player", () => {
      const { state, engine } = createTestGame(6);
      expect(() => engine.addPlayer(state, "Extra")).toThrow("Game is full");
    });

    it("throws when adding players to a started game", () => {
      const { state, engine } = startTestGame(2);
      expect(() => engine.addPlayer(state, "Late")).toThrow(
        "Game already started",
      );
    });

    it("removes a player from the waiting room", () => {
      const { state, engine, players } = createTestGame(3);
      engine.removePlayer(state, players[1]!.id);
      expect(state.players).toHaveLength(2);
      expect(
        state.players.find((p) => p.id === players[1]!.id),
      ).toBeUndefined();
    });

    it("removes a player outright when removed during an active game", () => {
      const { state, engine, players } = startTestGame(3);
      engine.removePlayer(state, players[1]!.id);
      expect(state.players).toHaveLength(2);
      expect(
        state.players.find((p) => p.id === players[1]!.id),
      ).toBeUndefined();
      expect(state.phase).toBe(GamePhase.Playing);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Game Start
  // -------------------------------------------------------------------------
  describe("Game Start", () => {
    it("throws when starting with fewer than 2 players", () => {
      const { state, engine } = createTestGame(1);
      expect(() => engine.startGame(state)).toThrow("at least 2 players");
    });

    it("deals 5 cards to each player (first player gets +2 draw)", () => {
      const { state } = startTestGame(3);
      // First player: 5 dealt + 2 drawn at turn start = 7
      expect(state.players[0]!.hand).toHaveLength(7);
      // Other players: 5 dealt, no turn yet
      expect(state.players[1]!.hand).toHaveLength(5);
      expect(state.players[2]!.hand).toHaveLength(5);
    });

    it("creates a deck with 106 playable cards", () => {
      const deck = createDeck();
      expect(deck).toHaveLength(106);
    });

    it("deck has correct composition", () => {
      const deck = createDeck();
      const money = deck.filter((c) => c.type === CardType.Money);
      const property = deck.filter((c) => c.type === CardType.Property);
      const wildcards = deck.filter(
        (c) => c.type === CardType.PropertyWildcard,
      );
      const rent = deck.filter(
        (c) => c.type === CardType.RentDual || c.type === CardType.RentWild,
      );
      const actions = deck.filter(
        (c) =>
          ![
            CardType.Money,
            CardType.Property,
            CardType.PropertyWildcard,
            CardType.RentDual,
            CardType.RentWild,
          ].includes(c.type),
      );
      expect(money).toHaveLength(20);
      expect(property).toHaveLength(28);
      expect(wildcards).toHaveLength(11);
      expect(actions).toHaveLength(34);
      expect(rent).toHaveLength(13);
    });

    it("first player's turn begins in Play phase", () => {
      const { state } = startTestGame(2);
      expect(state.turn).not.toBeNull();
      expect(state.turn!.phase).toBe(TurnPhase.Play);
      expect(state.turn!.playerId).toBe(state.players[0]!.id);
    });

    it("sets game phase to Playing", () => {
      const { state } = startTestGame(2);
      expect(state.phase).toBe(GamePhase.Playing);
    });
  });

  // -------------------------------------------------------------------------
  // 3. Card Plays
  // -------------------------------------------------------------------------
  describe("Card Plays", () => {
    let state: GameState;
    let engine: GameEngine;
    let players: Player[];

    beforeEach(() => {
      ({ state, engine, players } = startTestGame(2));
    });

    it("plays a money card to bank", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(player, makeMoney(3));
      engine.playCardToBank(state, player.id, card.id);
      expect(player.bank).toContainEqual(card);
      expect(player.hand).not.toContainEqual(card);
    });

    it("plays an action card to bank (as money)", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(player, makeAction(CardType.PassGo, 1));
      engine.playCardToBank(state, player.id, card.id);
      expect(player.bank).toContainEqual(card);
    });

    it("plays a wildcard to bank", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Brown, PropertyColor.LightBlue], 1),
      );
      engine.playCardToBank(state, player.id, card.id);
      expect(player.bank).toContainEqual(card);
    });

    it("blocks playing a property card to bank", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(player, makeProperty(PropertyColor.Brown));
      expect(() => engine.playCardToBank(state, player.id, card.id)).toThrow(
        "Property cards cannot be placed in the bank",
      );
    });

    it("plays a property card to the correct set", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(player, makeProperty(PropertyColor.Red, 3));
      engine.playCardToProperty(state, player.id, card.id, PropertyColor.Red);
      const set = player.properties.find((s) => s.color === PropertyColor.Red);
      expect(set).toBeDefined();
      expect(set!.cards.some((c) => c.id === card.id)).toBe(true);
    });

    it("plays a wildcard as a specific valid color", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Pink, PropertyColor.Orange]),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Orange,
      );
      const set = player.properties.find(
        (s) => s.color === PropertyColor.Orange,
      );
      expect(set).toBeDefined();
      expect(set!.cards.some((c) => c.id === card.id)).toBe(true);
    });

    it("throws when playing a wildcard as an invalid color", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Pink, PropertyColor.Orange]),
      );
      expect(() =>
        engine.playCardToProperty(
          state,
          player.id,
          card.id,
          PropertyColor.Green,
        ),
      ).toThrow("Card cannot be played as green");
    });

    it("rejects non-property card types played to property area", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(player, makeMoney(5));
      expect(() =>
        engine.playCardToProperty(
          state,
          player.id,
          card.id,
          PropertyColor.Brown,
        ),
      ).toThrow("Only property cards can be played to the property area");
    });

    it("increments cards played counter", () => {
      const player = currentPlayer(state);
      expect(state.turn!.cardsPlayed).toBe(0);
      const c1 = givePlayerCard(player, makeMoney(1));
      engine.playCardToBank(state, player.id, c1.id);
      expect(state.turn!.cardsPlayed).toBe(1);
    });

    it("enforces max 3 plays per turn", () => {
      const player = currentPlayer(state);
      // Play 3 money cards, need hand ≤ maxHandSize for no auto-end
      for (let i = 0; i < 3; i++) {
        const c = givePlayerCard(player, makeMoney(1));
        engine.playCardToBank(state, player.id, c.id);
      }
      // If auto-end didn't fire (hand > 7), we should get an error on 4th play
      // Make sure hand size > 7 so auto-end doesn't trigger
      while (player.hand.length <= state.settings.maxHandSize) {
        givePlayerCard(player, makeMoney(1));
      }

      // Replay: fresh start
      ({ state, engine, players } = startTestGame(2));
      const p = currentPlayer(state);
      // Inflate hand so auto-end doesn't trigger
      for (let i = 0; i < 10; i++) givePlayerCard(p, makeMoney(1));

      const c1 = givePlayerCard(p, makeMoney(1));
      const c2 = givePlayerCard(p, makeMoney(2));
      const c3 = givePlayerCard(p, makeMoney(3));
      const c4 = givePlayerCard(p, makeMoney(4));
      engine.playCardToBank(state, p.id, c1.id);
      engine.playCardToBank(state, p.id, c2.id);
      engine.playCardToBank(state, p.id, c3.id);
      expect(() => engine.playCardToBank(state, p.id, c4.id)).toThrow(
        "Already played maximum cards this turn",
      );
    });

    it("cannot play during ActionPending phase", () => {
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      expect(state.turn!.phase).toBe(TurnPhase.ActionPending);

      const money = givePlayerCard(player, makeMoney(1));
      expect(() => engine.playCardToBank(state, player.id, money.id)).toThrow(
        "Must resolve pending action first",
      );
    });
  });

  // -------------------------------------------------------------------------
  // 4. Turn Management
  // -------------------------------------------------------------------------
  describe("Turn Management", () => {
    let state: GameState;
    let engine: GameEngine;
    let players: Player[];

    beforeEach(() => {
      ({ state, engine, players } = startTestGame(2));
    });

    it("end turn advances to next player", () => {
      const p1 = currentPlayer(state);
      engine.endTurn(state, p1.id);
      expect(state.turn!.playerId).toBe(players[1]!.id);
    });

    it("end turn blocked during ActionPending", () => {
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      expect(() => engine.endTurn(state, player.id)).toThrow(
        "Cannot end turn while an action is pending",
      );
    });

    it("end turn blocked if hand exceeds maxHandSize", () => {
      const player = currentPlayer(state);
      while (player.hand.length <= state.settings.maxHandSize) {
        givePlayerCard(player, makeMoney(1));
      }
      expect(() => engine.endTurn(state, player.id)).toThrow(
        "Must discard down to",
      );
    });

    it("discard cards removes from hand and adds to discard pile", () => {
      const player = currentPlayer(state);
      const card = givePlayerCard(player, makeMoney(1));
      const prevHand = player.hand.length;
      engine.discardCards(state, player.id, [card.id]);
      expect(player.hand).toHaveLength(prevHand - 1);
      expect(state.discardPile.some((c) => c.id === card.id)).toBe(true);
    });

    it("disconnected players are skipped", () => {
      const { state, engine, players } = startTestGame(3);
      // Disconnect player index 1
      players[1]!.connected = false;
      engine.endTurn(state, players[0]!.id);
      // Should skip player 1 and go to player 2
      expect(state.turn!.playerId).toBe(players[2]!.id);
    });

    it("auto-end turn triggers after 3 plays with valid hand size", () => {
      const player = currentPlayer(state);
      // Ensure hand size is small enough (≤ maxHandSize after plays)
      player.hand = [];
      const c1 = givePlayerCard(player, makeMoney(1));
      const c2 = givePlayerCard(player, makeMoney(2));
      const c3 = givePlayerCard(player, makeMoney(3));

      engine.playCardToBank(state, player.id, c1.id);
      engine.playCardToBank(state, player.id, c2.id);
      // After 3rd play, hand=0 ≤ 7, so auto-end should trigger
      engine.playCardToBank(state, player.id, c3.id);
      expect(state.turn!.playerId).toBe(players[1]!.id);
    });

    it("auto-end turn does NOT trigger during ActionPending", () => {
      const player = currentPlayer(state);
      player.hand = [];
      const target = state.players.find((p) => p.id !== player.id)!;

      const c1 = givePlayerCard(player, makeMoney(1));
      const c2 = givePlayerCard(player, makeMoney(2));
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));

      engine.playCardToBank(state, player.id, c1.id);
      engine.playCardToBank(state, player.id, c2.id);
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });

      // 3 plays made but ActionPending, so turn should NOT auto-end
      expect(state.turn!.playerId).toBe(player.id);
      expect(state.turn!.phase).toBe(TurnPhase.ActionPending);
    });

    it("auto-end turn does NOT trigger if hand exceeds maxHandSize", () => {
      const player = currentPlayer(state);
      // Give player a huge hand
      for (let i = 0; i < 15; i++) givePlayerCard(player, makeMoney(1));
      const c1 = givePlayerCard(player, makeMoney(1));
      const c2 = givePlayerCard(player, makeMoney(2));
      const c3 = givePlayerCard(player, makeMoney(3));

      engine.playCardToBank(state, player.id, c1.id);
      engine.playCardToBank(state, player.id, c2.id);
      engine.playCardToBank(state, player.id, c3.id);

      // Still current player's turn because hand > 7
      expect(state.turn!.playerId).toBe(player.id);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Property Card Values
  // -------------------------------------------------------------------------
  describe("Property Card Values", () => {
    const deck = createDeck();
    const properties = deck.filter((c) => c.type === CardType.Property);

    const expectedValues: [PropertyColor, number][] = [
      [PropertyColor.Brown, 1],
      [PropertyColor.LightBlue, 1],
      [PropertyColor.Pink, 2],
      [PropertyColor.Orange, 2],
      [PropertyColor.Red, 3],
      [PropertyColor.Yellow, 3],
      [PropertyColor.Green, 4],
      [PropertyColor.DarkBlue, 4],
      [PropertyColor.Railroad, 2],
      [PropertyColor.Utility, 2],
    ];

    for (const [color, value] of expectedValues) {
      it(`${color} properties have value ${value}`, () => {
        const colorProps = properties.filter((c) => c.colors?.includes(color));
        expect(colorProps.length).toBeGreaterThan(0);
        for (const card of colorProps) {
          expect(card.value).toBe(value);
        }
      });
    }
  });

  // -------------------------------------------------------------------------
  // 6. Property Names
  // -------------------------------------------------------------------------
  describe("Property Names", () => {
    const deck = createDeck();
    const properties = deck.filter((c) => c.type === CardType.Property);

    it("each property card has a name", () => {
      for (const card of properties) {
        expect(card.name).toBeDefined();
        expect(card.name!.length).toBeGreaterThan(0);
      }
    });

    it("Brown properties are Baltic Avenue and Mediterranean Avenue", () => {
      const browns = properties
        .filter((c) => c.colors?.includes(PropertyColor.Brown))
        .map((c) => c.name)
        .sort();
      expect(browns).toEqual(["Baltic Avenue", "Mediterranean Avenue"]);
    });

    it("Dark Blue properties are Boardwalk and Park Place", () => {
      const blues = properties
        .filter((c) => c.colors?.includes(PropertyColor.DarkBlue))
        .map((c) => c.name)
        .sort();
      expect(blues).toEqual(["Boardwalk", "Park Place"]);
    });

    it("Red properties are Indiana, Illinois, and Kentucky Avenue", () => {
      const reds = properties
        .filter((c) => c.colors?.includes(PropertyColor.Red))
        .map((c) => c.name)
        .sort();
      expect(reds).toEqual([
        "Illinois Avenue",
        "Indiana Avenue",
        "Kentucky Avenue",
      ]);
    });

    it("Railroad properties are the 4 railroads", () => {
      const railroads = properties
        .filter((c) => c.colors?.includes(PropertyColor.Railroad))
        .map((c) => c.name)
        .sort();
      expect(railroads).toEqual([
        "B&O Railroad",
        "Pennsylvania Railroad",
        "Reading Railroad",
        "Short Line",
      ]);
    });

    it("Utility properties are Electric Company and Water Works", () => {
      const utils = properties
        .filter((c) => c.colors?.includes(PropertyColor.Utility))
        .map((c) => c.name)
        .sort();
      expect(utils).toEqual(["Electric Company", "Water Works"]);
    });
  });

  // -------------------------------------------------------------------------
  // 7. Action Cards
  // -------------------------------------------------------------------------
  describe("Action Cards", () => {
    describe("Pass Go", () => {
      it("draws 2 additional cards", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const card = givePlayerCard(player, makeAction(CardType.PassGo, 1));
        const handBefore = player.hand.length;
        engine.playActionCard(state, player.id, {
          action: "passGo",
          cardId: card.id,
        });
        // -1 played + 2 drawn = net +1
        expect(player.hand).toHaveLength(handBefore + 1);
      });

      it("card goes to discard pile", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const card = givePlayerCard(player, makeAction(CardType.PassGo, 1));
        engine.playActionCard(state, player.id, {
          action: "passGo",
          cardId: card.id,
        });
        expect(state.discardPile.some((c) => c.id === card.id)).toBe(true);
      });

      it("counts as a play", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const card = givePlayerCard(player, makeAction(CardType.PassGo, 1));
        engine.playActionCard(state, player.id, {
          action: "passGo",
          cardId: card.id,
        });
        expect(state.turn!.cardsPlayed).toBe(1);
      });
    });

    describe("Sly Deal", () => {
      it("creates pending action targeting one player", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;
        const propCard = givePlayerCard(
          target,
          makeProperty(PropertyColor.Green, 4),
        );
        // Manually add to target's properties
        target.properties.push({
          color: PropertyColor.Green,
          cards: [target.hand.pop()!],
          house: null,
          hotel: null,
        });

        const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
        engine.playActionCard(state, player.id, {
          action: "slyDeal",
          cardId: sly.id,
          targetPlayerId: target.id,
          targetCardId: propCard.id,
        });

        expect(state.turn!.pendingAction).not.toBeNull();
        expect(state.turn!.pendingAction!.type).toBe("slyDeal");
        expect(state.turn!.pendingAction!.targetPlayerIds).toEqual([target.id]);
      });

      it("cannot steal from a complete set (refused when played, card kept)", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;
        const setCards = giveCompleteSet(target, PropertyColor.Brown, 1);

        const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "slyDeal",
            cardId: sly.id,
            targetPlayerId: target.id,
            targetCardId: setCards[0]!.id,
          }),
        ).toThrow("Cannot steal from a complete set");

        // Refused before anything moved: the card is still in hand, nothing is
        // waiting on the target, and the play was not used up.
        expect(player.hand.map((c) => c.id)).toContain(sly.id);
        expect(state.turn!.pendingAction).toBeNull();
        expect(state.turn!.cardsPlayed).toBe(0);
      });

      it("a deal whose card has gone falls through instead of leaving the answer failing", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;
        const prop = givePlayerCard(target, makeProperty(PropertyColor.Green, 4));
        target.hand.pop();
        target.properties.push({
          color: PropertyColor.Green,
          cards: [prop],
          house: null,
          hotel: null,
        });
        const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
        engine.playActionCard(state, player.id, {
          action: "slyDeal",
          cardId: sly.id,
          targetPlayerId: target.id,
          targetCardId: prop.id,
        });
        // A snapshot from before the deal was checked when played: its card is gone.
        target.properties = [];

        engine.respondAcceptAction(state, target.id);

        expect(state.turn!.pendingAction).toBeNull();
        expect(state.turn!.phase).toBe(TurnPhase.Play);
      });

      it("resolution moves property to source player", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        const prop: Card = {
          id: "steal_me",
          type: CardType.Property,
          value: 2,
          colors: [PropertyColor.Orange],
          name: "St. James Place",
        };
        target.properties.push({
          color: PropertyColor.Orange,
          cards: [prop],
          house: null,
          hotel: null,
        });

        const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
        engine.playActionCard(state, player.id, {
          action: "slyDeal",
          cardId: sly.id,
          targetPlayerId: target.id,
          targetCardId: "steal_me",
        });

        engine.respondAcceptAction(state, target.id);
        expect(
          player.properties.some((s) =>
            s.cards.some((c) => c.id === "steal_me"),
          ),
        ).toBe(true);
        expect(
          target.properties.some((s) =>
            s.cards.some((c) => c.id === "steal_me"),
          ),
        ).toBe(false);
      });
    });

    describe("Force Deal", () => {
      it("creates pending action for swap", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        const myProp: Card = {
          id: "my_prop",
          type: CardType.Property,
          value: 1,
          colors: [PropertyColor.Brown],
        };
        player.properties.push({
          color: PropertyColor.Brown,
          cards: [myProp],
          house: null,
          hotel: null,
        });

        const theirProp: Card = {
          id: "their_prop",
          type: CardType.Property,
          value: 2,
          colors: [PropertyColor.Orange],
        };
        target.properties.push({
          color: PropertyColor.Orange,
          cards: [theirProp],
          house: null,
          hotel: null,
        });

        const fd = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
        engine.playActionCard(state, player.id, {
          action: "forceDeal",
          cardId: fd.id,
          myCardId: "my_prop",
          targetPlayerId: target.id,
          targetCardId: "their_prop",
        });

        expect(state.turn!.pendingAction!.type).toBe("forceDeal");
        expect(state.turn!.phase).toBe(TurnPhase.ActionPending);
      });

      it("cannot trade from a complete set", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        const myCards = giveCompleteSet(player, PropertyColor.Brown);

        const theirProp: Card = {
          id: "their_prop",
          type: CardType.Property,
          value: 2,
          colors: [PropertyColor.Orange],
        };
        target.properties.push({
          color: PropertyColor.Orange,
          cards: [theirProp],
          house: null,
          hotel: null,
        });

        const fd = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "forceDeal",
            cardId: fd.id,
            myCardId: myCards[0]!.id,
            targetPlayerId: target.id,
            targetCardId: "their_prop",
          }),
        ).toThrow("Cannot trade from a complete set");
      });

      it("cannot take from a complete set", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        const myProp: Card = {
          id: "my_prop",
          type: CardType.Property,
          value: 1,
          colors: [PropertyColor.LightBlue],
        };
        player.properties.push({
          color: PropertyColor.LightBlue,
          cards: [myProp],
          house: null,
          hotel: null,
        });

        const theirCards = giveCompleteSet(target, PropertyColor.DarkBlue);

        const fd = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "forceDeal",
            cardId: fd.id,
            myCardId: "my_prop",
            targetPlayerId: target.id,
            targetCardId: theirCards[0]!.id,
          }),
        ).toThrow("Cannot take from a complete set");
      });

      it("resolution swaps properties between players", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        const myProp: Card = {
          id: "swap_mine",
          type: CardType.Property,
          value: 1,
          colors: [PropertyColor.Brown],
        };
        player.properties.push({
          color: PropertyColor.Brown,
          cards: [myProp],
          house: null,
          hotel: null,
        });

        const theirProp: Card = {
          id: "swap_theirs",
          type: CardType.Property,
          value: 4,
          colors: [PropertyColor.Green],
        };
        target.properties.push({
          color: PropertyColor.Green,
          cards: [theirProp],
          house: null,
          hotel: null,
        });

        const fd = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
        engine.playActionCard(state, player.id, {
          action: "forceDeal",
          cardId: fd.id,
          myCardId: "swap_mine",
          targetPlayerId: target.id,
          targetCardId: "swap_theirs",
        });

        engine.respondAcceptAction(state, target.id);

        expect(
          player.properties.some((s) =>
            s.cards.some((c) => c.id === "swap_theirs"),
          ),
        ).toBe(true);
        expect(
          target.properties.some((s) =>
            s.cards.some((c) => c.id === "swap_mine"),
          ),
        ).toBe(true);
      });
    });

    describe("Deal Breaker", () => {
      it("requires target to have a complete set", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        // Give target an incomplete set
        target.properties.push({
          color: PropertyColor.Brown,
          cards: [
            {
              id: "only_one",
              type: CardType.Property,
              value: 1,
              colors: [PropertyColor.Brown],
            },
          ],
          house: null,
          hotel: null,
        });

        const db = givePlayerCard(player, makeAction(CardType.DealBreaker, 5));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "dealBreaker",
            cardId: db.id,
            targetPlayerId: target.id,
            targetSetColor: PropertyColor.Brown,
          }),
        ).toThrow("Target does not have a complete set");
      });

      it("fails if target has no complete set of that color", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        const db = givePlayerCard(player, makeAction(CardType.DealBreaker, 5));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "dealBreaker",
            cardId: db.id,
            targetPlayerId: target.id,
            targetSetColor: PropertyColor.Green,
          }),
        ).toThrow("Target does not have a complete set");
      });

      it("resolution moves entire set including house/hotel", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        giveCompleteSet(target, PropertyColor.Brown);
        const set = target.properties.find(
          (s) => s.color === PropertyColor.Brown,
        )!;
        set.house = { id: "house_1", type: CardType.House, value: 3 };
        set.hotel = { id: "hotel_1", type: CardType.Hotel, value: 4 };

        const db = givePlayerCard(player, makeAction(CardType.DealBreaker, 5));
        engine.playActionCard(state, player.id, {
          action: "dealBreaker",
          cardId: db.id,
          targetPlayerId: target.id,
          targetSetColor: PropertyColor.Brown,
        });

        engine.respondAcceptAction(state, target.id);

        const stolen = player.properties.find(
          (s) => s.color === PropertyColor.Brown,
        );
        expect(stolen).toBeDefined();
        expect(stolen!.house?.id).toBe("house_1");
        expect(stolen!.hotel?.id).toBe("hotel_1");
        expect(
          target.properties.find((s) => s.color === PropertyColor.Brown),
        ).toBeUndefined();
      });
    });

    describe("Debt Collector", () => {
      it("creates pending action for 5M targeting single player", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        const dc = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: target.id,
        });

        expect(state.turn!.pendingAction!.type).toBe("debtCollector");
        expect(state.turn!.pendingAction!.amount).toBe(5);
        expect(state.turn!.pendingAction!.targetPlayerIds).toEqual([target.id]);
      });
    });

    describe("Birthday", () => {
      it("creates pending action for 2M targeting all opponents", () => {
        const { state, engine } = startTestGame(3);
        const player = currentPlayer(state);

        const bd = givePlayerCard(player, makeAction(CardType.Birthday, 2));
        engine.playActionCard(state, player.id, {
          action: "birthday",
          cardId: bd.id,
        });

        const action = state.turn!.pendingAction!;
        expect(action.type).toBe("birthday");
        expect(action.amount).toBe(2);
        expect(action.targetPlayerIds).toHaveLength(2);
        expect(action.targetPlayerIds).not.toContain(player.id);
      });
    });

    describe("House", () => {
      it("can only be placed on a complete set", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);

        // Incomplete set
        player.properties.push({
          color: PropertyColor.Red,
          cards: [
            {
              id: "r1",
              type: CardType.Property,
              value: 3,
              colors: [PropertyColor.Red],
            },
          ],
          house: null,
          hotel: null,
        });

        const house = givePlayerCard(player, makeAction(CardType.House, 3));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "house",
            cardId: house.id,
            setColor: PropertyColor.Red,
          }),
        ).toThrow("Set is not complete");
      });

      it("cannot be placed on Railroad", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Railroad);
        const house = givePlayerCard(player, makeAction(CardType.House, 3));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "house",
            cardId: house.id,
            setColor: PropertyColor.Railroad,
          }),
        ).toThrow("Cannot place houses on Railroad or Utility");
      });

      it("cannot be placed on Utility", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Utility);
        const house = givePlayerCard(player, makeAction(CardType.House, 3));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "house",
            cardId: house.id,
            setColor: PropertyColor.Utility,
          }),
        ).toThrow("Cannot place houses on Railroad or Utility");
      });

      it("errors if set already has a house", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Red);
        const set = player.properties.find(
          (s) => s.color === PropertyColor.Red,
        )!;
        set.house = { id: "existing_house", type: CardType.House, value: 3 };

        const house = givePlayerCard(player, makeAction(CardType.House, 3));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "house",
            cardId: house.id,
            setColor: PropertyColor.Red,
          }),
        ).toThrow("Set already has a house");
      });

      it("places a house on a complete set successfully", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Green);
        const house = givePlayerCard(player, makeAction(CardType.House, 3));
        engine.playActionCard(state, player.id, {
          action: "house",
          cardId: house.id,
          setColor: PropertyColor.Green,
        });
        const set = player.properties.find(
          (s) => s.color === PropertyColor.Green,
        )!;
        expect(set.house).not.toBeNull();
        expect(set.house!.id).toBe(house.id);
      });
    });

    describe("Hotel", () => {
      it("requires a house first", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Yellow);

        const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "hotel",
            cardId: hotel.id,
            setColor: PropertyColor.Yellow,
          }),
        ).toThrow("Must have a house before placing a hotel");
      });

      it("cannot be placed on Railroad", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Railroad);
        const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "hotel",
            cardId: hotel.id,
            setColor: PropertyColor.Railroad,
          }),
        ).toThrow("Cannot place hotels on Railroad or Utility");
      });

      it("cannot be placed on Utility", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Utility);
        const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "hotel",
            cardId: hotel.id,
            setColor: PropertyColor.Utility,
          }),
        ).toThrow("Cannot place hotels on Railroad or Utility");
      });

      it("errors if set already has a hotel", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Pink);
        const set = player.properties.find(
          (s) => s.color === PropertyColor.Pink,
        )!;
        set.house = { id: "h1", type: CardType.House, value: 3 };
        set.hotel = { id: "existing_hotel", type: CardType.Hotel, value: 4 };

        const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
        expect(() =>
          engine.playActionCard(state, player.id, {
            action: "hotel",
            cardId: hotel.id,
            setColor: PropertyColor.Pink,
          }),
        ).toThrow("Set already has a hotel");
      });

      it("places a hotel on a set with a house successfully", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveCompleteSet(player, PropertyColor.Orange);
        const set = player.properties.find(
          (s) => s.color === PropertyColor.Orange,
        )!;
        set.house = { id: "house_for_hotel", type: CardType.House, value: 3 };

        const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
        engine.playActionCard(state, player.id, {
          action: "hotel",
          cardId: hotel.id,
          setColor: PropertyColor.Orange,
        });
        expect(set.hotel).not.toBeNull();
        expect(set.hotel!.id).toBe(hotel.id);
      });
    });

    describe("Double The Rent", () => {
      it("doubles the rent amount when played before rent", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;

        // Give player a brown property for rent
        giveCompleteSet(player, PropertyColor.Brown);

        const dtr = givePlayerCard(
          player,
          makeAction(CardType.DoubleTheRent, 1),
        );
        engine.playActionCard(state, player.id, {
          action: "doubleTheRent",
          cardId: dtr.id,
        });

        const rent = givePlayerCard(
          player,
          makeRentDual(PropertyColor.Brown, PropertyColor.LightBlue),
        );
        engine.playActionCard(state, player.id, {
          action: "rentDual",
          cardId: rent.id,
          color: PropertyColor.Brown,
        });

        // Base rent for Brown complete set is 2. Doubled is 4.
        expect(state.turn!.pendingAction!.amount).toBe(4);
      });
    });
  });

  // -------------------------------------------------------------------------
  // 8. Rent Cards
  // -------------------------------------------------------------------------
  describe("Rent Cards", () => {
    it("dual rent charges all opponents for matching color", () => {
      const { state, engine } = startTestGame(3);
      const player = currentPlayer(state);

      // Give player properties of that color
      player.properties.push({
        color: PropertyColor.Red,
        cards: [
          {
            id: "r1",
            type: CardType.Property,
            value: 3,
            colors: [PropertyColor.Red],
          },
        ],
        house: null,
        hotel: null,
      });

      const rent = givePlayerCard(
        player,
        makeRentDual(PropertyColor.Red, PropertyColor.Yellow),
      );
      engine.playActionCard(state, player.id, {
        action: "rentDual",
        cardId: rent.id,
        color: PropertyColor.Red,
      });

      const action = state.turn!.pendingAction!;
      expect(action.type).toBe("rent");
      // All opponents should be targets
      expect(action.targetPlayerIds).toHaveLength(2);
      expect(action.targetPlayerIds).not.toContain(player.id);
    });

    it("wild rent targets a single player for any color", () => {
      const { state, engine } = startTestGame(3);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      player.properties.push({
        color: PropertyColor.Yellow,
        cards: [
          {
            id: "y1",
            type: CardType.Property,
            value: 3,
            colors: [PropertyColor.Yellow],
          },
          {
            id: "y2",
            type: CardType.Property,
            value: 3,
            colors: [PropertyColor.Yellow],
          },
        ],
        house: null,
        hotel: null,
      });

      const rent = givePlayerCard(player, makeRentWild());
      engine.playActionCard(state, player.id, {
        action: "rentWild",
        cardId: rent.id,
        color: PropertyColor.Yellow,
        targetPlayerId: target.id,
      });

      const action = state.turn!.pendingAction!;
      expect(action.targetPlayerIds).toEqual([target.id]);
    });

    it("rent amount matches RENT_VALUES table", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      // 2 green properties → index 1 → RENT_VALUES.green[1] = 4
      player.properties.push({
        color: PropertyColor.Green,
        cards: [
          {
            id: "g1",
            type: CardType.Property,
            value: 4,
            colors: [PropertyColor.Green],
          },
          {
            id: "g2",
            type: CardType.Property,
            value: 4,
            colors: [PropertyColor.Green],
          },
        ],
        house: null,
        hotel: null,
      });

      const rent = givePlayerCard(
        player,
        makeRentDual(PropertyColor.DarkBlue, PropertyColor.Green),
      );
      engine.playActionCard(state, player.id, {
        action: "rentDual",
        cardId: rent.id,
        color: PropertyColor.Green,
      });

      expect(state.turn!.pendingAction!.amount).toBe(
        RENT_VALUES[PropertyColor.Green][1],
      );
    });

    it("errors if player has no properties of that color", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      const rent = givePlayerCard(
        player,
        makeRentDual(PropertyColor.Red, PropertyColor.Yellow),
      );
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "rentDual",
          cardId: rent.id,
          color: PropertyColor.Red,
        }),
      ).toThrow("You have no properties of that color");
    });

    it("wild rent errors if player has no properties of that color", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const rent = givePlayerCard(player, makeRentWild());
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "rentWild",
          cardId: rent.id,
          color: PropertyColor.Pink,
          targetPlayerId: target.id,
        }),
      ).toThrow("You have no properties of that color");
    });
  });

  // -------------------------------------------------------------------------
  // 9. Payment Mechanics
  // -------------------------------------------------------------------------
  describe("Payment Mechanics", () => {
    function setupDebt(amount = 5) {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });

      return { state, engine, player, target };
    }

    it("must select at least some cards if you have assets", () => {
      const { state, engine, target } = setupDebt();
      target.bank.push({ id: "m1", type: CardType.Money, value: 3 });
      expect(() => engine.respondPayWithCards(state, target.id, [])).toThrow(
        "You must pay with at least some cards",
      );
    });

    it("must pay >= amount due if affordable", () => {
      const { state, engine, target } = setupDebt();
      target.bank.push({ id: "m1", type: CardType.Money, value: 2 });
      target.bank.push({ id: "m2", type: CardType.Money, value: 5 });
      // Paying only 2 when target still has 5 on the table
      expect(() =>
        engine.respondPayWithCards(state, target.id, ["m1"]),
      ).toThrow("You must pay more");
    });

    it("if you can't pay full amount, must give all cards", () => {
      const { state, engine, target } = setupDebt();
      // Target has only 3M total — less than the 5M debt
      target.bank.push({ id: "m1", type: CardType.Money, value: 3 });
      // Paying everything (3) is less than 5 but that's all they have
      engine.respondPayWithCards(state, target.id, ["m1"]);
      expect(target.bank).toHaveLength(0);
    });

    it("property payments transfer to source player's properties", () => {
      const { state, engine, player, target } = setupDebt();
      const prop: Card = {
        id: "pay_prop",
        type: CardType.Property,
        value: 4,
        colors: [PropertyColor.Green],
      };
      target.properties.push({
        color: PropertyColor.Green,
        cards: [prop],
        house: null,
        hotel: null,
      });

      engine.respondPayWithCards(state, target.id, ["pay_prop"]);
      expect(
        player.properties.some((s) => s.cards.some((c) => c.id === "pay_prop")),
      ).toBe(true);
    });

    it("money payments transfer to source player's bank", () => {
      const { state, engine, player, target } = setupDebt();
      target.bank.push({ id: "m1", type: CardType.Money, value: 5 });
      engine.respondPayWithCards(state, target.id, ["m1"]);
      expect(player.bank.some((c) => c.id === "m1")).toBe(true);
    });

    it("action cards in bank can be used as payment (by value)", () => {
      const { state, engine, player, target } = setupDebt();
      target.bank.push({
        id: "action_in_bank",
        type: CardType.PassGo,
        value: 1,
      });
      target.bank.push({
        id: "money_in_bank",
        type: CardType.Money,
        value: 4,
      });
      engine.respondPayWithCards(state, target.id, [
        "action_in_bank",
        "money_in_bank",
      ]);
      expect(player.bank.some((c) => c.id === "action_in_bank")).toBe(true);
      expect(player.bank.some((c) => c.id === "money_in_bank")).toBe(true);
    });
  });

  describe("Paying with buildings", () => {
    /** Player 1 plays Debt Collector (5M) at player 2, who owns a complete
     *  DarkBlue set with a house and a hotel on it. */
    function setupBuildingDebt() {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      giveCompleteSet(target, PropertyColor.DarkBlue);
      const set = target.properties[0]!;
      const house: Card = { id: "pay_house", type: CardType.House, value: 3 };
      const hotel: Card = { id: "pay_hotel", type: CardType.Hotel, value: 4 };
      set.house = house;
      set.hotel = hotel;

      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });

      return { state, engine, player, target, set, house, hotel };
    }

    function countTableCards(p: Player): number {
      let n = p.bank.length;
      for (const s of p.properties) {
        n += s.cards.length + (s.house ? 1 : 0) + (s.hotel ? 1 : 0);
      }
      return n;
    }

    it("banks the hotel for the payer when the house under it is paid", () => {
      const { state, engine, player, target, set, house, hotel } =
        setupBuildingDebt();
      const money: Card = { id: "pay_2m", type: CardType.Money, value: 2 };
      target.bank.push(money);

      engine.respondPayWithCards(state, target.id, [house.id, money.id]);

      expect(player.bank.some((c) => c.id === house.id)).toBe(true);
      expect(player.bank.some((c) => c.id === money.id)).toBe(true);
      expect(set.house).toBeNull();
      expect(set.hotel).toBeNull();
      expect(target.bank.some((c) => c.id === hotel.id)).toBe(true);
      expect(set.cards).toHaveLength(SET_SIZE[PropertyColor.DarkBlue]);
    });

    it("paying the hotel alone leaves the house", () => {
      const { state, engine, player, target, set, house, hotel } =
        setupBuildingDebt();
      const money: Card = { id: "pay_1m", type: CardType.Money, value: 1 };
      target.bank.push(money);

      engine.respondPayWithCards(state, target.id, [hotel.id, money.id]);

      expect(set.house).toBe(house);
      expect(set.hotel).toBeNull();
      expect(target.bank.some((c) => c.id === hotel.id)).toBe(false);
      expect(player.bank.some((c) => c.id === hotel.id)).toBe(true);
    });

    for (const order of ["house first", "hotel first"] as const) {
      it(`paying house and hotel together works (${order})`, () => {
        const { state, engine, player, target, set, house, hotel } =
          setupBuildingDebt();
        const before = countTableCards(player) + countTableCards(target);
        const ids =
          order === "house first"
            ? [house.id, hotel.id]
            : [hotel.id, house.id];

        engine.respondPayWithCards(state, target.id, ids);

        expect(player.bank.some((c) => c.id === house.id)).toBe(true);
        expect(player.bank.some((c) => c.id === hotel.id)).toBe(true);
        expect(target.bank.some((c) => c.id === house.id)).toBe(false);
        expect(target.bank.some((c) => c.id === hotel.id)).toBe(false);
        expect(set.house).toBeNull();
        expect(set.hotel).toBeNull();
        expect(countTableCards(player) + countTableCards(target)).toBe(before);
      });
    }

    it("paying a hotel that has no house (requireHouseBeforeHotel off) leaves the set intact", () => {
      const { state, engine, player, target, set, hotel } =
        setupBuildingDebt();
      state.settings.requireHouseBeforeHotel = false;
      set.house = null;
      const money: Card = { id: "pay_1m", type: CardType.Money, value: 1 };
      target.bank.push(money);

      engine.respondPayWithCards(state, target.id, [hotel.id, money.id]);

      expect(player.bank.some((c) => c.id === hotel.id)).toBe(true);
      expect(set.hotel).toBeNull();
      expect(set.house).toBeNull();
      expect(set.cards).toHaveLength(SET_SIZE[PropertyColor.DarkBlue]);
      expect(target.properties).toContain(set);
    });
  });

  // -------------------------------------------------------------------------
  // 10. Just Say No
  // -------------------------------------------------------------------------
  describe("Just Say No", () => {
    function setupJSNScenario() {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      // Clear hands to avoid random JSN cards
      player.hand = [];
      target.hand = [];

      // Give target a property to steal
      const prop: Card = {
        id: "steal_target",
        type: CardType.Property,
        value: 2,
        colors: [PropertyColor.Orange],
      };
      target.properties.push({
        color: PropertyColor.Orange,
        cards: [prop],
        house: null,
        hotel: null,
      });

      // Play sly deal
      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "steal_target",
      });

      return { state, engine, player, target };
    }

    it("uses JSN card from hand", () => {
      const { state, engine, target } = setupJSNScenario();
      const jsn = givePlayerCard(target, makeAction(CardType.JustSayNo, 4));
      const handBefore = target.hand.length;

      engine.respondJustSayNo(state, target.id);

      expect(target.hand).toHaveLength(handBefore - 1);
      expect(target.hand.find((c) => c.id === jsn.id)).toBeUndefined();
      expect(state.discardPile.some((c) => c.id === jsn.id)).toBe(true);
    });

    it("creates JSN chain with depth 1", () => {
      const { state, engine, target } = setupJSNScenario();
      givePlayerCard(target, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, target.id);

      const chain = state.turn!.pendingAction!.justSayNoChain;
      expect(chain).toBeDefined();
      expect(chain!.depth).toBe(1);
      expect(chain!.targetPlayerId).toBe(target.id);
      expect(chain!.initiatorTargetId).toBe(target.id);
    });

    it("counter-JSN increases depth", () => {
      const { state, engine, player, target } = setupJSNScenario();
      givePlayerCard(target, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, target.id);

      givePlayerCard(player, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, player.id);

      const chain = state.turn!.pendingAction!.justSayNoChain;
      expect(chain!.depth).toBe(2);
    });

    it("accepting at odd depth: target is blocked, action fails for that target", () => {
      const { state, engine, player, target } = setupJSNScenario();
      givePlayerCard(target, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, target.id);

      // Source accepts the JSN → action is blocked for this target
      engine.respondAcceptAction(state, player.id);

      // Target still has their property
      expect(
        target.properties.some((s) =>
          s.cards.some((c) => c.id === "steal_target"),
        ),
      ).toBe(true);
      expect(
        player.properties.some((s) =>
          s.cards.some((c) => c.id === "steal_target"),
        ),
      ).toBe(false);
    });

    it("accepting at even depth: source re-countered, action proceeds", () => {
      const { state, engine, player, target } = setupJSNScenario();

      // Target says no (depth 1)
      givePlayerCard(target, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, target.id);

      // Source counters (depth 2)
      givePlayerCard(player, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, player.id);

      // Target accepts the counter → action goes through
      engine.respondAcceptAction(state, target.id);

      // Source should now have the property
      expect(
        player.properties.some((s) =>
          s.cards.some((c) => c.id === "steal_target"),
        ),
      ).toBe(true);
    });

    it("cannot play JSN if none in hand", () => {
      const { state, engine, target } = setupJSNScenario();
      // Ensure no JSN in hand
      target.hand = target.hand.filter((c) => c.type !== CardType.JustSayNo);
      expect(() => engine.respondJustSayNo(state, target.id)).toThrow(
        "No Just Say No card in hand",
      );
    });
  });

  // -------------------------------------------------------------------------
  // 11. Win Condition
  // -------------------------------------------------------------------------
  describe("Win Condition", () => {
    it("win requires 3 complete property sets", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      expect(state.phase).toBe(GamePhase.Playing);

      // Playing a property that completes a third set triggers the win check
      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u1",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });

      const lastCard = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        lastCard.id,
        PropertyColor.Utility,
      );

      expect(state.phase).toBe(GamePhase.Finished);
    });

    it("game phase changes to Finished on win", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u1",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Utility,
      );

      expect(state.phase).toBe(GamePhase.Finished);
    });

    it("winner ID is recorded", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u1",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Utility,
      );

      expect(state.winner).toBe(player.id);
    });

    it("allows duplicate sets to win if allowDuplicateSets is true", () => {
      const { state, engine } = startTestGame(2);
      state.settings.allowDuplicateSets = true;
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.Brown); // Duplicate set

      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u1",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Utility,
      );

      expect(state.phase).toBe(GamePhase.Finished);
    });

    it("does not allow duplicate sets to win if allowDuplicateSets is false", () => {
      const { state, engine } = startTestGame(2);
      state.settings.allowDuplicateSets = false;
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.Brown); // Duplicate set

      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u1",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Utility,
      );

      // Should not be finished because Brown only counts as 1 set
      expect(state.phase).toBe(GamePhase.Playing);

      // Now add a third unique set
      player.properties.push({
        color: PropertyColor.DarkBlue,
        cards: [
          {
            id: "db1",
            type: CardType.Property,
            value: 4,
            colors: [PropertyColor.DarkBlue],
          },
        ],
        house: null,
        hotel: null,
      });
      const dbCard = givePlayerCard(
        player,
        makeProperty(PropertyColor.DarkBlue, 4),
      );
      engine.playCardToProperty(
        state,
        player.id,
        dbCard.id,
        PropertyColor.DarkBlue,
      );

      expect(state.phase).toBe(GamePhase.Finished);
    });
  });

  // -------------------------------------------------------------------------
  // 12. Game Settings
  // -------------------------------------------------------------------------
  describe("Game Settings", () => {
    it("default maxHandSize is 7", () => {
      const { state } = createTestGame(2);
      expect(state.settings.maxHandSize).toBe(7);
    });

    it("custom maxHandSize is respected in end turn validation", () => {
      const { state, engine } = startTestGame(2);
      state.settings = { ...state.settings, maxHandSize: 5 };

      const player = currentPlayer(state);
      // Give player exactly 6 cards total
      player.hand = [];
      for (let i = 0; i < 6; i++) givePlayerCard(player, makeMoney(1));

      expect(() => engine.endTurn(state, player.id)).toThrow(
        "Must discard down to 5",
      );
    });

    it("end turn succeeds when hand is at or below maxHandSize", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      player.hand = [];
      for (let i = 0; i < 5; i++) givePlayerCard(player, makeMoney(1));

      // Should not throw
      engine.endTurn(state, player.id);
      expect(state.turn!.playerId).not.toBe(player.id);
    });

    it("wildcard flip counts as move when setting is true", () => {
      const { state, engine } = startTestGame(2);
      state.settings.wildcardFlipCountsAsMove = true;
      const player = currentPlayer(state);

      const wildcard = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Brown, PropertyColor.LightBlue], 1),
      );
      engine.playCardToProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Brown,
      );

      const playsBefore = state.turn!.cardsPlayed;
      expect(playsBefore).toBe(1);

      engine.rearrangeProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.LightBlue,
      );

      expect(state.turn!.cardsPlayed).toBe(2);
    });

    it("wildcard flip does NOT count as move when setting is false", () => {
      const { state, engine } = startTestGame(2);
      state.settings.wildcardFlipCountsAsMove = false;
      const player = currentPlayer(state);

      const wildcard = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Brown, PropertyColor.LightBlue], 1),
      );
      engine.playCardToProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Brown,
      );

      const playsBefore = state.turn!.cardsPlayed;
      expect(playsBefore).toBe(1);

      engine.rearrangeProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.LightBlue,
      );

      expect(state.turn!.cardsPlayed).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // 13. Rematch
  // -------------------------------------------------------------------------
  describe("Rematch", () => {
    it("resets deck, hands, banks, and properties", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      // Modify game state
      player.bank.push({ id: "b1", type: CardType.Money, value: 5 });
      giveCompleteSet(player, PropertyColor.Brown);

      engine.rematchGame(state);

      for (const p of state.players) {
        expect(p.bank).toHaveLength(0);
        expect(p.properties).toHaveLength(0);
        // 5 dealt; first player gets +2 drawn
      }
      expect(state.discardPile).toHaveLength(0);
      expect(state.winner).toBeNull();
    });

    it("does not resurrect players who left", () => {
      const { state, engine, players } = startTestGame(3);
      players[1]!.connected = false;
      engine.rematchGame(state);

      expect(state.players[0]!.connected).toBe(true);
      expect(state.players[1]!.connected).toBe(false);
      expect(state.players[2]!.connected).toBe(true);
      // The rematch must never wait on a seat nobody is sitting in.
      expect(state.turn!.playerId).not.toBe(players[1]!.id);
    });

    it("starts a new turn", () => {
      const { state, engine } = startTestGame(2);
      engine.rematchGame(state);

      expect(state.turn).not.toBeNull();
      expect(state.turn!.cardsPlayed).toBe(0);
      expect(state.turn!.phase).toBe(TurnPhase.Play);
      expect(state.phase).toBe(GamePhase.Playing);
    });

    it("previous winner goes first in rematch", () => {
      const { state, engine, players } = startTestGame(3);
      const winner = players[2]!; // Third player wins

      // Simulate a win
      state.winner = winner.id;
      state.phase = GamePhase.Finished;

      // Rematch
      engine.rematchGame(state);

      // Winner should go first
      expect(state.currentPlayerIndex).toBe(2);
      expect(state.turn!.playerId).toBe(winner.id);
    });

    it("starts with first player if no previous winner", () => {
      const { state, engine } = startTestGame(2);
      state.winner = null;

      engine.rematchGame(state);

      expect(state.currentPlayerIndex).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // 14. Resign
  // -------------------------------------------------------------------------
  describe("Resign", () => {
    it("removes player assets and disconnects them", () => {
      const { state, engine, players } = startTestGame(3);
      const player = players[1]!;

      // Give player assets
      player.bank.push({ id: "m1", type: CardType.Money, value: 5 });
      giveCompleteSet(player, PropertyColor.Brown);
      const handCount = player.hand.length;

      engine.resignPlayer(state, player.id);

      expect(player.connected).toBe(false);
      expect(player.hand).toHaveLength(0);
      expect(player.bank).toHaveLength(0);
      expect(player.properties).toHaveLength(0);
    });

    it("advances turn if resigning player is current player", () => {
      const { state, engine, players } = startTestGame(3);
      const player = currentPlayer(state);
      const nextPlayerId = state.players[state.currentPlayerIndex + 1]!.id;

      engine.resignPlayer(state, player.id);

      expect(state.turn?.playerId).toBe(nextPlayerId);
    });

    it("ends game if only one player remains", () => {
      const { state, engine, players } = startTestGame(2);
      const [p1, p2] = players;

      engine.resignPlayer(state, p1!.id);

      expect(state.phase).toBe(GamePhase.Finished);
      expect(state.winner).toBe(p2!.id);
    });

    it("does not end game if multiple players remain", () => {
      const { state, engine, players } = startTestGame(3);

      engine.resignPlayer(state, players[0]!.id);

      expect(state.phase).toBe(GamePhase.Playing);
      expect(state.winner).toBeNull();
    });

    it("throws error if game is not in progress", () => {
      const { state, engine } = createTestGame(2);
      state.phase = GamePhase.Waiting;

      expect(() => {
        engine.resignPlayer(state, state.players[0]!.id);
      }).toThrow("Cannot resign when game is not in progress");
    });
  });

  // -------------------------------------------------------------------------
  // 14b. Leaving mid-game
  // -------------------------------------------------------------------------
  describe("Leaving mid-game", () => {
    it("keeps the game going when two or more players remain", () => {
      const { state, engine, players } = startTestGame(3);

      engine.removePlayer(state, players[2]!.id);

      expect(state.phase).toBe(GamePhase.Playing);
      expect(state.winner).toBeNull();
      expect(state.turn).not.toBeNull();
    });

    it("ends the game when only one player is left", () => {
      const { state, engine, players } = startTestGame(2);

      engine.removePlayer(state, players[1]!.id);

      expect(state.phase).toBe(GamePhase.Finished);
      expect(state.winner).toBe(players[0]!.id);
    });

    it("passes the turn on when the current player leaves", () => {
      const { state, engine } = startTestGame(3);
      const leaver = currentPlayer(state);

      engine.removePlayer(state, leaver.id);

      expect(state.turn!.playerId).not.toBe(leaver.id);
      expect(currentPlayer(state).connected).toBe(true);
    });

    it("never hands the turn to a player who left", () => {
      const { state, engine, players } = startTestGame(3);
      const next = players[1]!;

      engine.removePlayer(state, next.id);
      engine.endTurn(state, currentPlayer(state).id);

      expect(state.turn!.playerId).toBe(players[2]!.id);
    });

    it("settles a response the leaver owed so the turn isn't stuck", () => {
      const { state, engine, players } = startTestGame(3);
      const player = currentPlayer(state);
      const leaver = players[1]!;

      player.properties.push({
        color: PropertyColor.Red,
        cards: [
          {
            id: "r1",
            type: CardType.Property,
            value: 3,
            colors: [PropertyColor.Red],
          },
        ],
        house: null,
        hotel: null,
      });
      leaver.bank.push({ id: "lm1", type: CardType.Money, value: 5 });

      const rent = givePlayerCard(
        player,
        makeRentDual(PropertyColor.Red, PropertyColor.Yellow),
      );
      engine.playActionCard(state, player.id, {
        action: "rentDual",
        cardId: rent.id,
        color: PropertyColor.Red,
      });
      expect(state.turn!.pendingAction!.targetPlayerIds).toContain(leaver.id);

      engine.removePlayer(state, leaver.id);

      // Their debt is auto-paid, so only the still-present opponent is owed.
      const action = state.turn!.pendingAction;
      expect(action === null || action.respondedPlayerIds).toBeTruthy();
      if (action) {
        expect(action.respondedPlayerIds).toContain(leaver.id);
      }
      expect(player.bank.some((c) => c.id === "lm1")).toBe(true);
    });

    it("resolves the action outright when the last owed player leaves", () => {
      // Three seats so the game survives the leave and we can observe the
      // action resolving rather than the game simply ending.
      const { state, engine, players } = startTestGame(3);
      const player = currentPlayer(state);
      const other = players.find((p) => p.id !== player.id)!;

      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: givePlayerCard(player, makeAction(CardType.DebtCollector, 3))
          .id,
        targetPlayerId: other.id,
      });
      expect(state.turn!.phase).toBe(TurnPhase.ActionPending);

      engine.removePlayer(state, other.id);

      expect(state.turn!.pendingAction).toBeNull();
      expect(state.turn!.phase).toBe(TurnPhase.Play);
    });

    it("does not hang when an action targets someone who already left", () => {
      const { state, engine, players } = startTestGame(3);
      const player = currentPlayer(state);
      const absent = players.find((p) => p.id !== player.id)!;
      engine.removePlayer(state, absent.id);
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));

      // Refused up front, with the card still in hand, rather than played
      // against a seat that no longer exists.
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: absent.id,
        }),
      ).toThrow("Player not found");

      expect(player.hand.map((c) => c.id)).toContain(dc.id);
      expect(state.turn!.pendingAction).toBeNull();
      expect(state.turn!.phase).toBe(TurnPhase.Play);
    });

    it("stops instead of recursing when everyone has left", () => {
      const { state, engine, players } = startTestGame(3);
      // Force the all-gone case directly: the last leave normally ends the
      // game before startTurn ever runs out of connected seats.
      for (const p of state.players) p.connected = false;
      state.currentPlayerIndex = 0;
      engine.endTurn(state, players[0]!.id);

      expect(state.turn).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 15. Edge Cases
  // -------------------------------------------------------------------------
  describe("Edge Cases", () => {
    it("empty deck triggers reshuffle from discard pile", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      // Empty the deck and put cards in discard
      const deckCards = state.deck.splice(0);
      state.discardPile.push(...deckCards);

      const discardCount = state.discardPile.length;
      expect(state.deck).toHaveLength(0);

      // Play Pass Go which tries to draw 2 cards
      const pg = givePlayerCard(player, makeAction(CardType.PassGo, 1));
      engine.playActionCard(state, player.id, {
        action: "passGo",
        cardId: pg.id,
      });

      // Deck should have been reshuffled from discard (minus the drawn cards and the pass go itself)
      // The pass go card was added to discard, then reshuffle happened, then 2 drawn
      expect(state.deck.length + 2).toBeLessThanOrEqual(discardCount + 1);
    });

    it("player with 0 cards draws 5 at turn start", () => {
      const { state, engine, players } = startTestGame(2);
      const p1 = players[0]!;
      const p2 = players[1]!;

      // Empty p2's hand and trim p1's hand to be within maxHandSize
      p2.hand = [];
      p1.hand = p1.hand.slice(0, state.settings.maxHandSize);

      // End p1's turn so p2's turn starts
      engine.endTurn(state, p1.id);

      // P2 should draw 5 instead of 2
      expect(p2.hand).toHaveLength(5);
    });

    it("multiple property sets of same color can exist (overfilling)", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      // Fill a Brown set (2 cards to complete)
      giveCompleteSet(player, PropertyColor.Brown);
      expect(
        player.properties.filter((s) => s.color === PropertyColor.Brown),
      ).toHaveLength(1);

      // Playing another Brown property creates a new set
      const extraBrown = givePlayerCard(
        player,
        makeProperty(PropertyColor.Brown, 1, "Extra Brown"),
      );
      engine.playCardToProperty(
        state,
        player.id,
        extraBrown.id,
        PropertyColor.Brown,
      );

      const brownSets = player.properties.filter(
        (s) => s.color === PropertyColor.Brown,
      );
      expect(brownSets).toHaveLength(2);
    });

    it("drawing from empty deck and empty discard does not crash", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      state.deck = [];
      state.discardPile = [];

      // Pass Go goes to discard, then drawCards reshuffles it back and draws it.
      // Net effect: passGo removed from hand, added to discard, reshuffled, drawn back.
      const pg = givePlayerCard(player, makeAction(CardType.PassGo, 1));
      const handBefore = player.hand.length;

      // Should not crash even with no cards to draw from
      engine.playActionCard(state, player.id, {
        action: "passGo",
        cardId: pg.id,
      });

      // PassGo goes to discard → reshuffle → draw 1 (the passGo itself). Second draw finds nothing.
      // Net: lost passGo from hand (-1), drew it back (+1) = same size
      expect(player.hand).toHaveLength(handBefore);
    });
  });

  // -------------------------------------------------------------------------
  // Multi-target rent + Just Say No (issue #1)
  // -------------------------------------------------------------------------
  describe("Multi-target rent with Just Say No", () => {
    function setupMultiTargetRent() {
      const { state, engine } = startTestGame(3);
      const playerA = currentPlayer(state);
      const playerB = state.players.find((p) => p.id !== playerA.id)!;
      const playerC = state.players.find(
        (p) => p.id !== playerA.id && p.id !== playerB.id,
      )!;

      playerA.hand = [];
      playerB.hand = [];
      playerC.hand = [];

      // Give player A a brown property so rent has value
      const prop: Card = {
        id: "brown_prop",
        type: CardType.Property,
        value: 1,
        colors: [PropertyColor.Brown],
      };
      playerA.properties.push({
        color: PropertyColor.Brown,
        cards: [prop],
        house: null,
        hotel: null,
      });

      // Give B and C money to pay with
      const moneyB = givePlayerCard(playerB, makeMoney(3));
      playerB.bank.push({ ...moneyB, id: "bank_b" });
      playerB.hand = playerB.hand.filter((c) => c.id !== moneyB.id);

      const moneyC = givePlayerCard(playerC, makeMoney(3));
      playerC.bank.push({ ...moneyC, id: "bank_c" });
      playerC.hand = playerC.hand.filter((c) => c.id !== moneyC.id);

      // Play rent dual on brown (targets all opponents)
      const rent = givePlayerCard(
        playerA,
        makeRentDual(PropertyColor.Brown, PropertyColor.LightBlue),
      );
      engine.playActionCard(state, playerA.id, {
        action: "rentDual",
        cardId: rent.id,
        color: PropertyColor.Brown,
      });

      return { state, engine, playerA, playerB, playerC };
    }

    it("JSN chain tracks initiatorTargetId", () => {
      const { state, engine, playerB } = setupMultiTargetRent();
      givePlayerCard(playerB, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, playerB.id);

      const chain = state.turn!.pendingAction!.justSayNoChain;
      expect(chain).toBeDefined();
      expect(chain!.initiatorTargetId).toBe(playerB.id);
      expect(chain!.targetPlayerId).toBe(playerB.id);
    });

    it("source counter-JSN auto-clears chain for payment actions", () => {
      const { state, engine, playerA, playerB } = setupMultiTargetRent();
      givePlayerCard(playerB, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, playerB.id);

      givePlayerCard(playerA, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, playerA.id);

      // After source counter-JSNs a payment action (rent), the even-depth
      // chain is auto-cleared so the client goes straight to the payment
      // card selector instead of showing a redundant accept/JSN prompt.
      const chain = state.turn!.pendingAction!.justSayNoChain;
      expect(chain).toBeUndefined();
    });

    it("player who already paid cannot accept during JSN chain", () => {
      const { state, engine, playerB, playerC } = setupMultiTargetRent();

      // C pays rent first
      engine.respondPayWithCards(state, playerC.id, ["bank_c"]);
      expect(state.turn!.pendingAction!.respondedPlayerIds).toContain(
        playerC.id,
      );

      // B plays JSN
      givePlayerCard(playerB, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, playerB.id);

      // C tries to accept the JSN chain — should be rejected
      expect(() => engine.respondAcceptAction(state, playerC.id)).toThrow(
        "You are not involved in this Just Say No chain",
      );
    });

    it("uninvolved target cannot accept during JSN chain", () => {
      const { state, engine, playerB, playerC } = setupMultiTargetRent();

      // B plays JSN (C has NOT responded yet)
      givePlayerCard(playerB, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, playerB.id);

      // C tries to accept the JSN chain — should be rejected
      expect(() => engine.respondAcceptAction(state, playerC.id)).toThrow(
        "You are not involved in this Just Say No chain",
      );
    });

    it("source can accept JSN and game continues for remaining targets", () => {
      const { state, engine, playerA, playerB, playerC } =
        setupMultiTargetRent();

      // C pays rent
      engine.respondPayWithCards(state, playerC.id, ["bank_c"]);

      // B plays JSN
      givePlayerCard(playerB, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, playerB.id);

      // A accepts the JSN → B is marked responded (blocked)
      engine.respondAcceptAction(state, playerA.id);

      // JSN chain should be cleared
      expect(state.turn!.pendingAction).toBeNull();
    });

    it("full scenario: C pays, B plays JSN, A accepts — game resolves", () => {
      const { state, engine, playerA, playerB, playerC } =
        setupMultiTargetRent();

      // C pays first
      engine.respondPayWithCards(state, playerC.id, ["bank_c"]);

      // B plays JSN
      givePlayerCard(playerB, makeAction(CardType.JustSayNo, 4));
      engine.respondJustSayNo(state, playerB.id);

      // A accepts the block
      engine.respondAcceptAction(state, playerA.id);

      // Action fully resolved — both B (blocked) and C (paid) are done
      expect(state.turn!.pendingAction).toBeNull();
      expect(state.turn!.phase).toBe(TurnPhase.Play);
    });
  });

  // -------------------------------------------------------------------------
  // 16. Validation before removal (regression tests)
  // -------------------------------------------------------------------------
  describe("Validation before removal", () => {
    it("card stays in hand when playCardToProperty rejects wrong color", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Red, 3),
      );
      const handBefore = player.hand.length;
      expect(() =>
        engine.playCardToProperty(
          state,
          player.id,
          card.id,
          PropertyColor.Green,
        ),
      ).toThrow();
      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === card.id)).toBe(true);
    });

    it("card stays in hand when playActionCard type doesn't match", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      // Give a PassGo card but try to play it as a house
      const card = givePlayerCard(player, makeAction(CardType.PassGo, 1));
      const handBefore = player.hand.length;
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "house",
          cardId: card.id,
          setColor: PropertyColor.Red,
        }),
      ).toThrow();
      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === card.id)).toBe(true);
    });

    it("card stays in hand when rentDual color doesn't match", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const card = givePlayerCard(
        player,
        makeRentDual(PropertyColor.Red, PropertyColor.Yellow),
      );
      const handBefore = player.hand.length;
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "rentDual",
          cardId: card.id,
          color: PropertyColor.Green,
        }),
      ).toThrow("Rent card does not match that color");
      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === card.id)).toBe(true);
    });

    it("card stays in hand when rentWild has no properties of that color", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;
      const card = givePlayerCard(player, makeRentWild());
      const handBefore = player.hand.length;
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "rentWild",
          cardId: card.id,
          color: PropertyColor.Pink,
          targetPlayerId: target.id,
        }),
      ).toThrow("You have no properties of that color");
      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === card.id)).toBe(true);
    });

    it("card stays in hand when forceDeal validation fails", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      // Give player a property to trade
      const myProp: Card = {
        id: "fd_my_prop",
        type: CardType.Property,
        value: 1,
        colors: [PropertyColor.Brown],
      };
      player.properties.push({
        color: PropertyColor.Brown,
        cards: [myProp],
        house: null,
        hotel: null,
      });

      // Target has a complete set — can't take from it
      const theirCards = giveCompleteSet(target, PropertyColor.DarkBlue);

      const fd = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
      const handBefore = player.hand.length;
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "forceDeal",
          cardId: fd.id,
          myCardId: "fd_my_prop",
          targetPlayerId: target.id,
          targetCardId: theirCards[0]!.id,
        }),
      ).toThrow("Cannot take from a complete set");
      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === fd.id)).toBe(true);
    });

    it("card stays in hand when dealBreaker target has no complete set", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const db = givePlayerCard(player, makeAction(CardType.DealBreaker, 5));
      const handBefore = player.hand.length;
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "dealBreaker",
          cardId: db.id,
          targetPlayerId: target.id,
          targetSetColor: PropertyColor.Green,
        }),
      ).toThrow("Target does not have a complete set");
      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === db.id)).toBe(true);
    });

    it("card stays in hand when house/hotel validation fails", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      // No complete set — house should fail
      const house = givePlayerCard(player, makeAction(CardType.House, 3));
      const handBefore = player.hand.length;
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "house",
          cardId: house.id,
          setColor: PropertyColor.Red,
        }),
      ).toThrow("Set is not complete");
      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === house.id)).toBe(true);
    });

    it("card stays on table when rearrangeProperty rejects non-wildcard", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      const prop: Card = {
        id: "rearrange_prop",
        type: CardType.Property,
        value: 3,
        colors: [PropertyColor.Red],
      };
      player.properties.push({
        color: PropertyColor.Red,
        cards: [prop],
        house: null,
        hotel: null,
      });

      expect(() =>
        engine.rearrangeProperty(
          state,
          player.id,
          "rearrange_prop",
          PropertyColor.Yellow,
        ),
      ).toThrow("Only wildcards can be rearranged");

      // Card should still be in the Red set
      const set = player.properties.find(
        (s) => s.color === PropertyColor.Red,
      )!;
      expect(set.cards.some((c) => c.id === "rearrange_prop")).toBe(true);
    });

    it("cards stay on table when respondPayWithCards underpays", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });

      // Give target more than enough money
      target.bank.push({ id: "pay_m1", type: CardType.Money, value: 2 });
      target.bank.push({ id: "pay_m2", type: CardType.Money, value: 5 });
      const bankBefore = target.bank.length;

      // Try to underpay
      expect(() =>
        engine.respondPayWithCards(state, target.id, ["pay_m1"]),
      ).toThrow("You must pay more");

      // All cards should still be on table
      expect(target.bank).toHaveLength(bankBefore);
      expect(target.bank.some((c) => c.id === "pay_m1")).toBe(true);
      expect(target.bank.some((c) => c.id === "pay_m2")).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 17. Settings variants
  // -------------------------------------------------------------------------
  describe("Settings variants", () => {
    it("requireHouseBeforeHotel = false: hotel can be placed without house", () => {
      const { state, engine } = startTestGame(2);
      state.settings.requireHouseBeforeHotel = false;
      const player = currentPlayer(state);
      giveCompleteSet(player, PropertyColor.Green);

      const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
      engine.playActionCard(state, player.id, {
        action: "hotel",
        cardId: hotel.id,
        setColor: PropertyColor.Green,
      });

      const set = player.properties.find(
        (s) => s.color === PropertyColor.Green,
      )!;
      expect(set.hotel).not.toBeNull();
      expect(set.hotel!.id).toBe(hotel.id);
    });

    it("setsToWin = 5: game doesn't end at 3 complete sets, ends at 5", () => {
      const { state, engine } = startTestGame(2);
      state.settings.setsToWin = 5;
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      giveCompleteSet(player, PropertyColor.Utility);
      expect(state.phase).toBe(GamePhase.Playing);

      // 4th set — still not enough
      giveCompleteSet(player, PropertyColor.Railroad);
      // Trigger win check via playing a card
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.LightBlue, 1),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.LightBlue,
      );
      expect(state.phase).toBe(GamePhase.Playing);

      // Build up to 5th complete set
      player.properties.push({
        color: PropertyColor.LightBlue,
        cards: [
          ...player.properties
            .filter((s) => s.color === PropertyColor.LightBlue)
            .flatMap((s) => s.cards),
        ],
        house: null,
        hotel: null,
      });
      // Remove incomplete sets
      player.properties = player.properties.filter(
        (s) =>
          s.color !== PropertyColor.LightBlue ||
          s.cards.length >= SET_SIZE[PropertyColor.LightBlue],
      );

      // Give a 2nd LB card to approach completion
      const lb2 = givePlayerCard(
        player,
        makeProperty(PropertyColor.LightBlue, 1, "LB 2"),
      );
      engine.playCardToProperty(
        state,
        player.id,
        lb2.id,
        PropertyColor.LightBlue,
      );

      // Need a 3rd LB to complete. Manually complete since we used moves.
      // Instead just directly give 5th complete set
      player.properties = player.properties.filter(
        (s) => s.color !== PropertyColor.LightBlue,
      );
      giveCompleteSet(player, PropertyColor.LightBlue);

      // Now add a trigger to check win via play
      const pg = givePlayerCard(player, makeProperty(PropertyColor.Pink, 2));
      // Need to reset cardsPlayed to allow more plays
      state.turn!.cardsPlayed = 0;
      engine.playCardToProperty(
        state,
        player.id,
        pg.id,
        PropertyColor.Pink,
      );

      expect(state.phase).toBe(GamePhase.Finished);
      expect(state.winner).toBe(player.id);
    });

    it("setsToWin = 2: game ends at 2 complete sets", () => {
      const { state, engine } = startTestGame(2);
      state.settings.setsToWin = 2;
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);

      // Complete second set via play
      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u1_sw2",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
      const lastCard = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        lastCard.id,
        PropertyColor.Utility,
      );

      expect(state.phase).toBe(GamePhase.Finished);
      expect(state.winner).toBe(player.id);
    });

    it("movesPerTurn = 5: can play 5 cards, blocked at 6", () => {
      const { state, engine } = startTestGame(2);
      state.settings.movesPerTurn = 5;
      const player = currentPlayer(state);

      // Inflate hand to prevent auto-end
      for (let i = 0; i < 15; i++) givePlayerCard(player, makeMoney(1));

      const cards: Card[] = [];
      for (let i = 0; i < 6; i++) {
        cards.push(givePlayerCard(player, makeMoney(i + 1)));
      }

      // Play 5 — all should succeed
      for (let i = 0; i < 5; i++) {
        engine.playCardToBank(state, player.id, cards[i]!.id);
      }
      expect(state.turn!.cardsPlayed).toBe(5);

      // 6th should fail
      expect(() =>
        engine.playCardToBank(state, player.id, cards[5]!.id),
      ).toThrow("Already played maximum cards this turn");
    });

    it("drawCardsPerTurn = 5: draws 5 cards at turn start", () => {
      const { state, engine, players } = startTestGame(2);
      const p1 = players[0]!;
      const p2 = players[1]!;

      state.settings.drawCardsPerTurn = 5;
      // P2 has 5 cards from deal, trim p1 hand to end turn
      p1.hand = p1.hand.slice(0, state.settings.maxHandSize);

      const p2HandBefore = p2.hand.length;
      engine.endTurn(state, p1.id);

      // P2 should draw 5 (drawCardsPerTurn) since they have cards
      expect(p2.hand).toHaveLength(p2HandBefore + 5);
    });

    it("maxHandSize = 999: end turn works with 20 cards in hand", () => {
      const { state, engine } = startTestGame(2);
      state.settings.maxHandSize = 999;
      const player = currentPlayer(state);

      // Give player 20 cards
      player.hand = [];
      for (let i = 0; i < 20; i++) givePlayerCard(player, makeMoney(1));

      // Should not throw
      engine.endTurn(state, player.id);
      expect(state.turn!.playerId).not.toBe(player.id);
    });
  });

  // -------------------------------------------------------------------------
  // 18. Wildcard assignment flow
  // -------------------------------------------------------------------------
  describe("Wildcard assignment", () => {
    it("assignReceivedWildcard moves card from Unassigned to target color", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      // Set up: target has a dual wildcard on table (non-complete set)
      const wildcard: Card = {
        id: "wc_assign",
        type: CardType.PropertyWildcard,
        value: 0,
        colors: [PropertyColor.Pink, PropertyColor.Orange],
      };
      target.properties.push({
        color: PropertyColor.Orange,
        cards: [wildcard],
        house: null,
        hotel: null,
      });

      // Player steals it via sly deal
      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "wc_assign",
      });
      engine.respondAcceptAction(state, target.id);

      // There should be a pending wildcard assignment for player
      expect(state.turn!.pendingWildcardAssignment).not.toBeNull();
      expect(state.turn!.pendingWildcardAssignment!.playerId).toBe(player.id);

      // Assign to Pink
      engine.assignReceivedWildcard(state, player.id, "wc_assign", PropertyColor.Pink);

      // Card should now be in a Pink set
      const pinkSet = player.properties.find(
        (s) => s.color === PropertyColor.Pink,
      );
      expect(pinkSet).toBeDefined();
      expect(pinkSet!.cards.some((c) => c.id === "wc_assign")).toBe(true);

      // No longer in Unassigned
      const unassigned = player.properties.find(
        (s) => s.color === PropertyColor.Unassigned,
      );
      expect(
        !unassigned || !unassigned.cards.some((c) => c.id === "wc_assign"),
      ).toBe(true);
    });

    it("throws error when no pending assignment", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      expect(() =>
        engine.assignReceivedWildcard(
          state,
          player.id,
          "nonexistent",
          PropertyColor.Pink,
        ),
      ).toThrow("No pending wildcard assignment");
    });

    it("throws error for wrong player", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      // Set up a pending assignment for player
      const wildcard: Card = {
        id: "wc_wrong_player",
        type: CardType.PropertyWildcard,
        value: 0,
        colors: [PropertyColor.Pink, PropertyColor.Orange],
      };
      target.properties.push({
        color: PropertyColor.Orange,
        cards: [wildcard],
        house: null,
        hotel: null,
      });

      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "wc_wrong_player",
      });
      engine.respondAcceptAction(state, target.id);

      // Target tries to assign — should fail since it's player's assignment
      expect(() =>
        engine.assignReceivedWildcard(
          state,
          target.id,
          "wc_wrong_player",
          PropertyColor.Pink,
        ),
      ).toThrow("Not your wildcard to assign or wrong card");
    });

    it("throws error for invalid color", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const wildcard: Card = {
        id: "wc_invalid_color",
        type: CardType.PropertyWildcard,
        value: 0,
        colors: [PropertyColor.Pink, PropertyColor.Orange],
      };
      target.properties.push({
        color: PropertyColor.Orange,
        cards: [wildcard],
        house: null,
        hotel: null,
      });

      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "wc_invalid_color",
      });
      engine.respondAcceptAction(state, target.id);

      // Try to assign to Green — not in the wildcard's colors
      expect(() =>
        engine.assignReceivedWildcard(
          state,
          player.id,
          "wc_invalid_color",
          PropertyColor.Green,
        ),
      ).toThrow("Invalid color for this wildcard");
    });

    it("multiple queued wildcard assignments processed in order", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      // Target has two wildcards in an incomplete set
      const wc1: Card = {
        id: "wc_multi_1",
        type: CardType.PropertyWildcard,
        value: 0,
        colors: [PropertyColor.Pink, PropertyColor.Orange],
      };
      const wc2: Card = {
        id: "wc_multi_2",
        type: CardType.PropertyWildcard,
        value: 0,
        colors: [PropertyColor.Red, PropertyColor.Yellow],
      };
      target.properties.push({
        color: PropertyColor.Orange,
        cards: [wc1],
        house: null,
        hotel: null,
      });
      target.properties.push({
        color: PropertyColor.Red,
        cards: [wc2],
        house: null,
        hotel: null,
      });

      // Player pays debt with both wildcards
      // Set up a debt scenario
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });

      // Target pays with both wildcards (they have no bank)
      engine.respondPayWithCards(state, target.id, [
        "wc_multi_1",
        "wc_multi_2",
      ]);

      // Should have 2 pending assignments
      expect(state.turn!.pendingWildcardAssignments).toHaveLength(2);

      // Process first
      const firstAssignment = state.turn!.pendingWildcardAssignments![0]!;
      engine.assignReceivedWildcard(
        state,
        firstAssignment.playerId,
        firstAssignment.cardId,
        firstAssignment.availableColors[0]!,
      );
      expect(state.turn!.pendingWildcardAssignments).toHaveLength(1);

      // Process second
      const secondAssignment = state.turn!.pendingWildcardAssignments![0]!;
      engine.assignReceivedWildcard(
        state,
        secondAssignment.playerId,
        secondAssignment.cardId,
        secondAssignment.availableColors[0]!,
      );
      expect(state.turn!.pendingWildcardAssignments).toHaveLength(0);
    });

    it("turn resumes after all assignments resolved", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const wildcard: Card = {
        id: "wc_resume",
        type: CardType.PropertyWildcard,
        value: 0,
        colors: [PropertyColor.Pink, PropertyColor.Orange],
      };
      target.properties.push({
        color: PropertyColor.Orange,
        cards: [wildcard],
        house: null,
        hotel: null,
      });

      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "wc_resume",
      });
      engine.respondAcceptAction(state, target.id);

      expect(state.turn!.phase).toBe(TurnPhase.ActionPending);

      engine.assignReceivedWildcard(
        state,
        player.id,
        "wc_resume",
        PropertyColor.Pink,
      );

      expect(state.turn!.phase).toBe(TurnPhase.Play);
    });
  });

  // -------------------------------------------------------------------------
  // 19. Rearrange property
  // -------------------------------------------------------------------------
  describe("Rearrange property", () => {
    it("only wildcards can be rearranged", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      const prop: Card = {
        id: "rp_prop",
        type: CardType.Property,
        value: 3,
        colors: [PropertyColor.Red],
      };
      player.properties.push({
        color: PropertyColor.Red,
        cards: [prop],
        house: null,
        hotel: null,
      });

      expect(() =>
        engine.rearrangeProperty(
          state,
          player.id,
          "rp_prop",
          PropertyColor.Yellow,
        ),
      ).toThrow("Only wildcards can be rearranged");
    });

    describe("a wildcard leaving a built-on set", () => {
      /** Red, red and a red/dark-blue wildcard with a house and hotel, plus a red held apart. */
      function builtRedSet(withSpare: boolean) {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const red1 = givePlayerCard(player, makeProperty(PropertyColor.Red));
        const red2 = givePlayerCard(player, makeProperty(PropertyColor.Red));
        const wild = givePlayerCard(
          player,
          makeWildcard([PropertyColor.Red, PropertyColor.DarkBlue]),
        );
        const house: Card = { id: "wl_house", type: CardType.House, value: 3 };
        const hotel: Card = { id: "wl_hotel", type: CardType.Hotel, value: 4 };
        for (const c of [red1, red2, wild]) {
          player.hand = player.hand.filter((h) => h.id !== c.id);
        }
        player.properties.push({
          color: PropertyColor.Red,
          cards: [red1, red2, wild],
          house,
          hotel,
        });
        let spare: Card | null = null;
        if (withSpare) {
          spare = givePlayerCard(player, makeProperty(PropertyColor.Red));
          player.hand = player.hand.filter((h) => h.id !== spare!.id);
          player.properties.push({
            color: PropertyColor.Red,
            cards: [spare],
            house: null,
            hotel: null,
          });
        }
        player.bank = [];
        return { state, engine, player, wild, spare, house, hotel };
      }

      it("keeps the house and hotel when a spare card of that colour takes its place", () => {
        const { state, engine, player, wild, spare, house, hotel } =
          builtRedSet(true);

        engine.rearrangeProperty(state, player.id, wild.id, PropertyColor.DarkBlue);

        const reds = player.properties.filter((s) => s.color === PropertyColor.Red);
        expect(reds).toHaveLength(1);
        expect(reds[0]!.cards).toHaveLength(3);
        expect(reds[0]!.cards.some((c) => c.id === spare!.id)).toBe(true);
        expect(reds[0]!.house?.id).toBe(house.id);
        expect(reds[0]!.hotel?.id).toBe(hotel.id);
        expect(player.bank.some((c) => c.id === house.id || c.id === hotel.id)).toBe(false);
        const blue = player.properties.find((s) => s.color === PropertyColor.DarkBlue);
        expect(blue?.cards.map((c) => c.id)).toEqual([wild.id]);
      });

      it("still banks the house and hotel when nothing can take its place", () => {
        const { state, engine, player, wild, house, hotel } = builtRedSet(false);

        engine.rearrangeProperty(state, player.id, wild.id, PropertyColor.DarkBlue);

        const reds = player.properties.filter((s) => s.color === PropertyColor.Red);
        expect(reds).toHaveLength(1);
        expect(reds[0]!.cards).toHaveLength(2);
        expect(reds[0]!.house).toBeNull();
        expect(reds[0]!.hotel).toBeNull();
        expect(player.bank.map((c) => c.id).sort()).toEqual([hotel.id, house.id].sort());
      });
    });

    it("card cannot be used for invalid color", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      const wildcard = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Brown, PropertyColor.LightBlue]),
      );
      engine.playCardToProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Brown,
      );

      expect(() =>
        engine.rearrangeProperty(
          state,
          player.id,
          wildcard.id,
          PropertyColor.Green,
        ),
      ).toThrow("Card cannot be used for that color");
    });

    it("rainbow set blocked when wildcardFlipCountsAsMove is true", () => {
      const { state, engine } = startTestGame(2);
      state.settings.wildcardFlipCountsAsMove = true;
      const player = currentPlayer(state);

      const wildcard = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Brown, PropertyColor.LightBlue]),
      );
      engine.playCardToProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Brown,
      );

      expect(() =>
        engine.rearrangeProperty(
          state,
          player.id,
          wildcard.id,
          PropertyColor.Unassigned,
        ),
      ).toThrow(
        "Rainbow sets are disabled when wildcard flips count as moves",
      );
    });

    it("moving from Unassigned does NOT cost a move", () => {
      const { state, engine } = startTestGame(2);
      state.settings.wildcardFlipCountsAsMove = true;
      const player = currentPlayer(state);

      // Place a multi-color wildcard in unassigned (needs wildcardFlipCountsAsMove=false temporarily)
      state.settings.wildcardFlipCountsAsMove = false;
      const wildcard = givePlayerCard(
        player,
        makeWildcard(
          Object.values(PropertyColor).filter(
            (c) => c !== PropertyColor.Unassigned,
          ),
        ),
      );
      engine.playCardToProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Unassigned,
      );

      // Turn on the setting
      state.settings.wildcardFlipCountsAsMove = true;
      const playsBefore = state.turn!.cardsPlayed;

      engine.rearrangeProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Brown,
      );

      // Moving from Unassigned should NOT cost a move
      expect(state.turn!.cardsPlayed).toBe(playsBefore);
    });

    it("moving between colors costs a move when wildcardFlipCountsAsMove is true", () => {
      const { state, engine } = startTestGame(2);
      state.settings.wildcardFlipCountsAsMove = true;
      const player = currentPlayer(state);

      const wildcard = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Brown, PropertyColor.LightBlue]),
      );
      engine.playCardToProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Brown,
      );

      const playsBefore = state.turn!.cardsPlayed;

      engine.rearrangeProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.LightBlue,
      );

      expect(state.turn!.cardsPlayed).toBe(playsBefore + 1);
    });

    it("card stays on table when validation fails", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      const wildcard = givePlayerCard(
        player,
        makeWildcard([PropertyColor.Brown, PropertyColor.LightBlue]),
      );
      engine.playCardToProperty(
        state,
        player.id,
        wildcard.id,
        PropertyColor.Brown,
      );

      expect(() =>
        engine.rearrangeProperty(
          state,
          player.id,
          wildcard.id,
          PropertyColor.Green,
        ),
      ).toThrow("Card cannot be used for that color");

      // Card should still be in Brown set
      const set = player.properties.find(
        (s) => s.color === PropertyColor.Brown,
      );
      expect(set).toBeDefined();
      expect(set!.cards.some((c) => c.id === wildcard.id)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Moving buildings
  // -------------------------------------------------------------------------
  describe("Moving buildings", () => {
    let seq = 0;

    /**
     * A complete set of `color`, optionally topped with a house (3M) and a
     * hotel (4M). The returned set is the live object on the player.
     */
    function placeCompleteSet(
      player: Player,
      color: PropertyColor,
      opts: { house?: boolean; hotel?: boolean } = {},
    ): PropertySet {
      const n = ++seq;
      const cards: Card[] = [];
      for (let i = 0; i < SET_SIZE[color]; i++) {
        cards.push({
          id: `mb_${n}_${color}_${i}`,
          type: CardType.Property,
          value: 1,
          colors: [color],
        });
      }
      const set: PropertySet = {
        color,
        cards,
        house: opts.house
          ? { id: `mb_${n}_house`, type: CardType.House, value: 3 }
          : null,
        hotel: opts.hotel
          ? { id: `mb_${n}_hotel`, type: CardType.Hotel, value: 4 }
          : null,
      };
      player.properties.push(set);
      return set;
    }

    const toSet = (color: PropertyColor): BuildingDestination => ({
      kind: "set",
      color,
    });
    const toBank: BuildingDestination = { kind: "bank" };
    const NO_BUILDINGS_HERE =
      "Houses and hotels cannot go on Railroad, Utility or rainbow sets";

    it("moves a lone house to another complete set", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, { house: true });
      const to = placeCompleteSet(player, PropertyColor.Green);
      const house = from.house!;

      engine.moveBuilding(
        state,
        player.id,
        house.id,
        toSet(PropertyColor.Green),
      );

      expect(from.house).toBeNull();
      expect(from.hotel).toBeNull();
      expect(to.house).toBe(house);
      expect(to.hotel).toBeNull();
      expect(player.bank).toHaveLength(0);
    });

    it("moves a hotel together with its house", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, {
        house: true,
        hotel: true,
      });
      const to = placeCompleteSet(player, PropertyColor.Green);
      const { house, hotel } = from;

      engine.moveBuilding(
        state,
        player.id,
        hotel!.id,
        toSet(PropertyColor.Green),
      );

      expect(from.house).toBeNull();
      expect(from.hotel).toBeNull();
      expect(to.house).toBe(house!);
      expect(to.hotel).toBe(hotel!);
    });

    it("dragging the house of a house+hotel stack moves both", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, {
        house: true,
        hotel: true,
      });
      const to = placeCompleteSet(player, PropertyColor.Green);
      const { house, hotel } = from;

      engine.moveBuilding(
        state,
        player.id,
        house!.id,
        toSet(PropertyColor.Green),
      );

      expect(from.house).toBeNull();
      expect(from.hotel).toBeNull();
      expect(to.house).toBe(house!);
      expect(to.hotel).toBe(hotel!);
    });

    it("moving a stack to the bank banks both cards", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, {
        house: true,
        hotel: true,
      });
      const { house, hotel } = from;

      engine.moveBuilding(state, player.id, house!.id, toBank);

      expect(from.house).toBeNull();
      expect(from.hotel).toBeNull();
      expect(player.bank).toHaveLength(2);
      expect(player.bank).toContain(house!);
      expect(player.bank).toContain(hotel!);
      expect(from.cards).toHaveLength(SET_SIZE[PropertyColor.Red]);
    });

    it("moves a lone hotel when requireHouseBeforeHotel is off", () => {
      const { state, engine } = startTestGame(2);
      state.settings.requireHouseBeforeHotel = false;
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, { hotel: true });
      const to = placeCompleteSet(player, PropertyColor.Green);
      const hotel = from.hotel!;

      engine.moveBuilding(
        state,
        player.id,
        hotel.id,
        toSet(PropertyColor.Green),
      );

      expect(from.hotel).toBeNull();
      expect(to.hotel).toBe(hotel);
      expect(to.house).toBeNull();
    });

    it("moves a lone hotel onto a set that has a house", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, { hotel: true });
      const to = placeCompleteSet(player, PropertyColor.Green, { house: true });
      const hotel = from.hotel!;
      const house = to.house!;

      engine.moveBuilding(
        state,
        player.id,
        hotel.id,
        toSet(PropertyColor.Green),
      );

      expect(from.hotel).toBeNull();
      expect(to.house).toBe(house);
      expect(to.hotel).toBe(hotel);
    });

    it("banks a lone hotel", () => {
      const { state, engine } = startTestGame(2);
      state.settings.requireHouseBeforeHotel = false;
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, { hotel: true });
      const hotel = from.hotel!;

      engine.moveBuilding(state, player.id, hotel.id, toBank);

      expect(from.hotel).toBeNull();
      expect(from.house).toBeNull();
      expect(player.bank).toEqual([hotel]);
    });

    type Arranged = {
      actorId?: string;
      cardId: string;
      to: BuildingDestination;
      message: string;
    };
    type Ctx = {
      state: GameState;
      engine: GameEngine;
      player: Player;
      other: Player;
    };
    const rejections: Array<[string, (ctx: Ctx) => Arranged]> = [
      [
        "a target set that is incomplete",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          player.properties.push({
            color: PropertyColor.Green,
            cards: [
              {
                id: "mb_partial_green",
                type: CardType.Property,
                value: 4,
                colors: [PropertyColor.Green],
              },
            ],
            house: null,
            hotel: null,
          });
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Green),
            message: "Set is not complete",
          };
        },
      ],
      [
        "a Railroad target",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Railroad);
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Railroad),
            message: NO_BUILDINGS_HERE,
          };
        },
      ],
      [
        "a Utility target",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Utility);
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Utility),
            message: NO_BUILDINGS_HERE,
          };
        },
      ],
      [
        "a rainbow (unassigned) target",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Unassigned),
            message: NO_BUILDINGS_HERE,
          };
        },
      ],
      [
        "a target that already has a house",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Green, { house: true });
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Green),
            message: "Set already has a house",
          };
        },
      ],
      [
        "a target that already has a hotel",
        ({ state, player }) => {
          state.settings.requireHouseBeforeHotel = false;
          const from = placeCompleteSet(player, PropertyColor.Red, {
            hotel: true,
          });
          placeCompleteSet(player, PropertyColor.Green, { hotel: true });
          return {
            cardId: from.hotel!.id,
            to: toSet(PropertyColor.Green),
            message: "Set already has a hotel",
          };
        },
      ],
      [
        "the same set",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Red),
            message: "Already on that set",
          };
        },
      ],
      [
        "an unknown card id",
        ({ player }) => {
          placeCompleteSet(player, PropertyColor.Red, { house: true });
          placeCompleteSet(player, PropertyColor.Green);
          return {
            cardId: "mb_no_such_card",
            to: toSet(PropertyColor.Green),
            message: "Card is not a house or hotel on your table",
          };
        },
      ],
      [
        "a property card",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Green);
          return {
            cardId: from.cards[0]!.id,
            to: toSet(PropertyColor.Green),
            message: "Card is not a house or hotel on your table",
          };
        },
      ],
      [
        "a destination that is neither a set nor the bank",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          return {
            cardId: from.house!.id,
            to: { kind: "discard" } as unknown as BuildingDestination,
            message: "Invalid destination",
          };
        },
      ],
      [
        "a player who is not on turn",
        ({ player, other }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Green);
          return {
            actorId: other.id,
            cardId: from.house!.id,
            to: toSet(PropertyColor.Green),
            message: "Not your turn",
          };
        },
      ],
      [
        "a pending action",
        ({ state, engine, player, other }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Green);
          const dc = givePlayerCard(
            player,
            makeAction(CardType.DebtCollector, 3),
          );
          engine.playActionCard(state, player.id, {
            action: "debtCollector",
            cardId: dc.id,
            targetPlayerId: other.id,
          });
          expect(state.turn!.pendingAction).not.toBeNull();
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Green),
            message: "Must resolve pending action first",
          };
        },
      ],
      [
        "a turn paused for a wildcard assignment",
        ({ state, player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Green);
          state.turn!.phase = TurnPhase.ActionPending;
          return {
            cardId: from.house!.id,
            to: toSet(PropertyColor.Green),
            message: "Must resolve pending action first",
          };
        },
      ],
      [
        "a hotel-only stack onto a set with no house while a house is required",
        ({ state, player }) => {
          expect(state.settings.requireHouseBeforeHotel).toBe(true);
          const from = placeCompleteSet(player, PropertyColor.Red, {
            hotel: true,
          });
          placeCompleteSet(player, PropertyColor.Green);
          return {
            cardId: from.hotel!.id,
            to: toSet(PropertyColor.Green),
            message: "Must have a house before placing a hotel",
          };
        },
      ],
      // The message comes off the wire, so the payload can be missing fields.
      // A missing card id must not match a set that simply has no house.
      [
        "a missing card id",
        ({ player }) => {
          placeCompleteSet(player, PropertyColor.Red);
          placeCompleteSet(player, PropertyColor.Green);
          return {
            cardId: undefined as unknown as string,
            to: toSet(PropertyColor.Green),
            message: "Card is not a house or hotel on your table",
          };
        },
      ],
      [
        "a card id that is not a string",
        ({ player }) => {
          placeCompleteSet(player, PropertyColor.Red, { house: true });
          placeCompleteSet(player, PropertyColor.Green);
          return {
            cardId: 42 as unknown as string,
            to: toSet(PropertyColor.Green),
            message: "Card is not a house or hotel on your table",
          };
        },
      ],
      [
        "a missing destination",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          return {
            cardId: from.house!.id,
            to: undefined as unknown as BuildingDestination,
            message: "Invalid destination",
          };
        },
      ],
      [
        "a null destination",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          return {
            cardId: from.house!.id,
            to: null as unknown as BuildingDestination,
            message: "Invalid destination",
          };
        },
      ],
      [
        "a destination that is not an object",
        ({ player }) => {
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          return {
            cardId: from.house!.id,
            to: "bank" as unknown as BuildingDestination,
            message: "Invalid destination",
          };
        },
      ],
    ];

    it.each(rejections)(
      "rejects %s and leaves state unchanged",
      (_name, arrange) => {
        const { state, engine, players } = startTestGame(2);
        const player = currentPlayer(state);
        const other = players.find((p) => p.id !== player.id)!;
        const { actorId, cardId, to, message } = arrange({
          state,
          engine,
          player,
          other,
        });
        const before = structuredClone(state);

        expect(() =>
          engine.moveBuilding(state, actorId ?? player.id, cardId, to),
        ).toThrow(message);

        expect(state).toEqual(before);
      },
    );

    // -- What a move costs --------------------------------------------------
    // One move per card moved: a lone house or a lone hotel is 1, a house and
    // hotel together are 2. Always: wildcardFlipCountsAsMove is for wildcard
    // flips and has no say here.
    describe("what a move costs", () => {
      const settingValues = [false, true];

      it.each(settingValues)(
        "a lone house costs 1 move (flips count as moves: %p)",
        (flips) => {
          const { state, engine } = startTestGame(2);
          state.settings.wildcardFlipCountsAsMove = flips;
          const player = currentPlayer(state);
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          const to = placeCompleteSet(player, PropertyColor.Green);
          const house = from.house!;

          engine.moveBuilding(
            state,
            player.id,
            house.id,
            toSet(PropertyColor.Green),
          );

          expect(to.house).toBe(house);
          expect(state.turn!.cardsPlayed).toBe(1);
          expect(state.turn!.playerId).toBe(player.id);
        },
      );

      it.each(settingValues)(
        "a lone hotel costs 1 move (flips count as moves: %p)",
        (flips) => {
          const { state, engine } = startTestGame(2);
          state.settings.wildcardFlipCountsAsMove = flips;
          state.settings.requireHouseBeforeHotel = false;
          const player = currentPlayer(state);
          const from = placeCompleteSet(player, PropertyColor.Red, {
            hotel: true,
          });
          placeCompleteSet(player, PropertyColor.Green);

          engine.moveBuilding(state, player.id, from.hotel!.id, toBank);

          expect(player.bank).toHaveLength(1);
          expect(state.turn!.cardsPlayed).toBe(1);
        },
      );

      it.each(settingValues)(
        "a house and hotel moved to another set cost 2 moves (flips count as moves: %p)",
        (flips) => {
          const { state, engine } = startTestGame(2);
          state.settings.wildcardFlipCountsAsMove = flips;
          const player = currentPlayer(state);
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
            hotel: true,
          });
          const to = placeCompleteSet(player, PropertyColor.Green);
          const { house, hotel } = from;

          engine.moveBuilding(
            state,
            player.id,
            house!.id,
            toSet(PropertyColor.Green),
          );

          expect(to.house).toBe(house!);
          expect(to.hotel).toBe(hotel!);
          expect(state.turn!.cardsPlayed).toBe(2);
        },
      );

      it.each(settingValues)(
        "a house and hotel moved to the bank cost 2 moves (flips count as moves: %p)",
        (flips) => {
          const { state, engine } = startTestGame(2);
          state.settings.wildcardFlipCountsAsMove = flips;
          const player = currentPlayer(state);
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
            hotel: true,
          });

          engine.moveBuilding(state, player.id, from.hotel!.id, toBank);

          expect(player.bank).toHaveLength(2);
          expect(state.turn!.cardsPlayed).toBe(2);
        },
      );

      it("takes the moves it costs from what the turn already used", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
          hotel: true,
        });
        placeCompleteSet(player, PropertyColor.Green);
        const cash = givePlayerCard(player, makeMoney(1));
        engine.playCardToBank(state, player.id, cash.id);
        expect(state.turn!.cardsPlayed).toBe(1);

        // 1 played + 2 for the stack = 3 of 3: allowed, and it ends the turn.
        engine.moveBuilding(
          state,
          player.id,
          from.house!.id,
          toSet(PropertyColor.Green),
        );

        expect(state.turn!.playerId).not.toBe(player.id);
      });

      it("refuses a stack that needs 2 moves when only 1 is left, and loses nothing", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
          hotel: true,
        });
        placeCompleteSet(player, PropertyColor.Green);
        state.turn!.cardsPlayed = state.settings.movesPerTurn - 1;
        const before = structuredClone(state);

        expect(() =>
          engine.moveBuilding(
            state,
            player.id,
            from.house!.id,
            toSet(PropertyColor.Green),
          ),
        ).toThrow(
          "Moving a house and a hotel together takes 2 moves and you have 1 left",
        );
        expect(() =>
          engine.moveBuilding(state, player.id, from.hotel!.id, toBank),
        ).toThrow("takes 2 moves");

        expect(state).toEqual(before);
        expect(from.house).not.toBeNull();
        expect(from.hotel).not.toBeNull();
        expect(player.bank).toHaveLength(0);
      });

      it("a lone building still moves when 1 move is left", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
        });
        const to = placeCompleteSet(player, PropertyColor.Green);
        state.turn!.cardsPlayed = state.settings.movesPerTurn - 1;

        engine.moveBuilding(
          state,
          player.id,
          from.house!.id,
          toSet(PropertyColor.Green),
        );

        expect(to.house).not.toBeNull();
      });

      it("a stack can never move when the room allows 1 move a turn", () => {
        const { state, engine } = startTestGame(2);
        state.settings.movesPerTurn = 1;
        const player = currentPlayer(state);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
          hotel: true,
        });
        const before = structuredClone(state);

        expect(() =>
          engine.moveBuilding(state, player.id, from.house!.id, toBank),
        ).toThrow("takes 2 moves and you have 1 left");

        expect(state).toEqual(before);
      });

      it.each(settingValues)(
        "with no moves left the move is rejected (flips count as moves: %p)",
        (flips) => {
          const { state, engine } = startTestGame(2);
          state.settings.wildcardFlipCountsAsMove = flips;
          const player = currentPlayer(state);
          const from = placeCompleteSet(player, PropertyColor.Red, {
            house: true,
          });
          placeCompleteSet(player, PropertyColor.Green);
          state.turn!.cardsPlayed = state.settings.movesPerTurn;
          const before = structuredClone(state);

          expect(() =>
            engine.moveBuilding(
              state,
              player.id,
              from.house!.id,
              toSet(PropertyColor.Green),
            ),
          ).toThrow("Already played maximum cards this turn");

          expect(state).toEqual(before);
        },
      );

      it("passes the turn on when the move was the last play", () => {
        const { state, engine } = startTestGame(2);
        state.settings.movesPerTurn = 1;
        const player = currentPlayer(state);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
        });
        const to = placeCompleteSet(player, PropertyColor.Green);
        const house = from.house!;

        engine.moveBuilding(
          state,
          player.id,
          house.id,
          toSet(PropertyColor.Green),
        );

        expect(to.house).toBe(house);
        expect(state.turn!.playerId).not.toBe(player.id);
      });

      it("a move that was refused for another reason costs nothing", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
        });
        placeCompleteSet(player, PropertyColor.Railroad);

        expect(() =>
          engine.moveBuilding(
            state,
            player.id,
            from.house!.id,
            toSet(PropertyColor.Railroad),
          ),
        ).toThrow(NO_BUILDINGS_HERE);

        expect(state.turn!.cardsPlayed).toBe(0);
      });

      it("wildcard flips keep their own rule: free unless the setting says otherwise", () => {
        const flip = (flips: boolean) => {
          const { state, engine } = startTestGame(2);
          state.settings.wildcardFlipCountsAsMove = flips;
          const player = currentPlayer(state);
          const wild = {
            id: "mb_flip_wild",
            type: CardType.PropertyWildcard,
            value: 0,
            colors: [PropertyColor.Red, PropertyColor.Yellow],
          } as Card;
          player.properties.push({
            color: PropertyColor.Red,
            cards: [wild],
            house: null,
            hotel: null,
          });
          engine.rearrangeProperty(
            state,
            player.id,
            wild.id,
            PropertyColor.Yellow,
          );
          return state.turn!.cardsPlayed;
        };

        expect(flip(false)).toBe(0);
        expect(flip(true)).toBe(1);
      });

      it("the second copy of a move that went through costs nothing and changes nothing", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
        });
        placeCompleteSet(player, PropertyColor.Green);
        const house = from.house!;
        engine.moveBuilding(state, player.id, house.id, toBank);
        const afterFirst = structuredClone(state);

        expect(() =>
          engine.moveBuilding(state, player.id, house.id, toBank),
        ).toThrow(StaleRequestError);

        expect(state).toEqual(afterFirst);
        expect(state.turn!.cardsPlayed).toBe(1);
      });
    });

    it("picks the first eligible set when the player owns two complete sets of the color", () => {
      const { state, engine } = startTestGame(2);
      expect(state.settings.allowDuplicateSets).toBe(true);
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, { house: true });
      const first = placeCompleteSet(player, PropertyColor.Green);
      const second = placeCompleteSet(player, PropertyColor.Green);
      const house = from.house!;

      engine.moveBuilding(
        state,
        player.id,
        house.id,
        toSet(PropertyColor.Green),
      );

      expect(first.house).toBe(house);
      expect(second.house).toBeNull();
    });

    it("skips same-color sets that are incomplete or cannot take the stack", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const from = placeCompleteSet(player, PropertyColor.Red, { house: true });
      player.properties.push({
        color: PropertyColor.Green,
        cards: [
          {
            id: "mb_skip_partial",
            type: CardType.Property,
            value: 4,
            colors: [PropertyColor.Green],
          },
        ],
        house: null,
        hotel: null,
      });
      const hasHouse = placeCompleteSet(player, PropertyColor.Green, {
        house: true,
      });
      const free = placeCompleteSet(player, PropertyColor.Green);
      const house = from.house!;

      engine.moveBuilding(
        state,
        player.id,
        house.id,
        toSet(PropertyColor.Green),
      );

      expect(free.house).toBe(house);
      expect(hasHouse.house).not.toBe(house);
    });

    // The money goal is a second requirement on top of the sets, so every
    // winning move here starts from a player who already holds three complete
    // sets and is only short of the bank.
    describe("with a money goal", () => {
      /** Brown and Dark Blue complete, plus a Red set carrying `opts`. */
      function threeSets(
        player: Player,
        opts: { house?: boolean; hotel?: boolean },
      ): PropertySet {
        placeCompleteSet(player, PropertyColor.Brown);
        placeCompleteSet(player, PropertyColor.DarkBlue);
        return placeCompleteSet(player, PropertyColor.Red, opts);
      }

      it("banking a stack that lifts the bank to the goal wins when the sets are complete", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 11;
        const player = currentPlayer(state);
        player.bank.push({ id: "mb_bank_4", type: CardType.Money, value: 4 });
        const from = threeSets(player, { house: true, hotel: true });

        // The whole stack travels together: 4M + 3M house + 4M hotel = 11M.
        engine.moveBuilding(state, player.id, from.hotel!.id, toBank);

        expect(player.bank.reduce((n, c) => n + c.value, 0)).toBe(11);
        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });

      it("banking a stack that leaves the bank one short of the goal plays on", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 12;
        const player = currentPlayer(state);
        player.bank.push({ id: "mb_bank_4", type: CardType.Money, value: 4 });
        const from = threeSets(player, { house: true, hotel: true });

        engine.moveBuilding(state, player.id, from.hotel!.id, toBank);

        expect(player.bank.reduce((n, c) => n + c.value, 0)).toBe(11);
        expect(player.properties.filter((s) => isSetComplete(s))).toHaveLength(
          3,
        );
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("banking a stack that reaches the goal does not win without enough sets", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        player.bank.push({ id: "mb_bank_4", type: CardType.Money, value: 4 });
        // Two complete sets, one short of the three that are needed.
        placeCompleteSet(player, PropertyColor.Brown);
        const from = placeCompleteSet(player, PropertyColor.Red, {
          house: true,
          hotel: true,
        });

        engine.moveBuilding(state, player.id, from.hotel!.id, toBank);

        expect(player.bank.reduce((n, c) => n + c.value, 0)).toBe(11);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("does not pass the turn on after a winning move that cost a play", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 11;
        // The stack costs both of the turn's moves; a win must not hand on the turn.
        state.settings.movesPerTurn = 2;
        const player = currentPlayer(state);
        player.bank.push({ id: "mb_bank_4", type: CardType.Money, value: 4 });
        const from = threeSets(player, { house: true, hotel: true });

        engine.moveBuilding(state, player.id, from.house!.id, toBank);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
        expect(state.turn!.playerId).toBe(player.id);
      });

      it("banking a stack that stays short of the goal plays on", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        player.bank.push({ id: "mb_bank_4", type: CardType.Money, value: 4 });
        const from = threeSets(player, { house: true });

        engine.moveBuilding(state, player.id, from.house!.id, toBank);

        expect(player.bank.reduce((n, c) => n + c.value, 0)).toBe(7);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("still passes the turn on after a move that cost a play but did not win", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 30;
        state.settings.wildcardFlipCountsAsMove = true;
        state.settings.movesPerTurn = 1;
        const player = currentPlayer(state);
        const from = threeSets(player, { house: true });

        engine.moveBuilding(state, player.id, from.house!.id, toBank);

        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.turn!.playerId).not.toBe(player.id);
      });
    });
  });

  // -------------------------------------------------------------------------
  // 20. Return to lobby
  // -------------------------------------------------------------------------
  describe("Return to lobby", () => {
    it("resets phase to Waiting", () => {
      const { state, engine } = startTestGame(2);
      expect(state.phase).toBe(GamePhase.Playing);
      engine.returnToLobby(state);
      expect(state.phase).toBe(GamePhase.Waiting);
    });

    it("clears deck, discard, turn, winner", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      // Set up some game state
      state.winner = player.id;
      state.discardPile.push({
        id: "dp1",
        type: CardType.Money,
        value: 1,
      });

      engine.returnToLobby(state);

      expect(state.deck).toHaveLength(0);
      expect(state.discardPile).toHaveLength(0);
      expect(state.turn).toBeNull();
      expect(state.winner).toBeNull();
    });

    it("resets all player state", () => {
      const { state, engine, players } = startTestGame(2);
      const player = players[0]!;

      // Give player assets
      player.bank.push({ id: "m_lobby", type: CardType.Money, value: 5 });
      giveCompleteSet(player, PropertyColor.Brown);
      player.connected = false;

      engine.returnToLobby(state);

      for (const p of state.players) {
        expect(p.hand).toHaveLength(0);
        expect(p.bank).toHaveLength(0);
        expect(p.properties).toHaveLength(0);
        expect(p.connected).toBe(true);
      }
    });

    describe("a player who resigned but is still at the table", () => {
      function resignedGame() {
        const { state, engine, players } = startTestGame(2);
        const [resigner, other] = [players[0]!, players[1]!];
        engine.resignPlayer(state, resigner.id);
        expect(state.phase).toBe(GamePhase.Finished);
        expect(resigner.connected).toBe(false);
        return { state, engine, resigner, other };
      }

      it("stays in the lobby when their screen is still open", () => {
        const { state, engine, resigner, other } = resignedGame();

        engine.returnToLobby(state, new Set([resigner.id, other.id]));

        expect(state.phase).toBe(GamePhase.Waiting);
        expect(state.players.map((p) => p.id)).toEqual([resigner.id, other.id]);
        expect(state.players.every((p) => p.connected)).toBe(true);
      });

      it("is dropped when they are not present", () => {
        const { state, engine, resigner, other } = resignedGame();

        engine.returnToLobby(state, new Set([other.id]));

        expect(state.players.map((p) => p.id)).toEqual([other.id]);
        expect(resigner.connected).toBe(false);
      });

      it("is dealt back in by a rematch", () => {
        const { state, engine, resigner, other } = resignedGame();

        engine.rematchGame(state, new Set([resigner.id, other.id]));

        expect(state.phase).toBe(GamePhase.Playing);
        expect(resigner.connected).toBe(true);
        expect(resigner.hand.length).toBeGreaterThanOrEqual(5);
        expect(state.turn).not.toBeNull();
      });

      it("is not touched by a presence list outside a finished game", () => {
        const { state, engine, players } = startTestGame(3);
        const gone = players[2]!;
        gone.connected = false;

        engine.returnToLobby(state, new Set(players.map((p) => p.id)));

        // Only a finished game's end screen reseats people.
        expect(state.players.map((p) => p.id)).not.toContain(gone.id);
      });
    });
  });

  // -------------------------------------------------------------------------
  // 21. Hotel without house requirement
  // -------------------------------------------------------------------------
  describe("Hotel without house requirement", () => {
    it("hotel can be placed on complete set without house when setting is off", () => {
      const { state, engine } = startTestGame(2);
      state.settings.requireHouseBeforeHotel = false;
      const player = currentPlayer(state);
      giveCompleteSet(player, PropertyColor.Red);

      const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
      engine.playActionCard(state, player.id, {
        action: "hotel",
        cardId: hotel.id,
        setColor: PropertyColor.Red,
      });

      const set = player.properties.find(
        (s) => s.color === PropertyColor.Red,
      )!;
      expect(set.hotel).not.toBeNull();
      expect(set.hotel!.id).toBe(hotel.id);
      expect(set.house).toBeNull();
    });

    it("hotel still can't go on Railroad/Utility", () => {
      const { state, engine } = startTestGame(2);
      state.settings.requireHouseBeforeHotel = false;
      const player = currentPlayer(state);
      giveCompleteSet(player, PropertyColor.Railroad);

      const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "hotel",
          cardId: hotel.id,
          setColor: PropertyColor.Railroad,
        }),
      ).toThrow("Cannot place hotels on Railroad or Utility");
    });

    it("hotel still can't be placed twice", () => {
      const { state, engine } = startTestGame(2);
      state.settings.requireHouseBeforeHotel = false;
      const player = currentPlayer(state);
      giveCompleteSet(player, PropertyColor.Orange);

      const set = player.properties.find(
        (s) => s.color === PropertyColor.Orange,
      )!;
      set.hotel = { id: "existing_hotel_2", type: CardType.Hotel, value: 4 };

      const hotel = givePlayerCard(player, makeAction(CardType.Hotel, 4));
      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "hotel",
          cardId: hotel.id,
          setColor: PropertyColor.Orange,
        }),
      ).toThrow("Set already has a hotel");
    });
  });

  // -------------------------------------------------------------------------
  // 22. Custom setsToWin
  // -------------------------------------------------------------------------
  describe("Custom setsToWin", () => {
    it("win requires exactly setsToWin complete sets", () => {
      const { state, engine } = startTestGame(2);
      state.settings.setsToWin = 4;
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      giveCompleteSet(player, PropertyColor.Utility);

      // Play a card to trigger win check (3 sets, need 4)
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.LightBlue, 1),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.LightBlue,
      );

      expect(state.phase).toBe(GamePhase.Playing);
    });

    it("2 complete sets doesn't win when setsToWin=3", () => {
      const { state, engine } = startTestGame(2);
      state.settings.setsToWin = 3;
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);

      // Complete second set via play
      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u1_3s",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Utility,
      );

      expect(state.phase).toBe(GamePhase.Playing);
    });

    it("2 complete sets DOES win when setsToWin=2", () => {
      const { state, engine } = startTestGame(2);
      state.settings.setsToWin = 2;
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);

      player.properties.push({
        color: PropertyColor.DarkBlue,
        cards: [
          {
            id: "db1_2s",
            type: CardType.Property,
            value: 4,
            colors: [PropertyColor.DarkBlue],
          },
        ],
        house: null,
        hotel: null,
      });
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.DarkBlue, 4),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.DarkBlue,
      );

      expect(state.phase).toBe(GamePhase.Finished);
      expect(state.winner).toBe(player.id);
    });
  });

  // -------------------------------------------------------------------------
  // Money objective
  // -------------------------------------------------------------------------
  describe("Money objective", () => {
    // The money goal is a second requirement on top of the sets, not another
    // way to win: a player wins only when they hold setsToWin complete sets AND
    // (with a goal set) have at least that much in the bank. Whichever half
    // comes last ends the game, at that moment.
    function bankCard(player: Player, id: string, value: number): void {
      player.bank.push({ id, type: CardType.Money, value });
    }

    function bankTotalOf(player: Player): number {
      return player.bank.reduce((n, c) => n + c.value, 0);
    }

    function completeSetCount(player: Player): number {
      return player.properties.filter((s) => isSetComplete(s)).length;
    }

    const SET_COLORS = [
      PropertyColor.Brown,
      PropertyColor.DarkBlue,
      PropertyColor.Green,
      PropertyColor.LightBlue,
      PropertyColor.Pink,
    ];

    /** `n` complete sets, each a different colour, straight onto the table. */
    function giveSets(player: Player, n: number): void {
      for (const color of SET_COLORS.slice(0, n)) {
        giveCompleteSet(player, color);
      }
    }

    /** Two complete sets and one of the two Utilities: a card short of three. */
    function giveTwoSetsAndAHalf(player: Player): void {
      giveSets(player, 2);
      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u_half",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
    }

    /** The card that completes the third set of `giveTwoSetsAndAHalf`. */
    function playLastUtility(
      state: GameState,
      engine: GameEngine,
      player: Player,
    ): void {
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Utility,
      );
    }

    function bankMoney(
      state: GameState,
      engine: GameEngine,
      player: Player,
      value: number,
    ): void {
      const card = givePlayerCard(player, makeMoney(value));
      engine.playCardToBank(state, player.id, card.id);
    }

    describe("with the goal off", () => {
      it("is off by default: 57M in the bank does not end the game", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        expect(state.settings.moneyGoal).toBe(0);

        bankCard(player, "pile", 52);
        bankMoney(state, engine, player, 5);

        expect(bankTotalOf(player)).toBe(57);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("a fortune in the bank never ends a game below the sets target", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveSets(player, 2);

        bankCard(player, "pile", 150);
        bankMoney(state, engine, player, 10);

        expect(completeSetCount(player)).toBe(2);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("the third set wins on an empty bank, as it always did", () => {
        const { state, engine } = startTestGame(2);
        const player = currentPlayer(state);
        giveTwoSetsAndAHalf(player);
        expect(bankTotalOf(player)).toBe(0);

        playLastUtility(state, engine, player);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });
    });

    describe("sets complete, bank short of the goal", () => {
      it("completing the last set while short of the goal plays on", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveTwoSetsAndAHalf(player);
        bankCard(player, "pile", 9);

        playLastUtility(state, engine, player);

        expect(completeSetCount(player)).toBe(3);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("banking a card that stays short of the goal plays on", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveSets(player, 3);
        bankCard(player, "pile", 4);

        bankMoney(state, engine, player, 5);

        expect(bankTotalOf(player)).toBe(9);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("still passes the turn on when a bank falls short of the goal", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        state.settings.movesPerTurn = 1;
        const player = currentPlayer(state);
        giveSets(player, 3);

        bankMoney(state, engine, player, 9);

        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.turn?.playerId).not.toBe(player.id);
      });

      it("properties and hand cards do not count toward the goal", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);

        // Three complete sets worth 4M a card, and 20M of money still in hand.
        for (const color of SET_COLORS.slice(0, 3)) {
          giveCompleteSet(player, color, 4);
        }
        givePlayerCard(player, makeMoney(10));
        givePlayerCard(player, makeMoney(10));

        // 1M banked: only the bank counts, however much sits elsewhere.
        bankMoney(state, engine, player, 1);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();

        // 9M more makes exactly 10M in the bank.
        bankMoney(state, engine, player, 9);
        expect(bankTotalOf(player)).toBe(10);
        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });
    });

    describe("money completing last", () => {
      it("banking the missing money wins at exactly the goal, not a million before", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveSets(player, 3);
        bankCard(player, "pile", 4);

        bankMoney(state, engine, player, 5);
        expect(bankTotalOf(player)).toBe(9);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();

        bankMoney(state, engine, player, 1);
        expect(bankTotalOf(player)).toBe(10);
        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });

      it("banking a 10M card at a goal of 10 wins when the sets are complete", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveSets(player, 3);

        bankMoney(state, engine, player, 10);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });

      it("an action card banked for its value counts toward the goal", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveSets(player, 3);
        bankCard(player, "pile", 7);

        const card = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playCardToBank(state, player.id, card.id);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });

      it("does not pass the turn on after the winning bank", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        state.settings.movesPerTurn = 1;
        const player = currentPlayer(state);
        giveSets(player, 3);

        bankMoney(state, engine, player, 10);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.turn?.playerId).toBe(player.id);
      });

      it("a payment that lifts the receiver's bank to the goal makes them the winner", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;
        giveSets(player, 3);

        bankCard(player, "have", 6);
        bankCard(target, "owed", 5);

        const dc = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: target.id,
        });
        expect(state.phase).toBe(GamePhase.Playing);

        engine.respondPayWithCards(state, target.id, ["owed"]);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });

      it("a payment that leaves the receiver short of the goal does not end the game", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 12;
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;
        giveSets(player, 3);

        bankCard(player, "have", 6);
        bankCard(target, "owed", 5);

        const dc = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: target.id,
        });
        engine.respondPayWithCards(state, target.id, ["owed"]);

        expect(bankTotalOf(player)).toBe(11);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });
    });

    describe("bank at the goal, too few sets", () => {
      it("a bank that reaches the goal with no sets plays on", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);

        bankMoney(state, engine, player, 10);

        expect(bankTotalOf(player)).toBe(10);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("a huge bank with two sets plays on", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveSets(player, 2);
        bankCard(player, "pile", 100);

        bankMoney(state, engine, player, 10);

        expect(bankTotalOf(player)).toBe(110);
        expect(completeSetCount(player)).toBe(2);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("a payment that lifts the bank to the goal does not win without the sets", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        const target = state.players.find((p) => p.id !== player.id)!;
        giveSets(player, 2);

        bankCard(player, "have", 6);
        bankCard(target, "owed", 5);

        const dc = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: target.id,
        });
        engine.respondPayWithCards(state, target.id, ["owed"]);

        expect(bankTotalOf(player)).toBe(11);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("completing the last set afterwards wins", () => {
        const { state, engine } = startTestGame(2);
        state.settings.moneyGoal = 30;
        const player = currentPlayer(state);
        giveTwoSetsAndAHalf(player);
        bankCard(player, "pile", 50);

        // The bank is well past the goal, but two sets are not three.
        bankMoney(state, engine, player, 5);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();

        playLastUtility(state, engine, player);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });
    });

    describe("without duplicate sets", () => {
      /** Two Brown sets and a Dark Blue one: three complete, two colours. */
      function giveTwoBrownAndDarkBlue(player: Player): void {
        giveCompleteSet(player, PropertyColor.Brown);
        giveCompleteSet(player, PropertyColor.Brown);
        giveCompleteSet(player, PropertyColor.DarkBlue);
      }

      it("only distinct colours count toward the sets half, whatever the bank holds", () => {
        const { state, engine } = startTestGame(2);
        state.settings.allowDuplicateSets = false;
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveTwoBrownAndDarkBlue(player);

        bankMoney(state, engine, player, 20);

        expect(completeSetCount(player)).toBe(3);
        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("a third distinct colour then wins on the money already banked", () => {
        const { state, engine } = startTestGame(2);
        state.settings.allowDuplicateSets = false;
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveTwoBrownAndDarkBlue(player);
        player.properties.push({
          color: PropertyColor.Utility,
          cards: [
            {
              id: "u_half",
              type: CardType.Property,
              value: 2,
              colors: [PropertyColor.Utility],
            },
          ],
          house: null,
          hotel: null,
        });
        bankCard(player, "pile", 20);

        playLastUtility(state, engine, player);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });

      it("three distinct colours with the bank short of the goal play on", () => {
        const { state, engine } = startTestGame(2);
        state.settings.allowDuplicateSets = false;
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveSets(player, 3);
        bankCard(player, "pile", 4);

        bankMoney(state, engine, player, 5);

        expect(state.phase).toBe(GamePhase.Playing);
        expect(state.winner).toBeNull();
      });

      it("the same table wins on its duplicate sets when duplicates are allowed", () => {
        const { state, engine } = startTestGame(2);
        state.settings.allowDuplicateSets = true;
        state.settings.moneyGoal = 10;
        const player = currentPlayer(state);
        giveTwoBrownAndDarkBlue(player);

        bankMoney(state, engine, player, 20);

        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
      });
    });
  });

  // -------------------------------------------------------------------------
  // A game won on the turn's last play
  // -------------------------------------------------------------------------
  // The winning card is often the one that spends the turn's last play: a rent
  // or debt payment lands, a steal completes a set. The turn must stay with the
  // winner then — handing it on would draw cards for the loser in a game that
  // is already over, and leave them a live turn to act in. With a money goal
  // set, "the winning card" is whichever one completes the second half of the
  // win, the sets or the bank, and a play that completes only one half is no
  // win at all: that turn passes on as usual.
  describe("Winning on the last play of a turn", () => {
    function lastPlay(moneyGoal = 0) {
      const { state, engine } = startTestGame(2);
      expect(state.settings.movesPerTurn).toBe(3);
      state.settings.moneyGoal = moneyGoal;
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;
      // Two plays are already spent, so the next card is the turn's last.
      state.turn!.cardsPlayed = state.settings.movesPerTurn - 1;
      return { state, engine, player, target };
    }

    function bankCard(player: Player, id: string, value: number): void {
      player.bank.push({ id, type: CardType.Money, value });
    }

    /** Three complete sets: the sets half of a win is met, money may be short. */
    function threeSets(player: Player): void {
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      giveCompleteSet(player, PropertyColor.Green);
    }

    /** Two complete sets and half of a third, ready for one card to win. */
    function almostThreeSets(player: Player): void {
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      player.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u_have",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
    }

    function giveTargetUtility(target: Player): void {
      target.properties.push({
        color: PropertyColor.Utility,
        cards: [
          {
            id: "u_want",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Utility],
          },
        ],
        house: null,
        hotel: null,
      });
    }

    /** What must not move once the game is over: hands and the draw pile. */
    function snapshot(state: GameState) {
      return {
        hands: state.players.map((p) => p.hand.length),
        deck: state.deck.length,
      };
    }

    function expectWonWithTurnLeftAlone(
      state: GameState,
      winner: Player,
      before: ReturnType<typeof snapshot>,
    ): void {
      expect(state.phase).toBe(GamePhase.Finished);
      expect(state.winner).toBe(winner.id);
      expect(state.turn!.playerId).toBe(winner.id);
      expect(state.currentPlayerIndex).toBe(state.players.indexOf(winner));
      expect(snapshot(state)).toEqual(before);
    }

    it("a debt payment that reaches the money goal leaves the turn with the winner", () => {
      const { state, engine, player, target } = lastPlay(10);
      threeSets(player);
      bankCard(player, "have", 6);
      bankCard(target, "owed", 5);
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      const before = snapshot(state);

      engine.respondPayWithCards(state, target.id, ["owed"]);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a debt payment that reaches the money goal without the sets passes the turn on", () => {
      const { state, engine, player, target } = lastPlay(10);
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      bankCard(player, "have", 6);
      bankCard(target, "owed", 5);
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      const targetHand = target.hand.length;

      engine.respondPayWithCards(state, target.id, ["owed"]);

      expect(state.phase).toBe(GamePhase.Playing);
      expect(state.winner).toBeNull();
      expect(state.turn!.playerId).toBe(target.id);
      expect(target.hand).toHaveLength(
        targetHand + state.settings.drawCardsPerTurn,
      );
    });

    it("a rent payment that reaches the money goal leaves the turn with the winner", () => {
      const { state, engine, player, target } = lastPlay(10);
      bankCard(player, "have", 9);
      bankCard(target, "owed", 1);
      threeSets(player);
      const rent = givePlayerCard(player, makeRentWild());
      engine.playActionCard(state, player.id, {
        action: "rentWild",
        cardId: rent.id,
        color: PropertyColor.Brown,
        targetPlayerId: target.id,
      });
      expect(state.turn!.pendingAction!.amount).toBe(2);
      const before = snapshot(state);

      // 1M is all the target has on the table, so it settles the 2M rent.
      engine.respondPayWithCards(state, target.id, ["owed"]);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a debt payment that hands over the last property of a set leaves the turn with the winner", () => {
      const { state, engine, player, target } = lastPlay();
      almostThreeSets(player);
      giveTargetUtility(target);
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      const before = snapshot(state);

      engine.respondPayWithCards(state, target.id, ["u_want"]);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a Sly Deal that completes the third set leaves the turn with the winner", () => {
      const { state, engine, player, target } = lastPlay();
      almostThreeSets(player);
      giveTargetUtility(target);
      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "u_want",
      });
      const before = snapshot(state);

      engine.respondAcceptAction(state, target.id);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a Force Deal that completes the third set leaves the turn with the winner", () => {
      const { state, engine, player, target } = lastPlay();
      almostThreeSets(player);
      giveTargetUtility(target);
      player.properties.push({
        color: PropertyColor.Red,
        cards: [
          {
            id: "swap_away",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Red],
          },
        ],
        house: null,
        hotel: null,
      });
      const force = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "forceDeal",
        cardId: force.id,
        myCardId: "swap_away",
        targetPlayerId: target.id,
        targetCardId: "u_want",
      });
      const before = snapshot(state);

      engine.respondAcceptAction(state, target.id);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a Deal Breaker that takes the third set leaves the turn with the winner", () => {
      const { state, engine, player, target } = lastPlay();
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      giveCompleteSet(target, PropertyColor.Green);
      const db = givePlayerCard(player, makeAction(CardType.DealBreaker, 5));
      engine.playActionCard(state, player.id, {
        action: "dealBreaker",
        cardId: db.id,
        targetPlayerId: target.id,
        targetSetColor: PropertyColor.Green,
      });
      const before = snapshot(state);

      engine.respondAcceptAction(state, target.id);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    // With a money goal the steal is only half of the win. It ends the game
    // when the bank is already at the goal, and is just a good play when not.
    function giveSwapAwayRed(player: Player): void {
      player.properties.push({
        color: PropertyColor.Red,
        cards: [
          {
            id: "swap_away",
            type: CardType.Property,
            value: 2,
            colors: [PropertyColor.Red],
          },
        ],
        house: null,
        hotel: null,
      });
    }

    function expectPlaysOn(
      state: GameState,
      next: Player,
      handBefore: number,
    ): void {
      expect(state.phase).toBe(GamePhase.Playing);
      expect(state.winner).toBeNull();
      expect(state.turn!.playerId).toBe(next.id);
      expect(next.hand).toHaveLength(
        handBefore + state.settings.drawCardsPerTurn,
      );
    }

    it("a debt payment that hands over the last property of a set wins when the bank already meets the goal", () => {
      const { state, engine, player, target } = lastPlay(10);
      almostThreeSets(player);
      bankCard(player, "have", 10);
      giveTargetUtility(target);
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      const before = snapshot(state);

      engine.respondPayWithCards(state, target.id, ["u_want"]);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a Sly Deal that completes the third set wins when the bank already meets the goal", () => {
      const { state, engine, player, target } = lastPlay(10);
      almostThreeSets(player);
      bankCard(player, "have", 10);
      giveTargetUtility(target);
      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "u_want",
      });
      const before = snapshot(state);

      engine.respondAcceptAction(state, target.id);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a Sly Deal that completes the third set does not win while the bank is a million short", () => {
      const { state, engine, player, target } = lastPlay(10);
      almostThreeSets(player);
      bankCard(player, "have", 9);
      giveTargetUtility(target);
      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "u_want",
      });
      const targetHand = target.hand.length;

      engine.respondAcceptAction(state, target.id);

      expect(player.properties.filter((s) => isSetComplete(s))).toHaveLength(3);
      expectPlaysOn(state, target, targetHand);
    });

    it("a Force Deal that completes the third set wins when the bank already meets the goal", () => {
      const { state, engine, player, target } = lastPlay(10);
      almostThreeSets(player);
      giveSwapAwayRed(player);
      bankCard(player, "have", 10);
      giveTargetUtility(target);
      const force = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "forceDeal",
        cardId: force.id,
        myCardId: "swap_away",
        targetPlayerId: target.id,
        targetCardId: "u_want",
      });
      const before = snapshot(state);

      engine.respondAcceptAction(state, target.id);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a Force Deal that completes the third set does not win while the bank is a million short", () => {
      const { state, engine, player, target } = lastPlay(10);
      almostThreeSets(player);
      giveSwapAwayRed(player);
      bankCard(player, "have", 9);
      giveTargetUtility(target);
      const force = givePlayerCard(player, makeAction(CardType.ForceDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "forceDeal",
        cardId: force.id,
        myCardId: "swap_away",
        targetPlayerId: target.id,
        targetCardId: "u_want",
      });
      const targetHand = target.hand.length;

      engine.respondAcceptAction(state, target.id);

      expect(player.properties.filter((s) => isSetComplete(s))).toHaveLength(3);
      expectPlaysOn(state, target, targetHand);
    });

    it("a Deal Breaker that takes the third set wins when the bank already meets the goal", () => {
      const { state, engine, player, target } = lastPlay(10);
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      giveCompleteSet(target, PropertyColor.Green);
      bankCard(player, "have", 10);
      const db = givePlayerCard(player, makeAction(CardType.DealBreaker, 5));
      engine.playActionCard(state, player.id, {
        action: "dealBreaker",
        cardId: db.id,
        targetPlayerId: target.id,
        targetSetColor: PropertyColor.Green,
      });
      const before = snapshot(state);

      engine.respondAcceptAction(state, target.id);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a Deal Breaker that takes the third set does not win while the bank is a million short", () => {
      const { state, engine, player, target } = lastPlay(10);
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      giveCompleteSet(target, PropertyColor.Green);
      bankCard(player, "have", 9);
      const db = givePlayerCard(player, makeAction(CardType.DealBreaker, 5));
      engine.playActionCard(state, player.id, {
        action: "dealBreaker",
        cardId: db.id,
        targetPlayerId: target.id,
        targetSetColor: PropertyColor.Green,
      });
      const targetHand = target.hand.length;

      engine.respondAcceptAction(state, target.id);

      expect(player.properties.filter((s) => isSetComplete(s))).toHaveLength(3);
      expectPlaysOn(state, target, targetHand);
    });

    it("a property that completes the third set on the last play leaves the turn with the winner", () => {
      const { state, engine, player } = lastPlay();
      almostThreeSets(player);
      const card = givePlayerCard(
        player,
        makeProperty(PropertyColor.Utility, 2),
      );
      // The played card leaves the hand; nobody draws to replace it.
      const before = snapshot(state);
      before.hands[state.players.indexOf(player)]!--;

      engine.playCardToProperty(
        state,
        player.id,
        card.id,
        PropertyColor.Utility,
      );

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a wildcard flip that completes the third set on the last play leaves the turn with the winner", () => {
      const { state, engine, player } = lastPlay();
      state.settings.wildcardFlipCountsAsMove = true;
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      const wild: Card = {
        id: "flip_me",
        type: CardType.PropertyWildcard,
        value: 0,
        colors: [PropertyColor.Green, PropertyColor.LightBlue],
      };
      player.properties.push({
        color: PropertyColor.Green,
        cards: ["g1", "g2"].map((id) => ({
          id,
          type: CardType.Property,
          value: 2,
          colors: [PropertyColor.Green],
        })),
        house: null,
        hotel: null,
      });
      player.properties.push({
        color: PropertyColor.LightBlue,
        cards: [wild],
        house: null,
        hotel: null,
      });
      const before = snapshot(state);

      engine.rearrangeProperty(state, player.id, wild.id, PropertyColor.Green);

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("a stolen wildcard that completes the third set on the last play leaves the turn with the winner", () => {
      const { state, engine, player, target } = lastPlay();
      giveCompleteSet(player, PropertyColor.Brown);
      giveCompleteSet(player, PropertyColor.DarkBlue);
      player.properties.push({
        color: PropertyColor.Green,
        cards: ["g1", "g2"].map((id) => ({
          id,
          type: CardType.Property,
          value: 2,
          colors: [PropertyColor.Green],
        })),
        house: null,
        hotel: null,
      });
      target.properties.push({
        color: PropertyColor.LightBlue,
        cards: [
          {
            id: "stolen_wild",
            type: CardType.PropertyWildcard,
            value: 0,
            colors: [PropertyColor.Green, PropertyColor.LightBlue],
          },
        ],
        house: null,
        hotel: null,
      });
      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "stolen_wild",
      });
      engine.respondAcceptAction(state, target.id);
      expect(state.turn!.pendingWildcardAssignment?.cardId).toBe("stolen_wild");
      expect(state.phase).toBe(GamePhase.Playing);
      const before = snapshot(state);

      engine.assignReceivedWildcard(
        state,
        player.id,
        "stolen_wild",
        PropertyColor.Green,
      );

      expectWonWithTurnLeftAlone(state, player, before);
    });

    it("once the game is over the loser cannot act or take the win", () => {
      const { state, engine, player, target } = lastPlay(10);
      threeSets(player);
      bankCard(player, "have", 6);
      bankCard(target, "owed", 5);
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      engine.respondPayWithCards(state, target.id, ["owed"]);
      expect(state.winner).toBe(player.id);

      // A stale or crafted PLAY_CARD_TO_BANK that would put the loser over the goal.
      const windfall = givePlayerCard(target, makeMoney(10));
      expect(() =>
        engine.playCardToBank(state, target.id, windfall.id),
      ).toThrow("Not your turn");

      expect(state.winner).toBe(player.id);
      expect(state.phase).toBe(GamePhase.Finished);
    });

    it("a payment that does not win still passes the turn on after the last play", () => {
      // Three sets, but 11M against a 100M goal: not a win, so the turn moves on.
      const { state, engine, player, target } = lastPlay(100);
      threeSets(player);
      bankCard(player, "have", 6);
      bankCard(target, "owed", 5);
      const dc = givePlayerCard(player, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, player.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      const targetHand = target.hand.length;

      engine.respondPayWithCards(state, target.id, ["owed"]);

      expect(state.phase).toBe(GamePhase.Playing);
      expect(state.winner).toBeNull();
      expect(state.turn!.playerId).toBe(target.id);
      expect(state.turn!.cardsPlayed).toBe(0);
      expect(state.turn!.pendingAction).toBeNull();
      expect(target.hand).toHaveLength(
        targetHand + state.settings.drawCardsPerTurn,
      );
    });

    it("a steal that does not win still passes the turn on after the last play", () => {
      const { state, engine, player, target } = lastPlay();
      giveTargetUtility(target);
      const sly = givePlayerCard(player, makeAction(CardType.SlyDeal, 3));
      engine.playActionCard(state, player.id, {
        action: "slyDeal",
        cardId: sly.id,
        targetPlayerId: target.id,
        targetCardId: "u_want",
      });
      const targetHand = target.hand.length;

      engine.respondAcceptAction(state, target.id);

      expect(state.phase).toBe(GamePhase.Playing);
      expect(state.turn!.playerId).toBe(target.id);
      expect(target.hand).toHaveLength(
        targetHand + state.settings.drawCardsPerTurn,
      );
    });

    // A building a payer hands over can orphan the one above it, and that one
    // goes into the PAYER's own bank. So a payment can lift the payer to the
    // goal while they already hold the sets: the payer wins on the spot, and
    // the turn stays with its holder, who is not the winner here.
    describe("when paying banks an orphaned building for the payer", () => {
      const GOAL = 10;
      const HOTEL = 4;

      /**
       * `target` pays a 5M Debt Collector on the turn's last play. They hold
       * three complete sets (the sets half of a win), DarkBlue carrying a house
       * (3M) and a hotel (4M), a 2M card to settle with and `kept` more in the
       * bank. Paying house + 2M settles it, and the hotel falls into their bank.
       */
      function buildingPayer(kept: number, goal = GOAL) {
        const ctx = lastPlay(goal);
        const { state, engine, player, target } = ctx;
        giveCompleteSet(target, PropertyColor.Brown);
        giveCompleteSet(target, PropertyColor.DarkBlue);
        giveCompleteSet(target, PropertyColor.Green);
        const set = target.properties[1]!;
        set.house = { id: "pay_house", type: CardType.House, value: 3 };
        set.hotel = { id: "pay_hotel", type: CardType.Hotel, value: HOTEL };
        bankCard(target, "pay_2m", 2);
        bankCard(target, "kept", kept);
        const dc = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: target.id,
        });
        expect(state.turn!.pendingAction!.amount).toBe(5);
        return ctx;
      }

      it("ends the game for the payer and leaves the turn with its holder", () => {
        // 6M kept + the 4M hotel is exactly the 10M goal.
        const { state, engine, player, target } = buildingPayer(GOAL - HOTEL);
        const before = snapshot(state);
        const turnIndex = state.currentPlayerIndex;

        engine.respondPayWithCards(state, target.id, ["pay_house", "pay_2m"]);

        expect(bankTotal(target)).toBe(GOAL);
        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(target.id);
        // Nobody drew and the turn did not move on: it is still the source's.
        expect(state.turn!.playerId).toBe(player.id);
        expect(state.currentPlayerIndex).toBe(turnIndex);
        expect(snapshot(state)).toEqual(before);
      });

      it("does not end the game while the payer is a million short", () => {
        const { state, engine, player, target } = buildingPayer(
          GOAL - HOTEL - 1,
        );
        const targetHand = target.hand.length;

        engine.respondPayWithCards(state, target.id, ["pay_house", "pay_2m"]);

        expect(bankTotal(target)).toBe(GOAL - 1);
        expect(player.bank).toHaveLength(2);
        expectPlaysOn(state, target, targetHand);
      });

      it("keeps the source as the winner when both would reach the goal", () => {
        const { state, engine, player, target } = buildingPayer(GOAL - HOTEL);
        giveCompleteSet(player, PropertyColor.LightBlue);
        giveCompleteSet(player, PropertyColor.Red);
        giveCompleteSet(player, PropertyColor.Yellow);
        // The 5M payment takes the source to the goal as well.
        bankCard(player, "have", GOAL - 5);

        engine.respondPayWithCards(state, target.id, ["pay_house", "pay_2m"]);

        expect(bankTotal(player)).toBe(GOAL);
        expect(bankTotal(target)).toBe(GOAL);
        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(player.id);
        expect(state.turn!.playerId).toBe(player.id);
      });

      it("ends the game when the payer breaks a fourth set to pay and its house is banked", () => {
        const { state, engine, player, target } = lastPlay(GOAL);
        giveCompleteSet(target, PropertyColor.DarkBlue);
        giveCompleteSet(target, PropertyColor.Green);
        giveCompleteSet(target, PropertyColor.Utility);
        const brown = giveCompleteSet(target, PropertyColor.Brown);
        target.properties[3]!.house = {
          id: "pay_house",
          type: CardType.House,
          value: 3,
        };
        // 7M kept + the 3M house that is orphaned by breaking Brown.
        bankCard(target, "pay_4m", 4);
        bankCard(target, "kept", GOAL - 3);
        const dc = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: target.id,
        });
        const before = snapshot(state);

        // 1M property + 4M card settle the 5M debt.
        engine.respondPayWithCards(state, target.id, [brown[0]!.id, "pay_4m"]);

        expect(target.properties.filter((s) => isSetComplete(s))).toHaveLength(
          3,
        );
        expect(bankTotal(target)).toBe(GOAL);
        expect(state.phase).toBe(GamePhase.Finished);
        expect(state.winner).toBe(target.id);
        expect(state.turn!.playerId).toBe(player.id);
        expect(snapshot(state)).toEqual(before);
      });

      it("changes nothing with the goal off", () => {
        // Two sets only, so there is no sets win to wait for either.
        const { state, engine, player, target } = lastPlay(0);
        giveCompleteSet(target, PropertyColor.Brown);
        giveCompleteSet(target, PropertyColor.DarkBlue);
        const set = target.properties[1]!;
        set.house = { id: "pay_house", type: CardType.House, value: 3 };
        set.hotel = { id: "pay_hotel", type: CardType.Hotel, value: HOTEL };
        bankCard(target, "pay_2m", 2);
        const dc = givePlayerCard(
          player,
          makeAction(CardType.DebtCollector, 3),
        );
        engine.playActionCard(state, player.id, {
          action: "debtCollector",
          cardId: dc.id,
          targetPlayerId: target.id,
        });
        const targetHand = target.hand.length;

        engine.respondPayWithCards(state, target.id, ["pay_house", "pay_2m"]);

        expect(bankTotal(target)).toBe(HOTEL);
        expectPlaysOn(state, target, targetHand);
      });
    });
  });

  // -------------------------------------------------------------------------
  // Multiple decks
  // -------------------------------------------------------------------------
  describe("Multiple decks", () => {
    function allCards(state: GameState): Card[] {
      return [
        ...state.deck,
        ...state.discardPile,
        ...state.players.flatMap((p) => p.hand),
      ];
    }

    it("defaults to a single 106-card deck", () => {
      const { state } = startTestGame(2);
      expect(state.settings.deckCount).toBe(1);
      expect(allCards(state)).toHaveLength(106);
    });

    it("startGame with deckCount 2 deals from 212 uniquely identified cards", () => {
      const { state, engine } = createTestGame(2);
      state.settings.deckCount = 2;
      engine.startGame(state);

      const cards = allCards(state);
      expect(cards).toHaveLength(212);
      expect(new Set(cards.map((c) => c.id)).size).toBe(212);
    });

    it("rematchGame honors deckCount", () => {
      const { state, engine } = startTestGame(2);
      state.settings.deckCount = 3;
      engine.rematchGame(state);

      const cards = allCards(state);
      expect(cards).toHaveLength(318);
      expect(new Set(cards.map((c) => c.id)).size).toBe(318);
    });

    it("rematchGame falls back to one deck when the setting is missing", () => {
      const { state, engine } = startTestGame(2);
      // A game restored from an older snapshot may carry no deckCount.
      delete (state.settings as Partial<typeof state.settings>).deckCount;
      engine.rematchGame(state);

      expect(allCards(state)).toHaveLength(106);
    });

    for (const deckCount of [1, 4]) {
      it(`reshuffles the discard pile into an empty draw pile (deckCount ${deckCount})`, () => {
        const { state, engine, players } = createTestGame(2);
        state.settings.deckCount = deckCount;
        engine.startGame(state);

        const mover = currentPlayer(state);
        const next = players.find((p) => p.id !== mover.id)!;
        const handBefore = next.hand.map((c) => c.id);

        const discarded: Card[] = ["d1", "d2", "d3"].map((id) => ({
          id,
          type: CardType.Money,
          value: 1,
        }));
        state.deck = [];
        state.discardPile = [...discarded];

        engine.endTurn(state, mover.id);

        expect(state.turn!.playerId).toBe(next.id);
        const drawn = next.hand.filter((c) => !handBefore.includes(c.id));
        expect(drawn).toHaveLength(state.settings.drawCardsPerTurn);
        for (const card of drawn) {
          expect(discarded.map((c) => c.id)).toContain(card.id);
        }
        expect(state.discardPile).toHaveLength(0);
        // The one discard nobody drew is what is left to draw next.
        expect(state.deck).toHaveLength(
          discarded.length - state.settings.drawCardsPerTurn,
        );
      });
    }
  });

  // -------------------------------------------------------------------------
  // 23. Double The Rent edge cases
  // -------------------------------------------------------------------------
  describe("Double The Rent edge cases", () => {
    it("cannot play DTR when already at max moves", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const playerId = player.id;

      // Manually set cardsPlayed to max to simulate "all moves used"
      // without triggering auto-end
      state.turn!.cardsPlayed = state.settings.movesPerTurn;

      const dtr = givePlayerCard(
        player,
        makeAction(CardType.DoubleTheRent, 1),
      );
      expect(() =>
        engine.playActionCard(state, playerId, {
          action: "doubleTheRent",
          cardId: dtr.id,
        }),
      ).toThrow("Already played maximum cards this turn");
    });

    it("stacking doubles: 1 -> 2x, then another -> 4x", () => {
      const { state, engine } = startTestGame(2);
      state.settings.movesPerTurn = 5; // Allow more plays
      const player = currentPlayer(state);

      giveCompleteSet(player, PropertyColor.Brown);

      const dtr1 = givePlayerCard(
        player,
        makeAction(CardType.DoubleTheRent, 1),
      );
      engine.playActionCard(state, player.id, {
        action: "doubleTheRent",
        cardId: dtr1.id,
      });
      expect(state.turn!.rentMultiplier).toBe(2);

      const dtr2 = givePlayerCard(
        player,
        makeAction(CardType.DoubleTheRent, 1),
      );
      engine.playActionCard(state, player.id, {
        action: "doubleTheRent",
        cardId: dtr2.id,
      });
      expect(state.turn!.rentMultiplier).toBe(4);

      // Now play rent — base rent for complete Brown = 2, x4 = 8
      const rent = givePlayerCard(
        player,
        makeRentDual(PropertyColor.Brown, PropertyColor.LightBlue),
      );
      engine.playActionCard(state, player.id, {
        action: "rentDual",
        cardId: rent.id,
        color: PropertyColor.Brown,
      });

      expect(state.turn!.pendingAction!.amount).toBe(8);
    });

    it("multiplier resets after rent is played", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      player.properties.push({
        color: PropertyColor.Red,
        cards: [
          {
            id: "r_dtr",
            type: CardType.Property,
            value: 3,
            colors: [PropertyColor.Red],
          },
        ],
        house: null,
        hotel: null,
      });

      const dtr = givePlayerCard(
        player,
        makeAction(CardType.DoubleTheRent, 1),
      );
      engine.playActionCard(state, player.id, {
        action: "doubleTheRent",
        cardId: dtr.id,
      });
      expect(state.turn!.rentMultiplier).toBe(2);

      const rent = givePlayerCard(
        player,
        makeRentDual(PropertyColor.Red, PropertyColor.Yellow),
      );
      engine.playActionCard(state, player.id, {
        action: "rentDual",
        cardId: rent.id,
        color: PropertyColor.Red,
      });

      // Multiplier should be reset after rent is played
      expect(state.turn!.rentMultiplier).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // 24. Rent pre-validation
  // -------------------------------------------------------------------------
  describe("Rent pre-validation", () => {
    it("RentDual with mismatched color keeps card in hand", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);

      const rent = givePlayerCard(
        player,
        makeRentDual(PropertyColor.Red, PropertyColor.Yellow),
      );
      const handBefore = player.hand.length;

      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "rentDual",
          cardId: rent.id,
          color: PropertyColor.Green,
        }),
      ).toThrow("Rent card does not match that color");

      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === rent.id)).toBe(true);
    });

    it("RentWild with no properties of that color keeps card in hand", () => {
      const { state, engine } = startTestGame(2);
      const player = currentPlayer(state);
      const target = state.players.find((p) => p.id !== player.id)!;

      const rent = givePlayerCard(player, makeRentWild());
      const handBefore = player.hand.length;

      expect(() =>
        engine.playActionCard(state, player.id, {
          action: "rentWild",
          cardId: rent.id,
          color: PropertyColor.Pink,
          targetPlayerId: target.id,
        }),
      ).toThrow("You have no properties of that color");

      expect(player.hand).toHaveLength(handBefore);
      expect(player.hand.some((c) => c.id === rent.id)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 25. Bot turn watchdog
  // -------------------------------------------------------------------------
  describe("Bot turn watchdog", () => {
    it("survives an action the accept loop already resolved", () => {
      const { state, engine } = startTestGame(2);
      const bot = currentPlayer(state);
      bot.isBot = true;
      const target = state.players.find((p) => p.id !== bot.id)!;
      target.isBot = true;

      const dc = givePlayerCard(bot, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, bot.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      expect(state.turn!.pendingAction).not.toBeNull();

      // Stall the bot past the watchdog threshold. Accepting on behalf of the
      // last unresponded target resolves the action, so the watchdog's own
      // follow-up resolve finds nothing pending — that must not throw, or the
      // room-manager tick takes the whole process down.
      state.lastActivityAt = Date.now() - 31_000;

      expect(() => engine.handleTurnTimeout(state)).not.toThrow();
      expect(state.turn!.pendingAction).toBeNull();
    });

    it("clears a stuck wildcard assignment and advances the turn", () => {
      const { state, engine, players } = startTestGame(2);
      const bot = currentPlayer(state);
      bot.isBot = true;

      state.turn!.pendingWildcardAssignments = [
        {
          playerId: bot.id,
          cardId: "nonexistent-card",
          availableColors: [PropertyColor.Brown],
        },
      ];
      state.turn!.pendingWildcardAssignment =
        state.turn!.pendingWildcardAssignments[0]!;
      state.turn!.phase = TurnPhase.ActionPending;
      state.lastActivityAt = Date.now() - 31_000;

      expect(() => engine.handleTurnTimeout(state)).not.toThrow();
      expect(state.turn!.playerId).toBe(
        players.find((p) => p.id !== bot.id)!.id,
      );
    });

    /**
     * Sets up a bot whose turn has a pending action nobody responded to,
     * with the bot idle long enough to trip the 30s watchdog. movesPerTurn
     * is 1, so resolving the action auto-ends the turn — which makes
     * startTurn assign a brand new object to state.turn. Any reference the
     * watchdog captured beforehand is stale from that point on.
     */
    function stuckBotWhoseResolutionEndsTheTurn() {
      const { state, engine } = startTestGame(2);
      state.settings.movesPerTurn = 1;
      state.settings.maxHandSize = 999;

      const bot = currentPlayer(state);
      bot.isBot = true;
      const target = state.players.find((p) => p.id !== bot.id)!;
      target.isBot = true;

      const dc = givePlayerCard(bot, makeAction(CardType.DebtCollector, 3));
      engine.playActionCard(state, bot.id, {
        action: "debtCollector",
        cardId: dc.id,
        targetPlayerId: target.id,
      });
      expect(state.turn!.pendingAction).not.toBeNull();

      state.lastActivityAt = Date.now() - 31_000;
      return { state, engine, bot, target };
    }

    it("does not throw when resolving the action also ends the turn", () => {
      const { state, engine } = stuckBotWhoseResolutionEndsTheTurn();
      expect(() => engine.handleTurnTimeout(state)).not.toThrow();
    });

    it("advances exactly one turn, not two", () => {
      const { state, engine, target } = stuckBotWhoseResolutionEndsTheTurn();
      engine.handleTurnTimeout(state);

      // The bot's turn ended on its own, so it is now the target's turn. If
      // the watchdog force-advances again it wraps past them, and in a
      // 2-player game lands back on the bot.
      expect(state.turn).not.toBeNull();
      expect(state.turn!.playerId).toBe(target.id);
    });

    it("leaves the freshly started turn playable", () => {
      const { state, engine } = stuckBotWhoseResolutionEndsTheTurn();
      engine.handleTurnTimeout(state);

      expect(state.turn!.pendingAction).toBeNull();
      expect(state.turn!.phase).toBe(TurnPhase.Play);
      expect(state.turn!.cardsPlayed).toBe(0);
    });
  });
});
