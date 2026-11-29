import {
  type Card,
  type GameState,
  type Player,
  type PropertySet,
  CardType,
  GamePhase,
  PropertyColor,
  RENT_VALUES,
  SET_SIZE,
  bankTotal,
  isSetComplete,
  rentFor,
} from "../../models/types.ts";
import { cardSignature } from "../deck.ts";
import { isPlaceholder } from "./sim.ts";
import { signatureValue, unseenCounts, type BotView } from "./view.ts";
import { W } from "./weights.ts";

/** What the bot knows about the cards it cannot see, computed once per decision. */
export interface EvalContext {
  unseen: Map<string, number>;
  unseenTotal: number;
  avgUnseenValue: number;
  /** Unseen property cards and wildcards that could still join a colour. */
  outs: Map<PropertyColor, number>;
  /** Unseen Just Say No, Deal Breaker and rent cards, counted once. */
  jsnUnseen: number;
  dealBreakersUnseen: number;
  rentCardsUnseen: number;
}

const DEAL_BREAKER_SIG = cardSignature({ id: "", type: CardType.DealBreaker, value: 5 });
const JSN_SIG = cardSignature({ id: "", type: CardType.JustSayNo, value: 4 });

export function makeEvalContext(view: BotView): EvalContext {
  const unseen = unseenCounts(view);
  const outs = new Map<PropertyColor, number>();
  let total = 0;
  let value = 0;
  let rentCards = 0;
  for (const [sig, n] of unseen) {
    total += n;
    value += signatureValue(sig) * n;
    const [type, , colors] = sig.split("|");
    if (type === CardType.RentDual || type === CardType.RentWild) rentCards += n;
    if (type === CardType.Property || type === CardType.PropertyWildcard) {
      for (const color of (colors ?? "").split(",")) {
        if (color && color !== PropertyColor.Unassigned) {
          outs.set(color as PropertyColor, (outs.get(color as PropertyColor) ?? 0) + n);
        }
      }
    }
  }
  return {
    unseen,
    unseenTotal: total,
    avgUnseenValue: total === 0 ? 0 : value / total,
    outs,
    jsnUnseen: unseen.get(JSN_SIG) ?? 0,
    dealBreakersUnseen: unseen.get(DEAL_BREAKER_SIG) ?? 0,
    rentCardsUnseen: rentCards,
  };
}

/** Colours with a big rent are worth more sets. */
function colorWeight(color: PropertyColor): number {
  const rents = RENT_VALUES[color];
  return 1 + (rents[rents.length - 1] ?? 0) / 8;
}

function partialValue(set: PropertySet, ctx: EvalContext): number {
  const size = SET_SIZE[set.color];
  const missing = Math.max(1, size - set.cards.length);
  const outs = ctx.outs.get(set.color) ?? 0;
  const outsFactor = Math.min(1, outs / (missing * 3));
  return (
    W.partialSet *
    (set.cards.length / size) *
    (0.4 + 0.6 * outsFactor) *
    colorWeight(set.color)
  );
}

/** The complete sets that count toward winning, by the game's own rule. */
function countedSets(state: GameState, p: Player): PropertySet[] {
  const complete = p.properties.filter(
    (s) => s.color !== PropertyColor.Unassigned && isSetComplete(s),
  );
  if (state.settings.allowDuplicateSets) return complete;
  const seen = new Set<PropertyColor>();
  return complete.filter((s) => (seen.has(s.color) ? false : !!seen.add(s.color)));
}

function winProgress(state: GameState, p: Player, ctx: EvalContext): number {
  const need = state.settings.setsToWin;
  const counted = countedSets(state, p);
  const countedSet = new Set(counted);
  let v = 0;

  [...counted]
    .sort((a, b) => colorWeight(b.color) - colorWeight(a.color))
    .forEach((s, i) => {
      v += (i < need ? W.completeSet : W.extraComplete) * colorWeight(s.color);
    });
  for (const s of p.properties) {
    // Every property on the table can pay a debt, so it is worth its face value
    // whether or not it helps a set; in hand it could not (and is worth less).
    for (const c of s.cards) v += W.tableAsset * c.value;
    if (s.color === PropertyColor.Unassigned) {
      v += s.cards.length * W.unassignedCard;
    } else if (isSetComplete(s)) {
      if (!countedSet.has(s)) v += W.extraComplete * colorWeight(s.color);
      if (s.house) v += W.houseValue;
      if (s.hotel) v += W.hotelValue;
    }
  }

  const stillNeeded = Math.max(0, need - counted.length);
  const countedColors = new Set(counted.map((s) => s.color));
  const partials = p.properties
    .filter((s) => s.color !== PropertyColor.Unassigned && !isSetComplete(s))
    .map((s) => {
      const redundant =
        !state.settings.allowDuplicateSets && countedColors.has(s.color);
      return { value: partialValue(s, ctx), redundant };
    })
    .sort((a, b) => b.value - a.value);
  let useful = 0;
  for (const part of partials) {
    if (!part.redundant && useful < stillNeeded) {
      v += part.value;
      useful++;
    } else {
      v += part.value * W.extraPartialFactor;
    }
  }
  return v;
}

function moneyScore(state: GameState, p: Player): number {
  const bank = bankTotal(p);
  let v =
    W.cash * Math.min(bank, W.cashCap) +
    W.cashExcess * Math.max(0, bank - W.cashCap);
  const goal = state.settings.moneyGoal ?? 0;
  if (goal > 0) {
    const setsDone = countedSets(state, p).length >= state.settings.setsToWin;
    v += W.goalMoney * Math.min(bank, goal) * (setsDone ? W.goalSetsDoneBoost : 1);
  }
  return v;
}

function rentPower(p: Player): number {
  const colors = new Set(p.properties.map((s) => s.color));
  const rents = [...colors]
    .filter((c) => c !== PropertyColor.Unassigned)
    .map((c) => rentFor(p, c))
    .sort((a, b) => b - a);
  return W.rentPower * ((rents[0] ?? 0) + (rents[1] ?? 0));
}

function hasTarget(state: GameState, me: Player, kind: "set" | "card"): boolean {
  return state.players.some(
    (o) =>
      o.id !== me.id &&
      o.connected &&
      o.properties.some((s) =>
        kind === "set"
          ? isSetComplete(s) && s.color !== PropertyColor.Unassigned
          : !isSetComplete(s) && s.cards.length > 0,
      ),
  );
}

/**
 * What a card is worth sitting in the bot's hand. A card it can play itself
 * (rent, steals, buildings, collectors) is worth strictly less than its face
 * value, so playing or banking it always beats hoarding it; only reactive
 * cards (Just Say No, an untargeted Deal Breaker) are worth more than face.
 * A card with nothing to do is worth half.
 */
export function handCardValue(
  card: Card,
  state: GameState,
  meId: string,
  ctx: EvalContext,
): number {
  if (isPlaceholder(card)) return ctx.avgUnseenValue * W.handMoney;
  const me = state.players.find((p) => p.id === meId)!;
  const hold = card.value * W.holdProactive;
  const dead = card.value * W.deadFactor;
  const anyOpponent = state.players.some((o) => o.id !== meId && o.connected);
  const ownsRent = (colors: PropertyColor[] | undefined) =>
    (colors ?? []).some((c) => rentFor(me, c) > 0);

  switch (card.type) {
    case CardType.Money:
    case CardType.Property:
    case CardType.PropertyWildcard:
      return card.value * W.handMoney;
    case CardType.JustSayNo:
      return card.value + W.jsnHold;
    case CardType.DealBreaker:
      return hasTarget(state, me, "set") ? hold : card.value + W.dealBreakerHold;
    case CardType.PassGo:
      return hold;
    case CardType.RentDual:
      return ownsRent(card.colors) ? hold : dead;
    case CardType.RentWild:
      return ownsRent(Object.values(PropertyColor)) ? hold : dead;
    case CardType.DoubleTheRent:
      return me.hand.some(
        (c) => c.type === CardType.RentDual || c.type === CardType.RentWild,
      )
        ? hold
        : dead;
    case CardType.SlyDeal:
      return hasTarget(state, me, "card") ? hold : dead;
    case CardType.ForceDeal:
      return hasTarget(state, me, "card") &&
        me.properties.some((s) => !isSetComplete(s) && s.cards.length > 0)
        ? hold
        : dead;
    case CardType.DebtCollector:
    case CardType.Birthday:
      return anyOpponent ? hold : dead;
    case CardType.House:
      return me.properties.some(
        (s) =>
          isSetComplete(s) &&
          !s.house &&
          s.color !== PropertyColor.Railroad &&
          s.color !== PropertyColor.Utility,
      )
        ? hold
        : dead;
    case CardType.Hotel:
      return me.properties.some(
        (s) =>
          isSetComplete(s) &&
          !s.hotel &&
          (s.house || !state.settings.requireHouseBeforeHotel) &&
          s.color !== PropertyColor.Railroad &&
          s.color !== PropertyColor.Utility,
      )
        ? hold
        : dead;
    default:
      return hold;
  }
}

/**
 * How good the position is for `meId`, higher being better. It reads only what
 * the bot may know: tables and banks of everyone, and its own hand.
 */
export function evaluate(
  state: GameState,
  meId: string,
  ctx: EvalContext,
): number {
  if (state.phase === GamePhase.Finished && state.winner) {
    return state.winner === meId ? W.win : -W.win;
  }
  const me = state.players.find((p) => p.id === meId);
  if (!me) throw new Error(`Player ${meId} is not in this game`);
  const opponents = state.players.filter((p) => p.id !== meId && p.connected);
  const oppCards = opponents.reduce((n, o) => n + o.hand.length, 0);
  const share = (unseen: number) =>
    ctx.unseenTotal === 0 ? 0 : Math.min(1, (unseen * oppCards) / ctx.unseenTotal);

  let v = winProgress(state, me, ctx) + moneyScore(state, me) + rentPower(me);

  for (const card of me.hand) v += handCardValue(card, state, meId, ctx);
  if (me.hand.length === 0) {
    v +=
      W.emptyHand *
      Math.max(0, 5 - state.settings.drawCardsPerTurn) *
      ctx.avgUnseenValue;
  }

  // Safety: complete sets a Deal Breaker could take, cash against the biggest rent.
  v -= W.exposed * share(ctx.dealBreakersUnseen) * countedSets(state, me).length;
  const pRent = share(ctx.rentCardsUnseen);
  const worstRent = Math.max(
    0,
    ...opponents.flatMap((o) =>
      [...new Set(o.properties.map((s) => s.color))].map((c) => rentFor(o, c)),
    ),
  );
  v -= W.rentRisk * pRent * Math.max(0, worstRent - bankTotal(me));

  // Opponents: their progress counts against the bot, the leader's the most.
  const need = Math.max(1, state.settings.setsToWin);
  const goal = state.settings.moneyGoal ?? 0;
  for (const o of opponents) {
    const lead = countedSets(state, o).length / need;
    const progress =
      winProgress(state, o, ctx) +
      W.cash * Math.min(bankTotal(o), W.cashCap) +
      (goal > 0 ? W.goalMoney * Math.min(bankTotal(o), goal) : 0) +
      rentPower(o);
    v -= W.opponent * progress * (1 + W.leader * lead);
  }
  return v;
}
