import {
  type GameState,
  type PendingWildcardAssignment,
  GamePhase,
  PropertyColor,
  TurnPhase,
} from "../../models/types.ts";
import type { GameEngine } from "../game-engine.ts";
import { applyStep, type Candidate } from "./candidates.ts";
import { evaluate, type EvalContext } from "./evaluate.ts";
import { choosePayment, estimatePayment } from "./payments.ts";
import { cloneState, withFixedRandom } from "./sim.ts";
import { jsnOdds, type BotView } from "./view.ts";

/** Counts what the engine refused from the generator; the arena reports it. */
export const simStats = { rejected: 0 };

export interface Outcome {
  state: GameState;
  weight: number;
}

/** The colour that leaves `meId` best placed after assigning a received wildcard. */
export function chooseWildcardColorOnCopy(
  engine: GameEngine,
  state: GameState,
  meId: string,
  assignment: PendingWildcardAssignment,
  ctx: EvalContext,
): PropertyColor {
  let best = assignment.availableColors[0]!;
  let bestScore = -Infinity;
  for (const color of assignment.availableColors) {
    const copy = cloneState(state);
    try {
      withFixedRandom(() =>
        engine.assignReceivedWildcard(copy, assignment.playerId, assignment.cardId, color),
      );
    } catch {
      continue;
    }
    const score = evaluate(copy, meId, ctx);
    if (score > bestScore + 1e-9) {
      best = color;
      bestScore = score;
    }
  }
  return best;
}

/** Everyone the pending action is aimed at answers "yes": pay, or hand the card over. */
export function resolveAccepted(
  engine: GameEngine,
  state: GameState,
  meId: string,
  ctx: EvalContext,
  /** Opponents' payments are modelled quickly; the bot's own use the full solver. */
  model: "exact" | "estimate" = "exact",
): void {
  const action = state.turn!.pendingAction!;
  const sourceId = action.sourcePlayerId;
  for (const targetId of [...action.targetPlayerIds]) {
    if (!state.turn?.pendingAction || action.respondedPlayerIds.includes(targetId)) continue;
    if (action.amount) {
      const ids =
        model === "exact"
          ? choosePayment(engine, state, targetId, sourceId, action.amount, ctx)
          : estimatePayment(state, targetId, action.amount);
      engine.respondPayWithCards(state, targetId, ids);
    } else {
      engine.respondAcceptAction(state, targetId);
    }
    if (state.phase !== GamePhase.Playing) return;
  }
  // A wildcard that changed hands waits for its new owner to pick a colour.
  for (let guard = 0; guard < 8; guard++) {
    const next = state.turn?.pendingWildcardAssignments?.[0];
    if (!next) break;
    const color =
      next.playerId === meId
        ? chooseWildcardColorOnCopy(engine, state, meId, next, ctx)
        : next.availableColors[0]!;
    engine.assignReceivedWildcard(state, next.playerId, next.cardId, color);
  }
}

/**
 * Advance the position by one candidate. A move the bot can see through fully
 * gives one outcome. An action that waits for opponents gives two: they accept
 * (weighted 1 - p) or one of them blocks it with Just Say No (weighted p, the
 * mean chance the targets hold one), so a win that depends on an opponent's
 * answer is worth only that much. Returns null, and counts it, when the engine
 * refuses the move.
 */
export function applyCandidate(
  engine: GameEngine,
  sim: GameState,
  meId: string,
  cand: Candidate,
  view: BotView,
  ctx: EvalContext,
): Outcome[] | null {
  const base = cloneState(sim);
  try {
    withFixedRandom(() => {
      for (const step of cand.steps) applyStep(engine, base, meId, step);
    });
  } catch (error) {
    simStats.rejected++;
    if (process.env.DEBUG_BOT === "1") {
      console.log(`[bot] the engine refused "${cand.label}": ${String(error)}`);
    }
    return null;
  }

  const pending = base.turn?.pendingAction;
  if (!pending || base.phase !== GamePhase.Playing) return [{ state: base, weight: 1 }];

  const accepted = cloneState(base);
  withFixedRandom(() => resolveAccepted(engine, accepted, meId, ctx, "estimate"));

  const targets = pending.targetPlayerIds.filter((id) =>
    view.opponents.some((o) => o.id === id),
  );
  const p =
    targets.length === 0
      ? 0
      : targets.reduce(
          (n, id) =>
            n +
            jsnOdds(
              ctx.unseenTotal,
              ctx.jsnUnseen,
              view.opponents.find((o) => o.id === id)!.handCount,
            ),
          0,
        ) / targets.length;
  if (p <= 0) return [{ state: accepted, weight: 1 }];

  const blocked = base;
  blocked.turn!.pendingAction = null;
  blocked.turn!.phase = TurnPhase.Play;
  return [
    { state: accepted, weight: 1 - p },
    { state: blocked, weight: p },
  ];
}
