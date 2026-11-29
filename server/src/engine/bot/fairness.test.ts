import { describe, it, expect, afterEach } from "bun:test";
import { TurnPhase } from "../../models/types.ts";
import { buildView } from "./view.ts";
import { planTurn } from "./planner.ts";
import { respondTo } from "./responses.ts";
import { dealRandom, makeTable, seeded } from "./test-helpers.ts";

const realRandom = Math.random;
afterEach(() => {
  Math.random = realRandom;
});

type Table = ReturnType<typeof makeTable>;

function position(seed: number): Table {
  const rng = seeded(seed);
  const t = makeTable({
    players: 2 + Math.floor(rng() * 3),
    settings: { deckCount: 1 + Math.floor(rng() * 2) },
  });
  dealRandom(t, rng, 9);
  return t;
}

/**
 * Same cards in play, different hidden cards: swap every hand except the
 * decider's own with draw-pile cards, and reorder the pile.
 */
function changeWhatIsHidden(t: Table, deciderId: string): void {
  for (const o of t.state.players) {
    if (o.id === deciderId) continue;
    const n = o.hand.length;
    const fresh = t.state.deck.splice(0, n);
    t.state.deck.push(...o.hand);
    o.hand = fresh;
  }
  t.state.deck.reverse();
}

describe("fairness", () => {
  it("makes the same plan when opponent hands and the deck are changed", async () => {
    for (let seed = 1; seed <= 30; seed++) {
      const t = position(seed);
      const before = await planTurn(t.engine, buildView(t.state, t.me.id));
      changeWhatIsHidden(t, t.me.id);
      const after = await planTurn(t.engine, buildView(t.state, t.me.id));
      expect({ seed, steps: after.steps, score: after.score }).toEqual({
        seed,
        steps: before.steps,
        score: before.score,
      });
    }
  });

  it("pays the same when opponent hands and the deck are changed", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const owed = 2 + (seed % 7);
      const answer = () => {
        const t = position(seed);
        const bot = t.others[0]!;
        t.state.turn!.pendingAction = {
          type: "rent",
          sourcePlayerId: t.me.id,
          targetPlayerIds: [bot.id],
          respondedPlayerIds: [],
          amount: owed,
        };
        t.state.turn!.phase = TurnPhase.ActionPending;
        return { t, bot };
      };
      const a = answer();
      respondTo(a.t.engine, a.t.state, a.bot.id);
      const b = answer();
      changeWhatIsHidden(b.t, b.bot.id);
      respondTo(b.t.engine, b.t.state, b.bot.id);
      const paid = (x: ReturnType<typeof answer>) =>
        x.t.me.bank.map((c) => c.id).concat(x.t.me.properties.flatMap((s) => s.cards.map((c) => c.id))).sort();
      expect({ seed, paid: paid(b) }).toEqual({ seed, paid: paid(a) });
    }
  });

  it("decisions never call Math.random", async () => {
    const t = position(7);
    const bot = t.others[0]!;
    Math.random = () => {
      throw new Error("Math.random called in a decision");
    };
    await planTurn(t.engine, buildView(t.state, t.me.id));
    t.state.turn!.pendingAction = {
      type: "rent",
      sourcePlayerId: t.me.id,
      targetPlayerIds: [bot.id],
      respondedPlayerIds: [],
      amount: 4,
    };
    t.state.turn!.phase = TurnPhase.ActionPending;
    respondTo(t.engine, t.state, bot.id);
  });
});
