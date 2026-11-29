import { GamePhase, type GameState } from "../../models/types.ts";
import type { GameEngine } from "../game-engine.ts";
import { generateCandidates, type Step } from "./candidates.ts";
import { scoreTurnEnd } from "./discard.ts";
import { evaluate, makeEvalContext } from "./evaluate.ts";
import { positionHash, toSimState } from "./sim.ts";
import { applyCandidate } from "./simulate.ts";
import type { BotView } from "./view.ts";

export interface Plan {
  steps: Step[];
  /** Expected score of the position the plan aims for (blocked branches included). */
  score: number;
  /** One line for DEBUG_BOT logs: the plan and what it beats. */
  reason: string;
  alternatives: { label: string; score: number }[];
  /** True when the soft time limit stopped the search early. */
  timedOut: boolean;
}

export class PlanTimeout extends Error {
  constructor(ms: number) {
    super(`Planning took longer than ${ms} ms`);
  }
}

export interface PlanOptions {
  now?: () => number;
  yieldFn?: () => Promise<void>;
  /** After this the best plan found so far is played (default 150). */
  softMs?: number;
  /** After this planning throws `PlanTimeout` (default 400). */
  hardMs?: number;
  /** Positions kept after each step: one number, or one per depth (the last repeats). Default 5, 3, 2. */
  beamWidth?: number | number[];
  /** Orders equally good plans by their labels (default alphabetical). */
  tieBreak?: (a: string, b: string) => number;
}

/** Free steps (flips, building moves) allowed beyond the plays left. */
const EXTRA_FREE_STEPS = 3;
/** Work this long between yields to the event loop. */
const YIELD_EVERY_MS = 10;

interface Node {
  /** The position if everything the bot tries is accepted. */
  state: GameState;
  steps: Step[];
  labels: string[];
  /** Chance that every action so far was accepted. */
  mainWeight: number;
  /** Weighted score of the branches where an action was blocked (the turn is then over for the plan). */
  sideValue: number;
  value: number;
}

/**
 * Search the turn: from the current position try every candidate, keep the best
 * `beamWidth` positions at each depth (plus the best line that empties the hand
 * when the hand is within reach of empty), and answer with the best plan seen
 * at any depth, stopping early being one of the plans. An action an opponent
 * may block with Just Say No splits the plan's value between the accepted line,
 * which carries on, and the blocked line, scored where it stands.
 */
export async function planTurn(
  engine: GameEngine,
  view: BotView,
  options: PlanOptions = {},
): Promise<Plan> {
  const now = options.now ?? (() => performance.now());
  const yieldFn = options.yieldFn ?? (() => new Promise<void>((r) => setImmediate(r)));
  const softMs = options.softMs ?? 150;
  const hardMs = options.hardMs ?? 400;
  const widths = [options.beamWidth ?? [5, 3, 2]].flat();
  const beamWidth = (depth: number) => widths[Math.min(depth, widths.length) - 1]!;
  const tieBreak = options.tieBreak ?? ((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0));
  const startedAt = now();
  let lastYield = startedAt;
  let timedOut = false;

  const meId = view.meId;
  const ctx = makeEvalContext(view);
  const root = toSimState(view);

  /** A position whose turn is still the bot's is scored after the forced discards. */
  const scoreOf = (state: GameState): number =>
    state.phase === GamePhase.Playing && state.turn?.playerId === meId
      ? scoreTurnEnd(state, meId, ctx)
      : evaluate(state, meId, ctx);

  const rootNode: Node = {
    state: root,
    steps: [],
    labels: [],
    mainWeight: 1,
    sideValue: 0,
    value: scoreOf(root),
  };
  const better = (a: Node, b: Node): boolean => {
    if (a.value > b.value + 1e-9) return true;
    if (a.value < b.value - 1e-9) return false;
    if (a.steps.length !== b.steps.length) return a.steps.length < b.steps.length;
    return tieBreak(a.labels.join(">"), b.labels.join(">")) < 0;
  };

  let best = rootNode;
  const firstLabelValue = new Map<string, number>();
  const seen = new Map<string, number>([[positionHash(root, meId) + "|1000", rootNode.value]]);
  let frontier: Node[] = [rootNode];
  const handCount = view.hand.length;
  const reserveEmptyHand = handCount > 0 && handCount <= view.turn.movesLeft;
  const maxDepth = view.turn.movesLeft + EXTRA_FREE_STEPS;

  for (let depth = 1; depth <= maxDepth && !timedOut; depth++) {
    const children: Node[] = [];
    search: for (const node of frontier) {
      for (const cand of generateCandidates(node.state, meId)) {
        const elapsed = now() - startedAt;
        if (elapsed > hardMs) throw new PlanTimeout(hardMs);
        if (elapsed > softMs) {
          timedOut = true;
          break search;
        }
        if (now() - lastYield >= YIELD_EVERY_MS) {
          await yieldFn();
          lastYield = now();
        }

        const outcomes = applyCandidate(engine, node.state, meId, cand, view, ctx);
        if (!outcomes) continue;
        const main = outcomes[0]!;
        const blocked = outcomes[1];
        const mainWeight = node.mainWeight * main.weight;
        const sideValue = blocked
          ? node.sideValue + node.mainWeight * blocked.weight * scoreOf(blocked.state)
          : node.sideValue;
        const child: Node = {
          state: main.state,
          steps: [...node.steps, ...cand.steps],
          labels: [...node.labels, cand.label],
          mainWeight,
          sideValue,
          value: sideValue + mainWeight * scoreOf(main.state),
        };

        const key = `${positionHash(child.state, meId)}|${Math.round(mainWeight * 1000)}`;
        const known = seen.get(key);
        if (known !== undefined && known >= child.value - 1e-9) continue;
        seen.set(key, child.value);
        children.push(child);

        const first = child.labels[0]!;
        if (child.value > (firstLabelValue.get(first) ?? -Infinity)) {
          firstLabelValue.set(first, child.value);
        }
        if (better(child, best)) best = child;
      }
    }
    if (children.length === 0) break;

    children.sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0));
    frontier = children.slice(0, beamWidth(depth));
    if (reserveEmptyHand) {
      const emptied = (n: Node) =>
        n.state.players.find((p) => p.id === meId)!.hand.length === 0;
      if (!frontier.some(emptied)) {
        const line = children.find(emptied);
        if (line) frontier.push(line);
      }
    }
  }

  const alternatives = [...firstLabelValue]
    .map(([label, score]) => ({ label, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const doing =
    best.labels.length === 0 ? "end the turn" : best.labels.join(" > ");
  return {
    steps: best.steps,
    score: best.value,
    reason: `${doing} (${best.value.toFixed(1)} vs ${rootNode.value.toFixed(1)} for ending now)`,
    alternatives,
    timedOut,
  };
}
