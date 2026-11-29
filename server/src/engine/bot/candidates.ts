import {
  type Card,
  type BuildingDestination,
  type GameState,
  type Player,
  type PlayActionPayload,
  type PropertySet,
  CardType,
  GamePhase,
  PropertyColor,
  TurnPhase,
  isSetComplete,
  rentFor,
  tableValue,
} from "../../models/types.ts";
import { cardSignature } from "../deck.ts";
import type { GameEngine } from "../game-engine.ts";
import { isPlaceholder } from "./sim.ts";

export type Step =
  | { op: "bank"; cardId: string }
  | {
      op: "property";
      cardId: string;
      color: PropertyColor | null;
      createNewSet?: boolean;
      groupWithUnassigned?: boolean;
    }
  | { op: "action"; payload: PlayActionPayload }
  | { op: "rearrange"; cardId: string; toColor: PropertyColor; createNewSet?: boolean }
  | { op: "moveBuilding"; cardId: string; to: BuildingDestination };

export interface Candidate {
  steps: Step[];
  label: string;
  /** Plays the candidate uses up. */
  moves: number;
  /** Uses no play (a wildcard flip or building move without the move-cost rule). */
  free: boolean;
  /** Draws unseen cards or leaves the engine waiting for an opponent's answer. */
  hidden: boolean;
}

/** Carry out one step with the engine. */
export function applyStep(
  engine: GameEngine,
  state: GameState,
  meId: string,
  step: Step,
): void {
  switch (step.op) {
    case "bank":
      engine.playCardToBank(state, meId, step.cardId);
      break;
    case "property":
      engine.playCardToProperty(
        state,
        meId,
        step.cardId,
        step.color,
        step.groupWithUnassigned,
        step.createNewSet,
      );
      break;
    case "action":
      engine.playActionCard(state, meId, step.payload);
      break;
    case "rearrange":
      engine.rearrangeProperty(
        state,
        meId,
        step.cardId,
        step.toColor,
        step.createNewSet,
      );
      break;
    case "moveBuilding":
      engine.moveBuilding(state, meId, step.cardId, step.to);
      break;
  }
}

const NO_BUILDINGS = new Set<PropertyColor>([
  PropertyColor.Railroad,
  PropertyColor.Utility,
  PropertyColor.Unassigned,
]);
const HIDDEN_ACTIONS = new Set([
  "passGo",
  "slyDeal",
  "forceDeal",
  "dealBreaker",
  "debtCollector",
  "birthday",
  "rentDual",
  "rentWild",
]);

/** A step whose result the bot cannot foresee: a draw, or an answer from an opponent. */
export function isHiddenStep(step: Step): boolean {
  return step.op === "action" && HIDDEN_ACTIONS.has(step.payload.action);
}

/** Identical cards (same type, value, colours) are tried once. */
function distinct(cards: Card[]): Card[] {
  const seen = new Set<string>();
  return cards.filter((c) => {
    if (isPlaceholder(c)) return false;
    const sig = cardSignature(c);
    if (seen.has(sig)) return false;
    seen.add(sig);
    return true;
  });
}

function tableKey(p: Player): string {
  const sets = p.properties
    .map((s) => {
      const sigs = s.cards.map(cardSignature).sort().join("+");
      return `${s.color}[${sigs}]${s.house ? "h" : ""}${s.hotel ? "H" : ""}`;
    })
    .sort()
    .join(";");
  return `${p.bank.map(cardSignature).sort().join("+")}#${sets}`;
}

/** Connected opponents, with ones whose tables are identical counted once. */
function distinctOpponents(state: GameState, meId: string): Player[] {
  const seen = new Set<string>();
  return state.players.filter((p) => {
    if (p.id === meId || !p.connected) return false;
    const key = tableKey(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** One card per distinct (set colour, signature) among a player's incomplete sets. */
function takeableCards(p: Player): Card[] {
  const out: Card[] = [];
  const seen = new Set<string>();
  for (const s of p.properties) {
    if (s.color === PropertyColor.Unassigned || isSetComplete(s)) continue;
    for (const c of s.cards) {
      const key = `${s.color}|${cardSignature(c)}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(c);
      }
    }
  }
  return out;
}

/** How many opponents, and how many of their cards, the generator looks at: the richest and the most useful. */
const MAX_OPPONENTS = 3;
const MAX_TARGET_CARDS = 3;
const MAX_OWN_TRADES = 2;

function tableWorth(p: Player): number {
  return tableValue(p);
}

/** The opponents worth aiming at: the richest few (ties by id so the order is stable). */
function richest(opponents: Player[]): Player[] {
  return [...opponents]
    .sort((a, b) => tableWorth(b) - tableWorth(a) || (a.id < b.id ? -1 : 1))
    .slice(0, MAX_OPPONENTS);
}

/** How much the bot wants a property card: cards it already holds of its colours, then face value. */
function wantFor(me: Player, c: Card): number {
  const colors = (c.colors ?? []).filter((x) => x !== PropertyColor.Unassigned);
  const held = Math.max(
    0,
    ...colors.map((color) =>
      me.properties.filter((s) => s.color === color).reduce((n, s) => n + s.cards.length, 0),
    ),
  );
  return held * 2 + c.value * 0.1;
}

function realColors(colors: PropertyColor[] | undefined): PropertyColor[] {
  return (colors ?? []).filter((c) => c !== PropertyColor.Unassigned);
}

/**
 * The moves the bot may make from this position, as well-formed candidates:
 * only targets that exist, sets a building can go on, colours a card has. The
 * engine stays the judge of legality (see `applyCandidate`). Identical cards,
 * identical opponents and identical targets count once, and Double the Rent
 * exists only as part of a compound with a rent card and the plays to spend.
 */
export function generateCandidates(state: GameState, meId: string): Candidate[] {
  const me = state.players.find((p) => p.id === meId);
  const turn = state.turn;
  if (
    !me ||
    !turn ||
    state.phase !== GamePhase.Playing ||
    turn.playerId !== meId ||
    turn.phase !== TurnPhase.Play ||
    turn.pendingAction
  ) {
    return [];
  }

  const settings = state.settings;
  const movesLeft = Math.max(0, settings.movesPerTurn - turn.cardsPlayed);
  const flipCosts = settings.wildcardFlipCountsAsMove;
  const out: Candidate[] = [];
  const add = (steps: Step[], label: string, moves: number) =>
    out.push({
      steps,
      label,
      moves,
      free: moves === 0,
      hidden: steps.some(isHiddenStep),
    });

  const allOpponents = distinctOpponents(state, meId);
  const opponents = richest(allOpponents);
  const owned = new Set(me.properties.map((s) => s.color));
  const firstCompleteSets = new Map<PropertyColor, PropertySet>();
  for (const s of me.properties) {
    if (isSetComplete(s) && !NO_BUILDINGS.has(s.color) && !firstCompleteSets.has(s.color)) {
      firstCompleteSets.set(s.color, s);
    }
  }
  /** The few cards the bot would most want from a table / least mind giving up. */
  const wanted = (cards: Card[]) =>
    [...cards].sort((a, b) => wantFor(me, b) - wantFor(me, a) || (a.id < b.id ? -1 : 1)).slice(0, MAX_TARGET_CARDS);
  const spare = (cards: Card[]) =>
    [...cards].sort((a, b) => wantFor(me, a) - wantFor(me, b) || (a.id < b.id ? -1 : 1)).slice(0, MAX_OWN_TRADES);
  const hand = distinct(me.hand);
  const ofType = (...types: CardType[]) => hand.filter((c) => types.includes(c.type));

  // Plays that cost a move.
  if (movesLeft >= 1) {
    for (const c of hand) {
      if (c.type !== CardType.Property && c.type !== CardType.PropertyWildcard && c.value > 0) {
        add([{ op: "bank", cardId: c.id }], `bank ${c.type} ${c.value}M`, 1);
      }
    }
    for (const c of ofType(CardType.Property)) {
      add([{ op: "property", cardId: c.id, color: c.colors![0]! }], `property ${c.colors![0]}`, 1);
    }
    for (const c of ofType(CardType.PropertyWildcard)) {
      const real = realColors(c.colors);
      const rainbow = (c.colors?.length ?? 0) > 2;
      // A rainbow card goes where the bot already has cards (or stays unassigned).
      const placeable =
        rainbow && (owned.size > 0 || !flipCosts) ? real.filter((x) => owned.has(x)) : real;
      for (const color of placeable) {
        add([{ op: "property", cardId: c.id, color }], `wildcard as ${color}`, 1);
      }
      if ((c.colors?.length ?? 0) > 2 && !flipCosts) {
        add([{ op: "property", cardId: c.id, color: null }], "wildcard unassigned", 1);
      }
    }

    const action = (payload: PlayActionPayload, label: string, moves = 1) =>
      add([{ op: "action", payload }], label, moves);

    // With fewer than two cards to draw the engine would reshuffle the Pass Go
    // itself back into the hand; not worth planning around.
    for (const c of ofType(CardType.PassGo)) {
      if (state.deck.length >= 2) action({ action: "passGo", cardId: c.id }, "pass go");
    }
    for (const c of ofType(CardType.Birthday)) {
      if (allOpponents.length > 0 || state.players.some((p) => p.id !== meId && p.connected)) {
        action({ action: "birthday", cardId: c.id }, "birthday");
      }
    }
    for (const c of ofType(CardType.DebtCollector)) {
      for (const o of opponents) {
        action({ action: "debtCollector", cardId: c.id, targetPlayerId: o.id }, `debt collector on ${o.name}`);
      }
    }
    for (const c of ofType(CardType.SlyDeal)) {
      for (const o of opponents) {
        for (const t of wanted(takeableCards(o))) {
          action({ action: "slyDeal", cardId: c.id, targetPlayerId: o.id, targetCardId: t.id }, `sly deal ${o.name} ${t.colors?.[0] ?? t.type}`);
        }
      }
    }
    for (const c of ofType(CardType.ForceDeal)) {
      for (const o of opponents) {
        for (const mine of spare(takeableCards(me))) {
          for (const theirs of wanted(takeableCards(o))) {
            action(
              { action: "forceDeal", cardId: c.id, myCardId: mine.id, targetPlayerId: o.id, targetCardId: theirs.id },
              `forced deal ${mine.colors?.[0] ?? mine.type} for ${o.name}'s ${theirs.colors?.[0] ?? theirs.type}`,
            );
          }
        }
      }
    }
    for (const c of ofType(CardType.DealBreaker)) {
      for (const o of opponents) {
        const seen = new Set<PropertyColor>();
        for (const s of o.properties) {
          if (s.color !== PropertyColor.Unassigned && isSetComplete(s) && !seen.has(s.color)) {
            seen.add(s.color);
            action({ action: "dealBreaker", cardId: c.id, targetPlayerId: o.id, targetSetColor: s.color }, `deal breaker ${o.name} ${s.color}`);
          }
        }
      }
    }
    for (const c of ofType(CardType.House)) {
      // The engine builds on the first complete set of a colour, so that is the one that must qualify.
      for (const color of firstCompleteSets.keys()) {
        if (!firstCompleteSets.get(color)!.house) {
          action({ action: "house", cardId: c.id, setColor: color }, `house on ${color}`);
        }
      }
    }
    for (const c of ofType(CardType.Hotel)) {
      for (const [color, set] of firstCompleteSets) {
        if (!set.hotel && (set.house || !settings.requireHouseBeforeHotel)) {
          action({ action: "hotel", cardId: c.id, setColor: color }, `hotel on ${color}`);
        }
      }
    }

    // Rent, alone and behind Double the Rent (a compound spends the doubles' plays too).
    const doubles = hand.filter((c) => c.type === CardType.DoubleTheRent);
    const doubleCards = me.hand.filter((c) => c.type === CardType.DoubleTheRent);
    const rents: { step: Step; label: string }[] = [];
    for (const c of ofType(CardType.RentDual)) {
      for (const color of realColors(c.colors)) {
        if (rentFor(me, color) > 0) {
          rents.push({ step: { op: "action", payload: { action: "rentDual", cardId: c.id, color } }, label: `rent ${color}` });
        }
      }
    }
    for (const c of ofType(CardType.RentWild)) {
      const colors = new Set(me.properties.filter((s) => s.color !== PropertyColor.Unassigned && rentFor(me, s.color) > 0).map((s) => s.color));
      for (const color of colors) {
        for (const o of opponents) {
          rents.push({
            step: { op: "action", payload: { action: "rentWild", cardId: c.id, color, targetPlayerId: o.id } },
            label: `wild rent ${color} on ${o.name}`,
          });
        }
      }
    }
    for (const r of rents) {
      add([r.step], r.label, 1);
      if (doubles.length > 0) {
        for (let d = 1; d <= 2; d++) {
          if (doubleCards.length >= d && movesLeft >= d + 1) {
            const steps: Step[] = doubleCards
              .slice(0, d)
              .map((c) => ({ op: "action", payload: { action: "doubleTheRent", cardId: c.id } }) as Step);
            add([...steps, r.step], `${"double ".repeat(d)}${r.label}`, d + 1);
          }
        }
      }
    }
  }

  // Free (or flip-cost) moves on cards already on the table.
  for (const set of me.properties) {
    for (const c of set.cards) {
      if (c.type !== CardType.PropertyWildcard) continue;
      const cost = flipCosts && set.color !== PropertyColor.Unassigned ? 1 : 0;
      if (cost > movesLeft) continue;
      const rainbow = (c.colors?.length ?? 0) > 2;
      const options = realColors(c.colors).filter(
        (color) => color !== set.color && (!rainbow || owned.has(color)),
      );
      for (const toColor of options) {
        add([{ op: "rearrange", cardId: c.id, toColor }], `flip wildcard to ${toColor}`, cost);
      }
    }
  }
  // A stack costs a move for every card in it (a house and a hotel together are
  // two), whatever the flip setting says: the engine refuses it otherwise.
  for (const set of me.properties) {
    const stackId = set.house?.id ?? set.hotel?.id;
    if (!stackId) continue;
    const buildingCost = (set.house ? 1 : 0) + (set.hotel ? 1 : 0);
    if (buildingCost <= movesLeft) {
      add([{ op: "moveBuilding", cardId: stackId, to: { kind: "bank" } }], `bank the buildings on ${set.color}`, buildingCost);
      const seen = new Set<PropertyColor>();
      for (const target of me.properties) {
        if (target === set || NO_BUILDINGS.has(target.color) || !isSetComplete(target) || seen.has(target.color)) continue;
        if ((set.house && target.house) || (set.hotel && target.hotel)) continue;
        if (set.hotel && !set.house && !target.house && settings.requireHouseBeforeHotel) continue;
        seen.add(target.color);
        add([{ op: "moveBuilding", cardId: stackId, to: { kind: "set", color: target.color } }], `move buildings ${set.color} to ${target.color}`, buildingCost);
      }
    }
  }
  return out;
}
