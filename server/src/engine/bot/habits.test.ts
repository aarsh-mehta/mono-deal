import { describe, it, expect } from "bun:test";
import {
  CardType,
  PropertyColor as C,
  TurnPhase,
  type PendingAction,
} from "../../models/types.ts";
import { BotPlayer } from "../bot.ts";
import type { BotStrategyName } from "./types.ts";
import { bank, card, giveSet, makeTable } from "./test-helpers.ts";

/**
 * The habits the owner named. Run with HABITS_STRATEGY=legacy to see the old
 * bot fail them.
 */
const strategy = (process.env.HABITS_STRATEGY ?? "planner") as BotStrategyName;
type Table = ReturnType<typeof makeTable>;
const botFor = (t: Table) => new BotPlayer(t.engine, { strategy });
const fiveCards = () => [1, 1, 1, 1, 1].map(card.money);

/** Play the turn and record every pending action the table sees. */
async function playAndWatch(t: Table): Promise<PendingAction[]> {
  const seen: PendingAction[] = [];
  await botFor(t).playTurnAsync(t.state, t.me.id, () => {
    const pending = t.state.turn?.pendingAction;
    if (pending) seen.push(structuredClone(pending));
  });
  return seen;
}

describe("sensible bot habits", () => {
  it("does not trade a card for the same card with a Forced Deal", async () => {
    const t = makeTable();
    giveSet(t.me, C.Red, 1);
    giveSet(t.others[0]!, C.Red, 1);
    t.others[0]!.hand = fiveCards();
    t.me.hand = [card.action(CardType.ForceDeal), card.money(1)];
    const seen = await playAndWatch(t);
    expect(seen.map((a) => a.type)).not.toContain("forceDeal");
  });

  it("pays 5M with the 5M, not with the 5M and the 4M", () => {
    const t = makeTable();
    const [five, four] = bank(t.others[0]!, 5, 4);
    t.state.turn!.pendingAction = {
      type: "rent",
      sourcePlayerId: t.me.id,
      targetPlayerIds: [t.others[0]!.id],
      respondedPlayerIds: [],
      amount: 5,
    };
    t.state.turn!.phase = TurnPhase.ActionPending;
    botFor(t).respondToAction(t.state, t.others[0]!.id);
    expect(t.me.bank.map((c) => c.id)).toEqual([five!.id]);
    expect(t.others[0]!.bank.map((c) => c.id)).toEqual([four!.id]);
  });

  it("keeps Just Say No instead of banking it", async () => {
    const t = makeTable();
    const jsn = card.action(CardType.JustSayNo);
    t.me.hand = [jsn, card.money(2), card.money(1)];
    await playAndWatch(t);
    expect(t.me.hand.map((c) => c.id)).toEqual([jsn.id]);
    expect(t.me.bank.map((c) => c.id)).not.toContain(jsn.id);
  });

  it("moves a wildcard onto the nearly complete set to charge more rent", async () => {
    const t = makeTable();
    giveSet(t.me, C.LightBlue, 2);
    const wild = card.wild([C.LightBlue, C.Brown]);
    t.me.properties.push({ color: C.Brown, cards: [wild], house: null, hotel: null });
    t.me.hand = [card.rent(C.LightBlue, C.Brown)];
    t.others[0]!.hand = fiveCards();
    bank(t.others[0]!, 5);
    const seen = await playAndWatch(t);
    expect(t.me.properties.find((s) => s.cards.includes(wild))!.color).toBe(C.LightBlue);
    expect(seen.find((a) => a.type === "rent")?.amount).toBe(3);
  });

  it("plays out its last cards so the next turn starts with a fresh hand", async () => {
    const t = makeTable();
    t.me.hand = [card.money(2), card.money(1), card.prop(C.Red)];
    await playAndWatch(t);
    expect(t.me.hand).toHaveLength(0);
  });

  it("banks for the money goal once the sets are done", async () => {
    const t = makeTable({ settings: { setsToWin: 1, moneyGoal: 30 } });
    giveSet(t.me, C.Red);
    bank(t.me, 10);
    t.me.hand = [card.money(5), card.money(4), card.money(3), card.prop(C.Brown)];
    await playAndWatch(t);
    // The old bot plays the property first and banks only 5 and 4 (19M).
    expect(t.me.bank.reduce((n, c) => n + c.value, 0)).toBe(22);
  });
});
