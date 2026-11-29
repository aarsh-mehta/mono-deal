import type {
  PendingAction,
  PendingWildcardAssignment,
  TurnState,
} from "../types/game";

/**
 * The wildcard this player is being asked to place, if any.
 *
 * The server keeps a queue: after a Force Deal, both players may owe one, and
 * the queue's first entry can belong to the other player. Looking only at the
 * first entry left the second player with no question on their screen at all
 * until the first had answered, and with nothing at all if the first never
 * could (somebody who had dropped out). The engine takes them in any order, so
 * each player is shown the first one that is theirs.
 */
export function myWildcardAssignment(
  turn: Pick<
    TurnState,
    "pendingWildcardAssignments" | "pendingWildcardAssignment"
  > | null | undefined,
  playerId: string,
): PendingWildcardAssignment | null {
  if (!turn) return null;
  const queue = turn.pendingWildcardAssignments ?? [];
  const mine = queue.find((a) => a.playerId === playerId);
  if (mine) return mine;
  // A state saved before there was a queue holds the one assignment alone.
  const single = turn.pendingWildcardAssignment;
  return single && single.playerId === playerId && queue.length === 0
    ? single
    : null;
}

/** What a reply to a pending action says it is answering (see the server's ActionRef). */
export function actionRef(action: PendingAction): {
  actionId?: string;
  chainDepth: number;
} {
  return {
    ...(action.id !== undefined ? { actionId: action.id } : {}),
    chainDepth: action.justSayNoChain?.depth ?? 0,
  };
}

/** Moves the current turn has left. */
export function movesLeft(
  settings: { movesPerTurn: number },
  turn: Pick<TurnState, "cardsPlayed"> | null | undefined,
): number {
  return Math.max(0, settings.movesPerTurn - (turn?.cardsPlayed ?? 0));
}
