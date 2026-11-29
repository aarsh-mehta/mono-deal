import type { GameState } from "../../models/types.ts";
import { evaluate, handCardValue, type EvalContext } from "./evaluate.ts";
import { cloneState } from "./sim.ts";

/** The engine's "no limit" value for `maxHandSize`. */
const NO_HAND_LIMIT = 999;

/**
 * Which cards the bot gives up to get down to `maxHandSize`: one at a time, the
 * least valuable in hand (a card's worth can depend on the rest of the hand, so
 * it is re-judged after each removal). Ties go to the lower card id.
 */
export function chooseDiscards(
  state: GameState,
  meId: string,
  ctx: EvalContext,
): string[] {
  const limit = state.settings.maxHandSize;
  const me = state.players.find((p) => p.id === meId);
  if (!me || limit >= NO_HAND_LIMIT || me.hand.length <= limit) return [];

  const work = cloneState(state);
  const mine = work.players.find((p) => p.id === meId)!;
  const dropped: string[] = [];
  while (mine.hand.length > limit) {
    let worst = mine.hand[0]!;
    let worstValue = handCardValue(worst, work, meId, ctx);
    for (const c of mine.hand) {
      const v = handCardValue(c, work, meId, ctx);
      if (v < worstValue || (v === worstValue && c.id < worst.id)) {
        worst = c;
        worstValue = v;
      }
    }
    mine.hand = mine.hand.filter((c) => c !== worst);
    dropped.push(worst.id);
  }
  return dropped;
}

/** A copy of the position with the forced end-of-turn discards made. */
export function settleTurnEnd(
  state: GameState,
  meId: string,
  ctx: EvalContext,
): GameState {
  const settled = cloneState(state);
  const mine = settled.players.find((p) => p.id === meId)!;
  const drop = new Set(chooseDiscards(state, meId, ctx));
  settled.discardPile.push(...mine.hand.filter((c) => drop.has(c.id)));
  mine.hand = mine.hand.filter((c) => !drop.has(c.id));
  return settled;
}

/** How good the position is once the turn ends and the hand limit is enforced. */
export function scoreTurnEnd(
  state: GameState,
  meId: string,
  ctx: EvalContext,
): number {
  return evaluate(settleTurnEnd(state, meId, ctx), meId, ctx);
}
