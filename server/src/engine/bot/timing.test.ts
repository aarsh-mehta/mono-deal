import { describe, it, expect } from "bun:test";
import { TurnPhase } from "../../models/types.ts";
import { buildView } from "./view.ts";
import { PlanTimeout, planTurn } from "./planner.ts";
import { respondTo } from "./responses.ts";
import { dealRandom, makeTable, seeded } from "./test-helpers.ts";

/** Budgets from the design: planning p90 50 ms, responses p90 10 ms. */
const FACTOR = Number(process.env.BOT_TIMING_FACTOR ?? 1);
const p90 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.9) - 1]!;

/** The hardest table: six players, four decks, a hand of ten or more. */
function bigTable(seed: number) {
  const rng = seeded(seed);
  const t = makeTable({ players: 6, settings: { deckCount: 4, maxHandSize: 999 } });
  dealRandom(t, rng, 14);
  while (t.me.hand.length < 10) t.me.hand.push(...t.state.deck.splice(0, 1));
  return t;
}

describe("timing", () => {
  it("plans a turn in under 50 ms at the 90th percentile and never hits the hard limit", async () => {
    const times: number[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const t = bigTable(seed);
      const start = performance.now();
      try {
        await planTurn(t.engine, buildView(t.state, t.me.id));
      } catch (error) {
        expect(error).not.toBeInstanceOf(PlanTimeout);
        throw error;
      }
      times.push(performance.now() - start);
    }
    expect(p90(times)).toBeLessThan(50 * FACTOR);
  });

  it("answers a payment in under 10 ms at the 90th percentile", () => {
    const times: number[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const t = bigTable(seed);
      const bot = t.others[0]!;
      t.state.turn!.pendingAction = {
        type: "rent",
        sourcePlayerId: t.me.id,
        targetPlayerIds: [bot.id],
        respondedPlayerIds: [],
        amount: 4 + (seed % 6),
      };
      t.state.turn!.phase = TurnPhase.ActionPending;
      const start = performance.now();
      respondTo(t.engine, t.state, bot.id);
      times.push(performance.now() - start);
    }
    expect(p90(times)).toBeLessThan(10 * FACTOR);
  });
});
