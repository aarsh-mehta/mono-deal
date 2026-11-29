import {
  type GameState,
  type PendingWildcardAssignment,
  GamePhase,
  PropertyColor,
  TurnPhase,
} from "../../models/types.ts";
import type { GameEngine } from "../game-engine.ts";
import { applyStep, isHiddenStep } from "./candidates.ts";
import { chooseDiscards } from "./discard.ts";
import { makeEvalContext } from "./evaluate.ts";
import { LegacyBot } from "./legacy.ts";
import { delayFor } from "./pacing.ts";
import { planTurn } from "./planner.ts";
import { pickWildcardColor, respondTo } from "./responses.ts";
import { cloneState, positionHash, toSimState } from "./sim.ts";
import type { BotStrategy } from "./types.ts";
import { buildView } from "./view.ts";

/** How often the planner gave up and the old bot took over; the arena and stress tests assert it stays 0. */
export const botStats = { fallbacks: 0 };

function noteFallback(what: string, error: unknown): void {
  botStats.fallbacks++;
  console.warn(`[bot] planner fell back to the old bot (${what}): ${String(error)}`);
}

/** Wildcard flips and building moves the bot may make in one turn. */
export const MAX_FREE_MOVES_PER_TURN = 4;
/** Plans made in one call: a plan after each Pass Go or surprise. */
const MAX_PLANS_PER_CALL = 8;
/** Engine refusals tolerated in one call before the bot just ends its turn. */
const MAX_REFUSALS = 2;

export class PlannerBot implements BotStrategy {
  private readonly plan: typeof planTurn;
  private readonly legacy: LegacyBot;

  constructor(
    private readonly engine: GameEngine,
    deps: { plan?: typeof planTurn; legacy?: LegacyBot } = {},
  ) {
    this.plan = deps.plan ?? planTurn;
    this.legacy = deps.legacy ?? new LegacyBot(engine);
  }

  private myPlay(state: GameState, botId: string): boolean {
    return (
      state.phase === GamePhase.Playing &&
      state.turn?.playerId === botId &&
      state.turn.phase === TurnPhase.Play
    );
  }

  private async pause(state: GameState): Promise<void> {
    const players = state.players.filter((p) => p.connected).length;
    const delay = delayFor(players, state.settings?.botSpeed);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }

  async playTurnAsync(
    state: GameState,
    botId: string,
    onStateChange?: () => void,
  ): Promise<void> {
    const player = state.players.find((p) => p.id === botId);
    if (!player || state.turn?.playerId !== botId) return;

    try {
      await this.playPlans(state, botId, onStateChange);
    } catch (error) {
      // A planning error or timeout must never leave the table waiting.
      noteFallback("turn", error);
      await this.legacy.playTurnAsync(state, botId, onStateChange);
    }
  }

  private async playPlans(
    state: GameState,
    botId: string,
    onStateChange?: () => void,
  ): Promise<void> {
    const player = state.players.find((p) => p.id === botId)!;
    const reached = new Set<string>([positionHash(state, botId)]);
    let freeMoves = 0;
    let refusals = 0;

    rounds: for (let round = 0; round < MAX_PLANS_PER_CALL; round++) {
      if (!this.myPlay(state, botId)) break;
      const plan = await this.plan(this.engine, buildView(state, botId));
      if (process.env.DEBUG_BOT === "1") {
        const alt = plan.alternatives.map((a) => `${a.label} ${a.score.toFixed(1)}`).join("; ");
        console.log(`[bot] ${player.name}: ${plan.reason} | alternatives: ${alt}`);
      }
      if (plan.steps.length === 0) break;

      for (const step of plan.steps) {
        if (!this.myPlay(state, botId)) break rounds;

        // Try the step on a copy first: the engine may refuse it, and a free
        // step must not undo itself or run on forever.
        const probe = cloneState(state);
        try {
          applyStep(this.engine, probe, botId, step);
        } catch {
          if (++refusals >= MAX_REFUSALS) break rounds;
          continue rounds;
        }
        const free =
          (step.op === "rearrange" || step.op === "moveBuilding") &&
          probe.turn?.playerId === botId &&
          probe.turn.cardsPlayed === state.turn!.cardsPlayed;
        if (free) {
          const hash = positionHash(probe, botId);
          if (freeMoves >= MAX_FREE_MOVES_PER_TURN || reached.has(hash)) break rounds;
          reached.add(hash);
          freeMoves++;
        }

        applyStep(this.engine, state, botId, step);
        onStateChange?.();
        if (isHiddenStep(step)) continue rounds; // what comes next depends on what just happened
        if (this.myPlay(state, botId)) await this.pause(state);
      }
      break; // the whole plan was played
    }

    if (!this.myPlay(state, botId)) return;

    // Down to the hand limit, then done.
    const view = buildView(state, botId);
    const drop = chooseDiscards(toSimState(view), botId, makeEvalContext(view));
    for (const id of drop) {
      this.engine.discardCards(state, botId, [id]);
      onStateChange?.();
      await this.pause(state);
    }
    this.engine.endTurn(state, botId);
    onStateChange?.();
  }

  playTurn(state: GameState, botId: string): void {
    this.legacy.playTurn(state, botId);
  }

  respondToAction(state: GameState, botId: string): void {
    try {
      respondTo(this.engine, state, botId);
    } catch (error) {
      noteFallback("answer", error);
      this.legacy.respondToAction(state, botId);
    }
  }

  chooseWildcardColor(
    state: GameState,
    botId: string,
    assignment: PendingWildcardAssignment,
  ): PropertyColor {
    try {
      return pickWildcardColor(this.engine, state, botId, assignment);
    } catch (error) {
      noteFallback("wildcard colour", error);
      return this.legacy.chooseWildcardColor(state, botId, assignment);
    }
  }
}
