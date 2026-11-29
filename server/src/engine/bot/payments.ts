import {
  type Player,
  TurnPhase,
  type GameState,
} from "../../models/types.ts";
import { cardSignature } from "../deck.ts";
import type { GameEngine } from "../game-engine.ts";
import { evaluate, type EvalContext } from "./evaluate.ts";
import { cloneState } from "./sim.ts";

/** How many cheapest-looking covers get the exact (engine-run) cost. */
const SHORTLIST = 16;

interface Asset {
  id: string;
  value: number;
  /** Assets with the same key are interchangeable. */
  key: string;
}

/** Everything on the payer's table that can be handed over and is worth something. */
function assetsOf(p: Player): Asset[] {
  const out: Asset[] = [];
  for (const c of p.bank) out.push({ id: c.id, value: c.value, key: `b|${cardSignature(c)}` });
  for (const set of p.properties) {
    const where = `${set.color}|${set.cards.length}`;
    for (const c of set.cards) {
      out.push({ id: c.id, value: c.value, key: `p|${where}|${cardSignature(c)}` });
    }
    if (set.house) out.push({ id: set.house.id, value: set.house.value, key: `h|${where}` });
    if (set.hotel) out.push({ id: set.hotel.id, value: set.hotel.value, key: `H|${where}` });
  }
  return out.filter((a) => a.value > 0);
}

/**
 * The position after `payerId` hands `ids` to `creditorId`, worked out by the
 * engine itself (a synthetic rent against the payer) on a copy, so what moves,
 * what is banked, and who wins is the engine's decision, not the bot's.
 */
export function payOnCopy(
  engine: GameEngine,
  state: GameState,
  payerId: string,
  creditorId: string,
  ids: string[],
  amount: number,
): GameState {
  const copy = cloneState(state);
  const turn = copy.turn!;
  turn.playerId = creditorId;
  copy.currentPlayerIndex = copy.players.findIndex((p) => p.id === creditorId);
  // Nothing may end or start a turn while the payment is worked out.
  turn.cardsPlayed = 0;
  turn.phase = TurnPhase.ActionPending;
  turn.pendingAction = {
    type: "rent",
    sourcePlayerId: creditorId,
    targetPlayerIds: [payerId],
    respondedPlayerIds: [],
    amount: Math.max(1, amount),
  };
  engine.respondPayWithCards(copy, payerId, ids);
  return copy;
}

/**
 * What handing `ids` over costs the payer, in the evaluation's points: what
 * they lose plus what the creditor gains (the payer's evaluation counts the
 * opponents' progress against them), up to the whole game if it hands over the win.
 */
export function paymentCost(
  engine: GameEngine,
  state: GameState,
  payerId: string,
  creditorId: string,
  ids: string[],
  ctx: EvalContext,
  amount?: number,
): number {
  const paid = amount ?? sumOf(state, payerId, ids);
  const after = payOnCopy(engine, state, payerId, creditorId, ids, paid);
  return evaluate(state, payerId, ctx) - evaluate(after, payerId, ctx);
}

function sumOf(state: GameState, payerId: string, ids: string[]): number {
  const payer = state.players.find((p) => p.id === payerId)!;
  const wanted = new Set(ids);
  return assetsOf(payer)
    .filter((a) => wanted.has(a.id))
    .reduce((n, a) => n + a.value, 0);
}

/**
 * Which cards `payerId` hands `creditorId` for a debt of `amount`: the cover
 * with the smallest total cost (see `paymentCost`), or every asset when the
 * table cannot cover it. Identical bills are grouped, only minimal covers are
 * considered, and the cheapest few by a quick estimate are costed exactly.
 */
export function choosePayment(
  engine: GameEngine,
  state: GameState,
  payerId: string,
  creditorId: string,
  amount: number,
  ctx: EvalContext,
): string[] {
  const payer = state.players.find((p) => p.id === payerId);
  if (!payer || amount <= 0) return [];
  const assets = assetsOf(payer);
  const total = assets.reduce((n, a) => n + a.value, 0);
  if (total <= amount) return assets.map((a) => a.id);

  // Interchangeable assets form a group; each group has a quick unit cost.
  const byKey = new Map<string, Asset[]>();
  for (const a of assets) byKey.set(a.key, [...(byKey.get(a.key) ?? []), a]);
  const groups = [...byKey.values()]
    .map((members) => {
      const first = members[0]!;
      const unit = paymentCost(engine, state, payerId, creditorId, [first.id], ctx, first.value);
      return { members, value: first.value, unit };
    })
    .sort((a, b) => a.unit / a.value - b.unit / b.value || a.value - b.value);

  const suffixMax: number[] = new Array(groups.length + 1).fill(0);
  for (let i = groups.length - 1; i >= 0; i--) {
    suffixMax[i] = suffixMax[i + 1]! + groups[i]!.value * groups[i]!.members.length;
  }

  const shortlist: { picks: number[]; approx: number }[] = [];
  const worst = () =>
    shortlist.length < SHORTLIST ? Infinity : shortlist[shortlist.length - 1]!.approx;
  const picks: number[] = new Array(groups.length).fill(0);

  const dfs = (i: number, sum: number, approx: number): void => {
    if (approx >= worst()) return;
    if (sum >= amount) {
      const minimal = groups.every((g, j) => picks[j] === 0 || sum - g.value < amount);
      if (minimal) {
        shortlist.push({ picks: [...picks], approx });
        shortlist.sort((a, b) => a.approx - b.approx);
        if (shortlist.length > SHORTLIST) shortlist.pop();
      }
      return;
    }
    if (i === groups.length || sum + suffixMax[i]! < amount) return;
    const g = groups[i]!;
    for (let k = 0; k <= g.members.length; k++) {
      picks[i] = k;
      dfs(i + 1, sum + k * g.value, approx + k * g.unit);
      if (sum + k * g.value >= amount) break; // more of this group is never minimal
    }
    picks[i] = 0;
  };
  dfs(0, 0, 0);

  let best: { ids: string[]; cost: number; over: number } | null = null;
  for (const cover of shortlist) {
    const ids = groups.flatMap((g, j) => g.members.slice(0, cover.picks[j]).map((a) => a.id));
    const paid = groups.reduce((n, g, j) => n + g.value * cover.picks[j]!, 0);
    const cost = paymentCost(engine, state, payerId, creditorId, ids, ctx, amount);
    const better =
      !best ||
      cost < best.cost - 1e-9 ||
      (Math.abs(cost - best.cost) <= 1e-9 &&
        (paid - amount < best.over || (paid - amount === best.over && ids.length < best.ids.length)));
    if (better) best = { ids, cost, over: paid - amount };
  }
  return best!.ids;
}
