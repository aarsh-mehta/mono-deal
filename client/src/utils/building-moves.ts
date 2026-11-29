import {
  PropertyColor,
  isSetComplete,
  type BuildingDestination,
  type Card,
  type ClientPlayer,
  type GameSettings,
  type PropertySet,
  type TurnState,
} from "../types/game";
import { movesLeft } from "./turn-state";

/**
 * Moving a house and hotel stack: what it costs and where it may go, the same
 * rules the server enforces (GameEngine.moveBuilding), so the table never
 * offers a move the server would refuse.
 *
 * Every card moved costs one move, whatever the wildcard-flip setting says: a
 * house and hotel together are 2, a lone house or a lone hotel is 1.
 */

/** The set a house or hotel is sitting on. */
export function setHoldingBuilding(
  player: Pick<ClientPlayer, "properties">,
  cardId: string,
): PropertySet | undefined {
  return player.properties.find(
    (s) => s.house?.id === cardId || s.hotel?.id === cardId,
  );
}

/** Moves needed to shift the stack on `set`: one per building on it. */
export function buildingStackCost(
  set: Pick<PropertySet, "house" | "hotel">,
): number {
  return (set.house ? 1 : 0) + (set.hotel ? 1 : 0);
}

/**
 * How many moves can be spent on moving buildings right now: nothing off your
 * turn or while the table waits on an answer, else whatever the turn has left.
 */
export function buildingMovesLeft(
  settings: Pick<GameSettings, "movesPerTurn">,
  turn: TurnState | null | undefined,
  playerId: string,
): number {
  if (!turn || turn.playerId !== playerId) return 0;
  if (turn.pendingAction || turn.phase === "actionPending") return 0;
  return movesLeft(settings, turn);
}

/** Whether a stack can be picked up at all right now (it can afford its cost). */
export function canLiftStack(
  set: Pick<PropertySet, "house" | "hotel">,
  movesAvailable: number,
): boolean {
  const cost = buildingStackCost(set);
  return cost > 0 && movesAvailable >= cost;
}

/** Why `cost` moves cannot be spent with `left` available, or null when they can. */
export function movesProblem(cost: number, left: number): string | null {
  if (left >= cost) return null;
  if (left <= 0) return "You have no moves left this turn";
  return `Moving a house and a hotel together takes ${cost} moves and you have ${left} left`;
}

function blockerFor(
  settings: Pick<GameSettings, "requireHouseBeforeHotel">,
  target: PropertySet,
  house: Card | null,
  hotel: Card | null,
): string | null {
  if (!isSetComplete(target)) return "Set is not complete";
  if (house && target.house) return "Set already has a house";
  if (hotel && target.hotel) return "Set already has a hotel";
  if (
    hotel &&
    settings.requireHouseBeforeHotel &&
    !house &&
    !target.house
  ) {
    return "Must have a house before placing a hotel";
  }
  return null;
}

/**
 * Why the stack holding `cardId` cannot go to `to`, or null when it can. The
 * messages are the server's, so a refusal reads the same wherever it comes from.
 */
export function buildingMoveProblem(
  player: Pick<ClientPlayer, "properties">,
  settings: Pick<GameSettings, "movesPerTurn" | "requireHouseBeforeHotel">,
  turn: TurnState | null | undefined,
  playerId: string,
  cardId: string,
  to: BuildingDestination,
): string | null {
  const source = setHoldingBuilding(player, cardId);
  if (!source) return "Card is not a house or hotel on your table";
  if (!turn || turn.playerId !== playerId) return "Not your turn";
  if (turn.pendingAction || turn.phase === "actionPending") {
    return "Must resolve pending action first";
  }

  const cost = buildingStackCost(source);
  const budget = movesProblem(cost, movesLeft(settings, turn));
  if (budget) return budget;

  if (to.kind === "bank") return null;
  if (
    to.color === PropertyColor.Railroad ||
    to.color === PropertyColor.Utility ||
    to.color === PropertyColor.Unassigned
  ) {
    return "Houses and hotels cannot go on Railroad, Utility or rainbow sets";
  }
  const candidates = player.properties.filter(
    (s) => s !== source && s.color === to.color,
  );
  if (candidates.length === 0 && to.color === source.color) {
    return "Already on that set";
  }
  let first: string | null = null;
  for (const set of candidates) {
    const blocker = blockerFor(settings, set, source.house, source.hotel);
    if (!blocker) return null;
    first ??= blocker;
  }
  return first ?? "Set is not complete";
}
