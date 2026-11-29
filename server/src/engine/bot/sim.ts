import {
  type Card,
  type GameState,
  type Player,
  type PropertySet,
  type TurnState,
  CardType,
  GamePhase,
} from "../../models/types.ts";
import type { BotView } from "./view.ts";

export const PLACEHOLDER_PREFIX = "hidden_";
/** Enough for a Pass Go and the next draw; the real length is not copied. */
const MAX_DECK_PLACEHOLDERS = 12;

export function isPlaceholder(card: Card): boolean {
  return card.id.startsWith(PLACEHOLDER_PREFIX);
}

function placeholders(tag: string, count: number): Card[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${PLACEHOLDER_PREFIX}${tag}_${i}`,
    type: CardType.Money,
    value: 0,
  }));
}

function copySets(sets: PropertySet[]): PropertySet[] {
  return sets.map((s) => ({ ...s, cards: [...s.cards] }));
}

/**
 * An engine-compatible game built from a view: the bot's own cards are real,
 * every hidden card (opponents' hands, the draw pile) is a placeholder of the
 * right length. The discard pile is empty and counted into the draw pile's
 * size, because the engine reshuffles it when the deck runs out.
 */
export function toSimState(view: BotView): GameState {
  const me: Player = {
    id: view.meId,
    name: view.meName,
    hand: [...view.hand],
    bank: [...view.bank],
    properties: copySets(view.properties),
    connected: true,
    isBot: true,
  };
  const players: Player[] = view.opponents.map((o) => ({
    id: o.id,
    name: o.name,
    hand: placeholders(`h${o.id}`, o.handCount),
    bank: [...o.bank],
    properties: copySets(o.properties),
    connected: o.connected,
  }));
  players.splice(view.meIndex, 0, me);

  const assignments = view.turn.pendingWildcardAssignments.map((a) => ({
    ...a,
    availableColors: [...a.availableColors],
  }));
  const turn: TurnState = {
    playerId: view.turnPlayerId,
    cardsPlayed: view.turn.cardsPlayed,
    phase: view.turn.phase,
    pendingAction: view.turn.pendingAction
      ? structuredClone(view.turn.pendingAction)
      : null,
    pendingWildcardAssignments: assignments,
    pendingWildcardAssignment: assignments[0] ?? null,
    rentMultiplier: view.turn.rentMultiplier,
    expiresAt: null,
    pausedTimeLeft: null,
  };

  return {
    id: "sim",
    players,
    deck: placeholders(
      "d",
      Math.min(view.deckCount + view.discardPile.length, MAX_DECK_PLACEHOLDERS),
    ),
    discardPile: [],
    currentPlayerIndex: Math.max(
      0,
      players.findIndex((p) => p.id === view.turnPlayerId),
    ),
    phase: GamePhase.Playing,
    turn,
    winner: null,
    createdAt: 0,
    lastActivityAt: 0,
    settings: { ...view.settings, turnTimer: 0 },
    isPublic: false,
  };
}

/** A copy that can be played on without touching the original. Cards are immutable and shared. */
export function cloneState(state: GameState): GameState {
  const turn = state.turn;
  const assignments = turn?.pendingWildcardAssignments?.map((a) => ({
    ...a,
    availableColors: [...a.availableColors],
  }));
  return {
    ...state,
    players: state.players.map((p) => ({
      ...p,
      hand: [...p.hand],
      bank: [...p.bank],
      properties: copySets(p.properties),
    })),
    deck: [...state.deck],
    discardPile: [...state.discardPile],
    settings: { ...state.settings },
    turn: turn
      ? {
          ...turn,
          pendingAction: turn.pendingAction
            ? structuredClone(turn.pendingAction)
            : null,
          pendingWildcardAssignments: assignments,
          pendingWildcardAssignment: assignments?.[0] ?? null,
        }
      : null,
  };
}

function idsOf(cards: Card[]): string {
  return cards
    .map((c) => c.id)
    .sort()
    .join(",");
}

function tableKey(p: Player): string {
  const sets = p.properties
    .map(
      (s) =>
        `${s.color}[${idsOf(s.cards)}]${s.house?.id ?? ""}/${s.hotel?.id ?? ""}`,
    )
    .sort()
    .join(";");
  return `${p.id}:b[${idsOf(p.bank)}]s[${sets}]`;
}

/**
 * A key for the position: tables, the bot's hand, how many plays are left.
 * The same cards played in a different order give the same key.
 */
export function positionHash(state: GameState, meId: string): string {
  const me = state.players.find((p) => p.id === meId);
  const hand = me ? idsOf(me.hand) : "";
  const tables = state.players.map(tableKey).join("|");
  return `${hand}#${tables}#${state.turn?.cardsPlayed ?? 0}x${state.turn?.rentMultiplier ?? 1}`;
}

/**
 * Runs `fn` with `Math.random` pinned, so an engine call that shuffles the
 * simulation's own discard pile (a nearly empty draw pile) is repeatable and
 * the bot's decisions stay free of chance. The simulation shuffles only
 * placeholders and cards the bot itself has just played.
 */
export function withFixedRandom<T>(fn: () => T): T {
  const saved = Math.random;
  Math.random = () => 0.5;
  try {
    return fn();
  } finally {
    Math.random = saved;
  }
}
