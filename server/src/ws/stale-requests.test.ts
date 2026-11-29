import { afterEach, describe, expect, it } from "bun:test";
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
  turnHolder,
  type Table,
} from "./test-harness.ts";

let table: Table;
afterEach(() => table?.destroy());

/** Two humans, and a hand for whoever holds the turn that we control. */
function twoHumans() {
  table = createTable();
  const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
  const holder = turnHolder(game);
  const me = clients.find((c) => c.id === holder.id)!;
  const other = clients.find((c) => c.id !== holder.id)!;
  holder.hand = [];
  return { game, holder, me, other, clients };
}

describe("a duplicate of a play that already went through", () => {
  it("is not reported as an error when the same card is banked twice", () => {
    const { game, holder, me } = twoHumans();
    const cash = money(3);
    holder.hand = [cash, money(1), money(1), money(1)];

    me.send("PLAY_CARD_TO_BANK", { cardId: cash.id });
    me.send("PLAY_CARD_TO_BANK", { cardId: cash.id });

    expect(me.errors()).toEqual([]);
    expect(holder.bank.filter((c) => c.id === cash.id)).toHaveLength(1);
    expect(game.turn!.cardsPlayed).toBe(1);
  });

  it("is not reported as an error when the same property is played twice", () => {
    const { game, holder, me } = twoHumans();
    const lot = property(PropertyColor.Green);
    holder.hand = [lot, money(1), money(1)];

    me.send("PLAY_CARD_TO_PROPERTY", { cardId: lot.id, asColor: PropertyColor.Green });
    me.send("PLAY_CARD_TO_PROPERTY", { cardId: lot.id, asColor: PropertyColor.Green });

    expect(me.errors()).toEqual([]);
    expect(game.turn!.cardsPlayed).toBe(1);
  });

  it("is not reported as an error when the same action is played twice", () => {
    const { game, holder, me } = twoHumans();
    const go = action(CardType.PassGo);
    holder.hand = [go, money(1)];

    me.send("PLAY_ACTION_CARD", { action: "passGo", cardId: go.id });
    me.send("PLAY_ACTION_CARD", { action: "passGo", cardId: go.id });

    expect(me.errors()).toEqual([]);
    expect(game.turn!.cardsPlayed).toBe(1);
  });

  it("still tells the player when a card never was in their hand", () => {
    const { holder, me } = twoHumans();
    holder.hand = [money(1)];

    me.send("PLAY_CARD_TO_BANK", { cardId: "not-a-card" });

    expect(me.errors()).toEqual(["Card not-a-card not in hand"]);
  });

  it("gives the sender the current table instead of an error", () => {
    const { holder, me } = twoHumans();
    const cash = money(3);
    holder.hand = [cash, money(1)];
    me.send("PLAY_CARD_TO_BANK", { cardId: cash.id });
    me.clear();

    me.send("PLAY_CARD_TO_BANK", { cardId: cash.id });

    expect(me.errors()).toEqual([]);
    expect(me.updates()).toBe(1);
    expect(me.state().players.find((p) => p.id === me.id)!.bank.map((c) => c.id)).toContain(
      cash.id,
    );
  });
});

describe("a play that arrives after the turn moved on", () => {
  it("is not an error when the third play already ended the turn", () => {
    const { game, holder, me } = twoHumans();
    const [a, b, c, d] = [money(1), money(1), money(1), money(1)];
    holder.hand = [a, b, c, d];

    me.send("PLAY_CARD_TO_BANK", { cardId: a.id });
    me.send("PLAY_CARD_TO_BANK", { cardId: b.id });
    me.send("PLAY_CARD_TO_BANK", { cardId: c.id });
    expect(game.turn!.playerId).not.toBe(holder.id);
    // The fourth tap was already on its way when the turn changed hands.
    me.send("PLAY_CARD_TO_BANK", { cardId: d.id });

    expect(me.errors()).toEqual([]);
    expect(holder.hand.map((x) => x.id)).toContain(d.id);
  });

  it("is still an error for somebody who never had the turn", () => {
    const { game, other } = twoHumans();
    const cash = money(1);
    playerOf(game, other.id).hand = [cash];

    other.send("PLAY_CARD_TO_BANK", { cardId: cash.id });

    expect(other.errors()).toEqual(["Not your turn"]);
  });

  it("does not repeat an end of turn", () => {
    const { game, holder, me } = twoHumans();
    holder.hand = [money(1)];

    me.send("END_TURN");
    const next = game.turn!.playerId;
    me.send("END_TURN");

    expect(me.errors()).toEqual([]);
    expect(game.turn!.playerId).toBe(next);
  });
});

describe("a payment that is sent twice", () => {
  /** `holder` plays a rent; `other` owes 2M and has 5M banked. */
  function owedRent() {
    const t = twoHumans();
    const { game, holder, other } = t;
    const payer = playerOf(game, other.id);
    giveSet(holder, PropertyColor.Brown);
    const rent = action(CardType.RentDual);
    rent.colors = [PropertyColor.Brown, PropertyColor.LightBlue];
    holder.hand = [rent, money(1)];
    payer.bank = [money(2), money(2), money(1)];
    t.me.send("PLAY_ACTION_CARD", {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    return { ...t, payer };
  }

  it("takes the money once and does not complain the second time", () => {
    const { game, holder, other, payer } = owedRent();
    const [first, second] = payer.bank;
    expect(game.turn!.pendingAction).not.toBeNull();
    const cardIds = [first!.id, second!.id];

    other.send("PAY_WITH_CARDS", { cardIds });
    other.send("PAY_WITH_CARDS", { cardIds });

    expect(other.errors()).toEqual([]);
    expect(holder.bank.map((c) => c.id)).toEqual(cardIds);
    expect(game.turn!.pendingAction).toBeNull();
  });

  it("does not pay a new debt with a stale payment", () => {
    const { game, holder, other, payer } = owedRent();
    // The payment goes through, the turn resolves and moves on...
    const stale = payer.bank.slice(0, 2).map((c) => c.id);
    other.send("PAY_WITH_CARDS", { cardIds: stale });
    expect(game.turn!.pendingAction).toBeNull();
    // ...and a different action is already waiting on the same player.
    const dc = action(CardType.DebtCollector);
    holder.hand.push(dc);
    game.turn!.cardsPlayed = 0;
    game.turn!.playerId = holder.id;
    table.rooms.getEngine().playActionCard(game, holder.id, {
      action: "debtCollector",
      cardId: dc.id,
      targetPlayerId: other.id,
    });
    const owed = game.turn!.pendingAction!;
    const bankBefore = payer.bank.map((c) => c.id);

    other.send("PAY_WITH_CARDS", { cardIds: stale, actionId: "the-old-one" });

    expect(other.errors()).toEqual([]);
    expect(game.turn!.pendingAction).toBe(owed);
    expect(payer.bank.map((c) => c.id)).toEqual(bankBefore);
  });
});

describe("rematch and returning to the lobby", () => {
  it("a second rematch tap does not deal a new game over the first", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    game.phase = GamePhase.Finished;
    game.winner = clients[0]!.id;
    const [ann, bob] = clients as [typeof clients[0], typeof clients[0]];

    ann!.send("REMATCH");
    const dealt = game.players.map((p) => p.hand.map((c) => c.id).join());
    const turn = game.turn;
    bob!.send("REMATCH");

    expect(bob!.errors()).toEqual([]);
    expect(game.players.map((p) => p.hand.map((c) => c.id).join())).toEqual(dealt);
    expect(game.turn).toBe(turn);
  });

  it("a card from the last game, tapped just after a rematch, is not an error", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann] = clients as [typeof clients[0]];
    const oldHands = new Map(clients.map((c) => [c.id, [...playerOf(game, c.id).hand]]));
    game.phase = GamePhase.Finished;
    game.winner = ann!.id;
    ann!.send("REMATCH");
    const holder = clients.find((c) => c.id === game.turn!.playerId)!;
    holder.clear();

    // Card ids repeat across deals, so pick one the new deal did not hand out again:
    // the tap was on its way before the screen heard about the new deal.
    const newHand = playerOf(game, holder.id).hand;
    const oldCard = oldHands.get(holder.id)!.find((c) => !newHand.some((n) => n.id === c.id))!;
    holder.send("PLAY_CARD_TO_BANK", { cardId: oldCard.id });

    expect(holder.errors()).toEqual([]);
  });

  it("returning to the lobby does not throw a game in progress away", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });

    clients[0]!.send("RETURN_TO_LOBBY");

    expect(game.phase).toBe(GamePhase.Playing);
    expect(clients[0]!.errors()).toEqual([]);
  });

  it("pressing start twice does not report that the game already started", () => {
    table = createTable();
    const { clients } = table.start({ humans: ["Ann", "Bob"] });

    clients[0]!.send("START_GAME");

    expect(clients[0]!.errors()).toEqual([]);
  });
});

void TurnPhase;
