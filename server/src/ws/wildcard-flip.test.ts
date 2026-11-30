import { afterEach, describe, expect, it } from "bun:test";
import { CardType, PropertyColor, TurnPhase } from "../models/types.ts";
import {
  action,
  createTable,
  money,
  playerOf,
  property,
  turnHolder,
  wildcard,
  type Table,
} from "./test-harness.ts";

let table: Table;
afterEach(() => table?.destroy());

function setup(settings = {}) {
  table = createTable();
  const { game, clients } = table.start({ humans: ["Ann", "Bob"], settings });
  const holder = turnHolder(game);
  const me = clients.find((c) => c.id === holder.id)!;
  const other = clients.find((c) => c.id !== holder.id)!;
  holder.hand = [money(1), money(1), money(1), money(1), money(1)];
  return { game, holder, me, other };
}

describe("flipping a wildcard", () => {
  it("while a rent is waiting for payment", () => {
    const { game, holder, me, other } = setup();
    const wild = wildcard([PropertyColor.Pink, PropertyColor.Orange]);
    holder.properties.push({
      color: PropertyColor.Pink,
      cards: [wild, property(PropertyColor.Pink)],
      house: null,
      hotel: null,
    });
    const rent = action(CardType.RentDual);
    rent.colors = [PropertyColor.Pink, PropertyColor.Orange];
    holder.hand = [rent, money(1)];
    playerOf(game, other.id).bank = [money(2), money(2), money(1)];
    me.send("PLAY_ACTION_CARD", {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Pink,
    });
    expect(game.turn!.pendingAction).not.toBeNull();

    me.send("REARRANGE_PROPERTY", { cardId: wild.id, toColor: PropertyColor.Orange });
    console.log("flip during rent: errors", me.errors(), "phase", game.turn!.phase);

    const bank = playerOf(game, other.id).bank;
    other.send("PAY_WITH_CARDS", { cardIds: bank.slice(0, 2).map((c) => c.id) });
    console.log("after pay: errors", other.errors(), me.errors(), "phase", game.turn!.phase, "pending", !!game.turn!.pendingAction);
    expect(game.turn!.pendingAction).toBeNull();
    expect(game.turn!.phase).toBe(TurnPhase.Play);
  });

  it("three times in a row when flips count as moves", () => {
    const { game, holder, me, other } = setup({ wildcardFlipCountsAsMove: true });
    const wild = wildcard([PropertyColor.Pink, PropertyColor.Orange]);
    holder.properties.push({
      color: PropertyColor.Pink,
      cards: [wild],
      house: null,
      hotel: null,
    });
    const colors = [PropertyColor.Orange, PropertyColor.Pink, PropertyColor.Orange];
    for (const c of colors) me.send("REARRANGE_PROPERTY", { cardId: wild.id, toColor: c });
    console.log("three flips: errors", me.errors(), "holder now", game.turn!.playerId === holder.id ? "me" : "other", "phase", game.turn!.phase, "played", game.turn!.cardsPlayed);
    expect(me.errors()).toEqual([]);
    expect(other.errors()).toEqual([]);
  });

  it("the same colour twice in a row", () => {
    const { game, holder, me } = setup();
    const wild = wildcard([PropertyColor.Pink, PropertyColor.Orange]);
    holder.properties.push({ color: PropertyColor.Pink, cards: [wild], house: null, hotel: null });
    me.send("REARRANGE_PROPERTY", { cardId: wild.id, toColor: PropertyColor.Orange });
    me.send("REARRANGE_PROPERTY", { cardId: wild.id, toColor: PropertyColor.Orange });
    console.log("twice: errors", me.errors(), "sets", holder.properties.map((s) => s.color));
    expect(game.turn!.phase).toBe(TurnPhase.Play);
  });
});
