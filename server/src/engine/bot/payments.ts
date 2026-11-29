import {
  type Player,
  TurnPhase,
  type GameState,
  isSetComplete,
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
  /** How readily a person gives it up: 0 bank, 1 incomplete-set property, 2 building, 3 complete-set property. */
  rank: number;
}

/** Everything on the payer's table that can be handed over and is worth something. */
function assetsOf(p: Player): Asset[] {
  const out: Asset[] = [];
  for (const c of p.bank) out.push({ id: c.id, value: c.value, key: `b|${cardSignature(c)}`, rank: 0 });
  for (const set of p.properties) {
    const where = `${set.color}|${set.cards.length}`;
    const rank = isSetComplete(set) ? 3 : 1;
    for (const c of set.cards) {
      out.push({ id: c.id, value: c.value, key: `p|${where}|${cardSignature(c)}`, rank });
    }
    if (set.house) out.push({ id: set.house.id, value: set.house.value, key: `h|${where}`, rank: 2 });
    if (set.hotel) out.push({ id: set.hotel.id, value: set.hotel.value, key: `H|${where}`, rank: 2 });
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

/** The cheapest subset of `items` worth at least `need`: least overpay, then fewest cards. */
function leastOverpay(items: Asset[], need: number): Asset[] {
  const top = need + Math.max(...items.map((a) => a.value));
  const best: (number[] | null)[] = new Array(top + 1).fill(null);
  best[0] = [];
  items.forEach((item, index) => {
    for (let sum = top; sum >= item.value; sum--) {
      const before = best[sum - item.value];
      if (before && (!best[sum] || before.length + 1 < best[sum]!.length)) {
        best[sum] = [...before, index];
      }
    }
  });
  for (let sum = need; sum <= top; sum++) {
    if (best[sum]) return best[sum]!.map((i) => items[i]!);
  }
  return items;
}

/**
 * A quick model of how someone pays, for working out what an opponent's answer
 * to a move would be (the bot's own payments use `choosePayment`): the bank
 * first, then properties of incomplete sets, then buildings, then complete
 * sets, giving exact change or the smallest overpay at the first level that
 * can cover it. Everything when the table cannot.
 */
export function estimatePayment(
  state: GameState,
  payerId: string,
  amount: number,
): string[] {
  const payer = state.players.find((p) => p.id === payerId);
  if (!payer || amount <= 0) return [];
  const assets = assetsOf(payer);
  if (assets.reduce((n, a) => n + a.value, 0) <= amount) return assets.map((a) => a.id);

  const chosen: Asset[] = [];
  let need = amount;
  for (let rank = 0; rank <= 3 && need > 0; rank++) {
    const level = assets.filter((a) => a.rank === rank);
    const worth = level.reduce((n, a) => n + a.value, 0);
    if (worth >= need) {
      chosen.push(...leastOverpay(level, need));
      need = 0;
    } else {
      chosen.push(...level);
      need -= worth;
    }
  }
  return chosen.map((a) => a.id);
}
