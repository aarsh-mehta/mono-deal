import {
  type Card,
  type GameSettings,
  type GameState,
  type PendingAction,
  type PendingWildcardAssignment,
  type PropertySet,
  CardType,
  TurnPhase,
} from "../../models/types.ts";
import { cardSignature, deckSignatureCounts } from "../deck.ts";

export { cardSignature };

export interface OpponentView {
  id: string;
  name: string;
  connected: boolean;
  /** How many cards they hold; never which. */
  handCount: number;
  bank: Card[];
  properties: PropertySet[];
}

/**
 * Everything a seat may know. It is built by naming public fields one by one,
 * never by spreading the state, so an opponent's hand or the deck order cannot
 * reach a decision by accident.
 */
export interface BotView {
  meId: string;
  meName: string;
  /** Seat of the bot at the table (opponents keep their own order). */
  meIndex: number;
  hand: Card[];
  bank: Card[];
  properties: PropertySet[];
  opponents: OpponentView[];
  discardPile: Card[];
  deckCount: number;
  settings: GameSettings;
  turnPlayerId: string;
  turn: {
    cardsPlayed: number;
    rentMultiplier: number;
    movesLeft: number;
    phase: TurnPhase;
    pendingAction: PendingAction | null;
    pendingWildcardAssignments: PendingWildcardAssignment[];
  };
}

function copySets(sets: PropertySet[]): PropertySet[] {
  return sets.map((s) => ({ ...s, cards: [...s.cards] }));
}

export function buildView(state: GameState, botId: string): BotView {
  const meIndex = state.players.findIndex((p) => p.id === botId);
  if (meIndex === -1) throw new Error(`Player ${botId} is not at this table`);
  const me = state.players[meIndex]!;
  const turn = state.turn;
  const cardsPlayed = turn?.cardsPlayed ?? 0;

  return {
    meId: me.id,
    meName: me.name,
    meIndex,
    hand: [...me.hand],
    bank: [...me.bank],
    properties: copySets(me.properties),
    opponents: state.players
      .filter((p) => p.id !== botId)
      .map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        handCount: p.hand.length,
        bank: [...p.bank],
        properties: copySets(p.properties),
      })),
    discardPile: [...state.discardPile],
    deckCount: state.deck.length,
    settings: { ...state.settings },
    turnPlayerId:
      turn?.playerId ?? state.players[state.currentPlayerIndex]?.id ?? botId,
    turn: {
      cardsPlayed,
      rentMultiplier: turn?.rentMultiplier ?? 1,
      movesLeft: Math.max(0, state.settings.movesPerTurn - cardsPlayed),
      phase: turn?.phase ?? TurnPhase.Play,
      pendingAction: turn?.pendingAction
        ? structuredClone(turn.pendingAction)
        : null,
      pendingWildcardAssignments: (turn?.pendingWildcardAssignments ?? []).map(
        (a) => ({ ...a, availableColors: [...a.availableColors] }),
      ),
    },
  };
}

function tableCards(sets: PropertySet[], bank: Card[]): Card[] {
  const cards = [...bank];
  for (const set of sets) {
    cards.push(...set.cards);
    if (set.house) cards.push(set.house);
    if (set.hotel) cards.push(set.hotel);
  }
  return cards;
}

/**
 * How many of each card signature nobody can see: every copy in the deck(s)
 * minus the bot's hand, every bank and table (banked action cards are face up
 * and are not in a hand), houses, hotels, and the discard pile. What is left is
 * in the draw pile or in opponents' hands. After a reshuffle the same sum holds,
 * because those discards are unseen again.
 */
export function unseenCounts(view: BotView): Map<string, number> {
  const counts = deckSignatureCounts(view.settings.deckCount ?? 1);
  const visible: Card[] = [
    ...view.hand,
    ...tableCards(view.properties, view.bank),
    ...view.discardPile,
  ];
  for (const opp of view.opponents) {
    visible.push(...tableCards(opp.properties, opp.bank));
  }
  for (const card of visible) {
    const sig = cardSignature(card);
    const left = counts.get(sig);
    if (left !== undefined) counts.set(sig, Math.max(0, left - 1));
  }
  return counts;
}

export function unseenTotal(view: BotView): number {
  let total = 0;
  for (const n of unseenCounts(view).values()) total += n;
  return total;
}

export function signatureValue(sig: string): number {
  return Number(sig.split("|")[1]);
}

/** Mean face value of the cards nobody can see (what an unknown draw is worth). */
export function averageUnseenValue(view: BotView): number {
  let total = 0;
  let value = 0;
  for (const [sig, n] of unseenCounts(view)) {
    total += n;
    value += signatureValue(sig) * n;
  }
  return total === 0 ? 0 : value / total;
}

/**
 * Chance that `handCount` cards drawn from `unseenTotal` unseen cards hold at
 * least one of the `jsnUnseen` Just Say No among them.
 */
export function jsnOdds(
  unseenTotal: number,
  jsnUnseen: number,
  handCount: number,
): number {
  if (jsnUnseen <= 0 || handCount <= 0 || unseenTotal <= 0) return 0;
  if (handCount >= unseenTotal - jsnUnseen + 1) return 1;
  let none = 1;
  for (let i = 0; i < handCount; i++) {
    none *= (unseenTotal - jsnUnseen - i) / (unseenTotal - i);
  }
  return 1 - none;
}

const JSN_SIGNATURE = cardSignature({
  id: "",
  type: CardType.JustSayNo,
  value: 4,
});

/** Chance this opponent holds a Just Say No right now. */
export function justSayNoOdds(view: BotView, targetId: string): number {
  const target = view.opponents.find((o) => o.id === targetId);
  if (!target) return 0;
  const counts = unseenCounts(view);
  let total = 0;
  for (const n of counts.values()) total += n;
  return jsnOdds(total, counts.get(JSN_SIGNATURE) ?? 0, target.handCount);
}
