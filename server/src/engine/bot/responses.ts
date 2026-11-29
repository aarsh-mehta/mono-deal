import {
  type GameState,
  type PendingWildcardAssignment,
  CardType,
  PropertyColor,
  TurnPhase,
} from "../../models/types.ts";
import type { GameEngine } from "../game-engine.ts";
import { evaluate, handCardValue, makeEvalContext, type EvalContext } from "./evaluate.ts";
import { choosePayment } from "./payments.ts";
import { cloneState, toSimState, withFixedRandom } from "./sim.ts";
import { chooseWildcardColorOnCopy, resolveAccepted } from "./simulate.ts";
import { buildView } from "./view.ts";

/**
 * How much better (for the bot) the action going through is than it being
 * stopped, in evaluation points. Positive when the bot is the source and wants
 * it through; negative when the bot is the one it would hurt.
 */
export function throughMinusBlocked(
  engine: GameEngine,
  sim: GameState,
  botId: string,
  ctx: EvalContext,
): number {
  const through = cloneState(sim);
  // The action may have been its source's last play; nothing about this decision
  // should depend on that, so neither branch is allowed to end the turn.
  through.turn!.cardsPlayed = 0;
  through.turn!.pendingAction!.justSayNoChain = undefined;
  withFixedRandom(() => resolveAccepted(engine, through, botId, ctx));

  const blocked = cloneState(sim);
  blocked.turn!.cardsPlayed = 0;
  blocked.turn!.pendingAction = null;
  blocked.turn!.phase = TurnPhase.Play;

  return evaluate(through, botId, ctx) - evaluate(blocked, botId, ctx);
}

/**
 * Whether the stakes are worth the Just Say No card: a defender fights when
 * what the action costs them is more than the card is worth to keep, a source
 * when what it would gain is. A payment that hands over the win, or an action
 * that costs a winning set, is a cost of the whole game and always answers.
 */
function worthJustSayNo(
  engine: GameEngine,
  sim: GameState,
  botId: string,
  ctx: EvalContext,
): boolean {
  const me = sim.players.find((p) => p.id === botId)!;
  const card = me.hand.find((c) => c.type === CardType.JustSayNo);
  if (!card) return false;
  const stake = throughMinusBlocked(engine, sim, botId, ctx);
  const isSource = sim.turn!.pendingAction!.sourcePlayerId === botId;
  return (isSource ? stake : -stake) > handCardValue(card, sim, botId, ctx);
}

/**
 * Answer whatever the table is waiting on from this bot: pay, say no, accept,
 * or counter a Just Say No. Decisions come from values, not dice.
 */
export function respondTo(engine: GameEngine, state: GameState, botId: string): void {
  const action = state.turn?.pendingAction;
  if (!action) return;
  const player = state.players.find((p) => p.id === botId);
  if (!player) return;

  const view = buildView(state, botId);
  const ctx = makeEvalContext(view);
  const sim = toSimState(view);

  const chain = action.justSayNoChain;
  if (chain) {
    // The side that just said no waits; only the other participants answer.
    if (chain.targetPlayerId === botId) return;
    const participant =
      action.sourcePlayerId === botId || botId === chain.initiatorTargetId;
    if (!participant) return;
    if (worthJustSayNo(engine, sim, botId, ctx)) engine.respondJustSayNo(state, botId);
    else engine.respondAcceptAction(state, botId);
    return;
  }

  if (!action.targetPlayerIds.includes(botId)) return;
  if (action.respondedPlayerIds.includes(botId)) return;

  if (worthJustSayNo(engine, sim, botId, ctx)) {
    engine.respondJustSayNo(state, botId);
    return;
  }
  if (action.type === "rent" || action.type === "debtCollector" || action.type === "birthday") {
    const ids = choosePayment(engine, sim, botId, action.sourcePlayerId, action.amount ?? 0, ctx);
    engine.respondPayWithCards(state, botId, ids);
  } else {
    engine.respondAcceptAction(state, botId);
  }
}

/** The colour a wildcard the bot just received should take. */
export function pickWildcardColor(
  engine: GameEngine,
  state: GameState,
  botId: string,
  assignment: PendingWildcardAssignment,
): PropertyColor {
  const view = buildView(state, botId);
  return chooseWildcardColorOnCopy(engine, toSimState(view), botId, assignment, makeEvalContext(view));
}
