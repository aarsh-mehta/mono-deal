import { describe, it, expect, afterEach, spyOn } from "bun:test";
import {
  CardType,
  PropertyColor as C,
  TurnPhase,
} from "../../models/types.ts";
import { LegacyBot } from "./legacy.ts";
import { PlannerBot, MAX_FREE_MOVES_PER_TURN, botStats } from "./planner-bot.ts";
import { PlanTimeout, planTurn, type Plan } from "./planner.ts";
import type { Step } from "./candidates.ts";
import { card, giveSet, makeTable } from "./test-helpers.ts";

type Table = ReturnType<typeof makeTable>;

const savedDebug = process.env.DEBUG_BOT;
afterEach(() => {
  if (savedDebug === undefined) delete process.env.DEBUG_BOT;
  else process.env.DEBUG_BOT = savedDebug;
});

const planOf = (steps: Step[]): Plan => ({
  steps,
  score: 0,
  reason: "scripted",
  alternatives: [],
  timedOut: false,
});

/** A planner that returns the given step lists one call after another, then nothing. */
function scripted(...plans: Step[][]) {
  const calls: number[] = [];
  const plan: typeof planTurn = async (_engine, view) => {
    calls.push(view.hand.length);
    return planOf(plans[calls.length - 1] ?? []);
  };
  return { plan, calls };
}
const turnPassedFrom = (t: Table) =>
  t.state.turn === null || t.state.turn.playerId !== t.me.id;

describe("PlannerBot.playTurnAsync", () => {
  it("plays a turn on a real engine and ends it", async () => {
    const t = makeTable();
    t.me.hand = [card.money(2), card.money(1), card.prop(C.Red)];
    await new PlannerBot(t.engine).playTurnAsync(t.state, t.me.id);
    expect(t.me.hand).toHaveLength(0);
    expect(t.me.bank.length + t.me.properties.length).toBeGreaterThanOrEqual(3);
    expect(turnPassedFrom(t)).toBe(true);
  });

  it("plans again after a Pass Go, with the cards it really drew", async () => {
    const t = makeTable();
    const passGo = card.action(CardType.PassGo);
    t.me.hand = [passGo, card.money(1)];
    const { plan, calls } = scripted([
      { op: "action", payload: { action: "passGo", cardId: passGo.id } },
    ]);
    await new PlannerBot(t.engine, { plan }).playTurnAsync(t.state, t.me.id);
    expect(calls).toEqual([2, 3]); // [PassGo, 1M], then [1M] plus the two cards drawn
  });

  it("an empty hand ends the turn without throwing; a pending wildcard assignment returns at once", async () => {
    const t = makeTable();
    await new PlannerBot(t.engine).playTurnAsync(t.state, t.me.id);
    expect(turnPassedFrom(t)).toBe(true);

    const u = makeTable();
    u.me.hand = [card.money(1)];
    u.state.turn!.phase = TurnPhase.ActionPending;
    u.state.turn!.pendingWildcardAssignments = [
      { playerId: u.me.id, cardId: "x", availableColors: [C.Red] },
    ];
    await new PlannerBot(u.engine).playTurnAsync(u.state, u.me.id);
    expect(u.state.turn!.playerId).toBe(u.me.id);
    expect(u.me.hand).toHaveLength(1);
  });

  it("with every other player disconnected the turn still ends", async () => {
    const t = makeTable({ players: 3 });
    for (const o of t.others) o.connected = false;
    t.me.hand = [card.money(1), card.action(CardType.SlyDeal), card.action(CardType.Birthday)];
    await new PlannerBot(t.engine).playTurnAsync(t.state, t.me.id);
    // Nobody else is there, so the turn comes straight back with a fresh hand;
    // the old cards were all banked (nothing to target).
    expect(t.me.bank).toHaveLength(3);
  });

  it("refuses a free move that returns to a position already reached this turn", async () => {
    const t = makeTable();
    const wild = card.wild([C.Red, C.Yellow]);
    t.me.properties.push({ color: C.Red, cards: [wild], house: null, hotel: null });
    const { plan } = scripted([
      { op: "rearrange", cardId: wild.id, toColor: C.Yellow },
      { op: "rearrange", cardId: wild.id, toColor: C.Red },
    ]);
    await new PlannerBot(t.engine, { plan }).playTurnAsync(t.state, t.me.id);
    expect(t.me.properties.find((s) => s.cards.includes(wild))!.color).toBe(C.Yellow);
    expect(turnPassedFrom(t)).toBe(true);
  });

  it("stops after the free-move cap", async () => {
    const t = makeTable();
    const rainbow = card.wild(Object.values(C));
    t.me.properties.push({ color: C.Red, cards: [rainbow], house: null, hotel: null });
    const colors = [C.Yellow, C.Green, C.Pink, C.Orange, C.Brown, C.DarkBlue];
    const { plan } = scripted(colors.map((toColor) => ({ op: "rearrange", cardId: rainbow.id, toColor }) as Step));
    await new PlannerBot(t.engine, { plan }).playTurnAsync(t.state, t.me.id);
    expect(MAX_FREE_MOVES_PER_TURN).toBe(4);
    expect(t.me.properties.find((s) => s.cards.includes(rainbow))!.color).toBe(colors[3]!);
  });

  it("falls back to legacy when planning throws or times out, and the turn still ends", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const error of [new Error("boom"), new PlanTimeout(400)]) {
        const before = botStats.fallbacks;
        const t = makeTable();
        t.me.hand = [card.money(1)];
        const plan: typeof planTurn = async () => {
          throw error;
        };
        await new PlannerBot(t.engine, { plan, legacy: new LegacyBot(t.engine) }).playTurnAsync(t.state, t.me.id);
        expect(t.me.bank).toHaveLength(1);
        expect(turnPassedFrom(t)).toBe(true);
        // A fallback is never silent: it is counted and warned about once.
        expect(botStats.fallbacks).toBe(before + 1);
      }
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("the same game twice gives the same decisions", async () => {
    const run = async () => {
      const t = makeTable({ players: 3 });
      giveSet(t.me, C.Red, 2);
      giveSet(t.others[0]!, C.Green, 2);
      t.others[0]!.hand = [1, 1, 1].map(card.money);
      t.me.hand = [card.money(2), card.prop(C.Red), card.action(CardType.SlyDeal), card.rent(C.Red, C.Yellow)];
      const reasons: string[] = [];
      const plan: typeof planTurn = async (...args) => {
        const p = await planTurn(...args);
        reasons.push(p.reason);
        return p;
      };
      await new PlannerBot(t.engine, { plan }).playTurnAsync(t.state, t.me.id);
      return reasons;
    };
    const first = await run();
    expect(first.length).toBeGreaterThan(0);
    expect(await run()).toEqual(first);
  });

  it("DEBUG_BOT=1 logs one line per decision", async () => {
    process.env.DEBUG_BOT = "1";
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const t = makeTable();
      const m = card.money(1);
      t.me.hand = [m];
      const { plan } = scripted([{ op: "bank", cardId: m.id }]);
      await new PlannerBot(t.engine, { plan }).playTurnAsync(t.state, t.me.id);
      const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[bot]"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("scripted");
    } finally {
      log.mockRestore();
    }
  });
});

describe("PlannerBot answers", () => {
  it("chooses wildcard colours and answers actions, and plays the sync turn as legacy", () => {
    const t = makeTable();
    const bot = new PlannerBot(t.engine);
    const assignment = { playerId: t.others[0]!.id, cardId: "w", availableColors: [C.Yellow, C.Red] };
    giveSet(t.others[0]!, C.Red, 2);
    t.others[0]!.properties.push({ color: C.Unassigned, cards: [card.wild([C.Yellow, C.Red])], house: null, hotel: null });
    assignment.cardId = t.others[0]!.properties[1]!.cards[0]!.id;
    t.state.turn!.pendingWildcardAssignments = [assignment];
    expect(bot.chooseWildcardColor(t.state, t.others[0]!.id, assignment)).toBe(C.Red);

    t.me.hand = [card.money(1)];
    bot.playTurn(t.state, t.me.id);
    expect(t.me.bank).toHaveLength(1);
  });
});
