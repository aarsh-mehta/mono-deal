import { describe, it, expect } from "bun:test";
import {
  CardType,
  PropertyColor as C,
  TurnPhase,
  type PendingAction,
} from "../../models/types.ts";
import { buildView } from "./view.ts";
import { makeEvalContext } from "./evaluate.ts";
import { toSimState } from "./sim.ts";
import { pickWildcardColor, respondTo, throughMinusBlocked } from "./responses.ts";
import { bank, card, giveSet, makeTable } from "./test-helpers.ts";

type Table = ReturnType<typeof makeTable>;

/** `me` has the turn and played `action`; `others[0]` is the bot answering it. */
function pend(t: Table, action: Partial<PendingAction> & Pick<PendingAction, "type">): PendingAction {
  const full: PendingAction = {
    sourcePlayerId: t.me.id,
    targetPlayerIds: [t.others[0]!.id],
    respondedPlayerIds: [],
    ...action,
  };
  t.state.turn!.pendingAction = full;
  t.state.turn!.phase = TurnPhase.ActionPending;
  return full;
}
const answer = (t: Table, botId = t.others[0]!.id) => respondTo(t.engine, t.state, botId);
const jsnInHand = (t: Table) =>
  t.others[0]!.hand.some((c) => c.type === CardType.JustSayNo);

describe("respondTo: payments", () => {
  it("pays exactly 5M from a 5M and a 4M bank", () => {
    const t = makeTable();
    const [five, four] = bank(t.others[0]!, 5, 4);
    pend(t, { type: "rent", amount: 5 });
    answer(t);
    expect(t.me.bank.map((c) => c.id)).toEqual([five!.id]);
    expect(t.others[0]!.bank.map((c) => c.id)).toEqual([four!.id]);
  });

  it("hands over no more property than needed", () => {
    const t = makeTable();
    giveSet(t.others[0]!, C.Brown, 1);
    giveSet(t.others[0]!, C.LightBlue, 1);
    giveSet(t.others[0]!, C.Pink, 1);
    pend(t, { type: "debtCollector", amount: 2 });
    answer(t);
    const paid = t.me.properties.flatMap((s) => s.cards);
    expect(paid.reduce((n, c) => n + c.value, 0)).toBe(2);
  });

  it("never uses Just Say No on a 1M rent", () => {
    const t = makeTable();
    t.others[0]!.hand = [card.action(CardType.JustSayNo)];
    const [one] = bank(t.others[0]!, 1, 5);
    pend(t, { type: "rent", amount: 1 });
    answer(t);
    expect(jsnInHand(t)).toBe(true);
    expect(t.me.bank.map((c) => c.id)).toEqual([one!.id]);
  });

  it("a 6M rent against a table worth 1M is not worth the card", () => {
    const t = makeTable();
    t.others[0]!.hand = [card.action(CardType.JustSayNo)];
    bank(t.others[0]!, 1);
    pend(t, { type: "rent", amount: 6 });
    answer(t);
    expect(jsnInHand(t)).toBe(true);
    expect(t.others[0]!.bank).toHaveLength(0);
  });

  it("a payment that would give the creditor the win is always answered", () => {
    const t = makeTable({ settings: { setsToWin: 1 } });
    giveSet(t.me, C.LightBlue, 2);
    t.others[0]!.hand = [card.action(CardType.JustSayNo)];
    giveSet(t.others[0]!, C.LightBlue, 1);
    pend(t, { type: "rent", amount: 1 });
    answer(t);
    expect(jsnInHand(t)).toBe(false);
    expect(t.state.turn!.pendingAction?.justSayNoChain).toMatchObject({
      targetPlayerId: t.others[0]!.id,
      depth: 1,
    });
  });
});

describe("respondTo: Just Say No", () => {
  it("answers a Deal Breaker on its winning set with Just Say No", () => {
    const t = makeTable();
    giveSet(t.others[0]!, C.Red);
    t.others[0]!.hand = [card.action(CardType.JustSayNo)];
    pend(t, { type: "dealBreaker", selectedCards: { targetSetColor: C.Red } });
    answer(t);
    expect(jsnInHand(t)).toBe(false);
    expect(t.state.turn!.pendingAction?.justSayNoChain?.targetPlayerId).toBe(t.others[0]!.id);
  });

  it("does not spend Just Say No on a Sly Deal of a card it does not need", () => {
    const t = makeTable();
    const [cheap] = giveSet(t.others[0]!, C.Brown, 1);
    t.others[0]!.hand = [card.action(CardType.JustSayNo)];
    pend(t, { type: "slyDeal", selectedCards: { targetCardId: cheap!.id } });
    answer(t);
    expect(jsnInHand(t)).toBe(true);
    expect(t.me.properties.flatMap((s) => s.cards).map((c) => c.id)).toContain(cheap!.id);
  });

  it("as the source of a chain it counters a block of a valuable steal", () => {
    const t = makeTable({ settings: { setsToWin: 3 } });
    giveSet(t.me, C.Red, 2);
    const [target] = giveSet(t.others[0]!, C.Red, 1);
    t.me.hand = [card.action(CardType.JustSayNo)];
    pend(t, {
      type: "slyDeal",
      selectedCards: { targetCardId: target!.id },
      justSayNoChain: { targetPlayerId: t.others[0]!.id, initiatorTargetId: t.others[0]!.id, depth: 1 },
    });
    answer(t, t.me.id);
    expect(t.me.hand.some((c) => c.type === CardType.JustSayNo)).toBe(false);
    expect(t.state.turn!.pendingAction?.justSayNoChain).toMatchObject({ targetPlayerId: t.me.id, depth: 2 });
  });

  it("as the defender of a chain it does not fight for a card it does not need", () => {
    const t = makeTable();
    const [cheap] = giveSet(t.others[0]!, C.Brown, 1);
    t.others[0]!.hand = [card.action(CardType.JustSayNo)];
    pend(t, {
      type: "slyDeal",
      selectedCards: { targetCardId: cheap!.id },
      justSayNoChain: { targetPlayerId: t.me.id, initiatorTargetId: t.others[0]!.id, depth: 2 },
    });
    answer(t);
    expect(jsnInHand(t)).toBe(true);
  });

  it("does nothing when it is not a target or has already answered", () => {
    const t = makeTable({ players: 3 });
    bank(t.others[0]!, 5);
    bank(t.others[1]!, 5);
    pend(t, { type: "rent", amount: 3, targetPlayerIds: [t.others[1]!.id] });
    answer(t); // others[0] is not a target
    expect(t.others[0]!.bank).toHaveLength(1);

    t.state.turn!.pendingAction!.respondedPlayerIds.push(t.others[1]!.id);
    answer(t, t.others[1]!.id); // already answered
    expect(t.others[1]!.bank).toHaveLength(1);
  });
});

describe("the Just Say No stake", () => {
  it("is the same whether or not the action was its source's last play", () => {
    const stakeAt = (cardsPlayed: number) => {
      const t = makeTable();
      bank(t.others[0]!, 5, 5, 5);
      t.others[0]!.hand = [card.action(CardType.JustSayNo)];
      t.state.turn!.cardsPlayed = cardsPlayed;
      pend(t, { type: "debtCollector", amount: 5 });
      const bot = t.others[0]!;
      const view = buildView(t.state, bot.id);
      return throughMinusBlocked(t.engine, toSimState(view), bot.id, makeEvalContext(view));
    };
    // movesPerTurn is 3: the third play ends the source's turn and hands the bot a fresh draw.
    expect(stakeAt(3)).toBeCloseTo(stakeAt(2), 6);
    expect(stakeAt(1)).toBeCloseTo(stakeAt(2), 6);
  });
});

describe("pickWildcardColor", () => {
  it("takes the colour of the nearly complete set, not just the first on offer", () => {
    const t = makeTable();
    const bot = t.others[0]!;
    giveSet(bot, C.Red, 2);
    const wild = card.wild([C.Yellow, C.Red]);
    bot.properties.push({ color: C.Unassigned, cards: [wild], house: null, hotel: null });
    const assignment = { playerId: bot.id, cardId: wild.id, availableColors: [C.Yellow, C.Red] };
    t.state.turn!.pendingWildcardAssignments = [assignment];
    expect(pickWildcardColor(t.engine, t.state, bot.id, assignment)).toBe(C.Red);
  });
});
