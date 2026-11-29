import { describe, it, expect } from "bun:test";
import { runArena, wilson95 } from "./arena.ts";

describe("arena", () => {
  it("runs four games, the same seed gives the same result, and every field is reported", async () => {
    const first = await runArena({ games: 4, players: 2, seed: 1 });
    const again = await runArena({ games: 4, players: 2, seed: 1 });

    expect(first.games).toBe(4);
    expect(first.finished).toBeGreaterThan(0);
    expect(first.plannerWins).toBeGreaterThanOrEqual(0);
    expect(first.plannerWins).toBeLessThanOrEqual(first.finished);
    expect(first.ci95[0]).toBeLessThanOrEqual(first.winRate);
    expect(first.ci95[1]).toBeGreaterThanOrEqual(first.winRate);
    expect(first.meanTurns).toBeGreaterThan(0);
    expect(first.stalls).toBe(0);
    expect(first.exceptions).toBe(0);
    expect(first.fallbacks).toBe(0);
    expect(first.rejectedCandidates).toBeGreaterThanOrEqual(0);
    expect(first.decisionMs.max).toBeGreaterThanOrEqual(first.decisionMs.p90);
    expect(first.decisionMs.p90).toBeGreaterThanOrEqual(first.decisionMs.p50);

    const stable = (r: typeof first) => ({
      games: r.games,
      finished: r.finished,
      plannerWins: r.plannerWins,
      meanTurns: r.meanTurns,
    });
    expect(stable(again)).toEqual(stable(first));
  }, 120_000);

  it("stops a game that cannot finish and counts it as a stall", async () => {
    const result = await runArena({
      games: 2,
      players: 2,
      seed: 3,
      maxMoves: 400,
      // A 150M goal with one deck is out of reach for everybody.
      settings: { moneyGoal: 150, setsToWin: 5, deckCount: 1 },
    });
    expect(result.stalls).toBe(2);
    expect(result.finished).toBe(0);
    expect(result.exceptions).toBe(0);
  }, 20_000);

  it("wilson95 brackets the observed rate", () => {
    const [lo, hi] = wilson95(65, 100);
    expect(lo).toBeLessThan(0.65);
    expect(hi).toBeGreaterThan(0.65);
    expect(wilson95(0, 0)).toEqual([0, 1]);
  });
});
