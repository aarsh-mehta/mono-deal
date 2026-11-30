// PlayerBoard — slim presentation of a player's table:
//   header line (name + stats / subtitle)
//   PropertySetsRow with the bank as the first cell
//
// Used inside both ActiveOpponentTable (read-only) and YourTable (interactive).
// Replaces re-using <PlayerArea> for these slots, which carried the old
// hand+bank+stats chrome we don't want here.

import { memo } from "react";
import type {
  BuildingDestination,
  ClientPlayer,
  Card,
  PropertyColor,
  GameSettings,
} from "../../../types/game";
import { isSetComplete } from "../../../types/game";
import { PropertySetsRow } from "./TableObjects";
import type { TouchDropSpec } from "../../../utils/drop-zone";
import { useGameStore } from "../../../hooks/useGameStore";
import { useLatestCallback } from "../../../hooks/useLatestCallback";

interface PlayerBoardProps {
  player: ClientPlayer;
  isYou: boolean;
  isCurrentTurn: boolean;
  settings: GameSettings;
  draggingCard?: Card | null;
  onWildcardClick?: (card: Card, currentColor: PropertyColor) => void;
  onRearrangeProperty?: (
    cardId: string,
    toColor: PropertyColor,
    createNewSet?: boolean,
  ) => void;
  /** Move a house/hotel stack to another complete set or to the bank. */
  onMoveBuilding?: (cardId: string, to: BuildingDestination) => void;
  /** Moves the turn can still spend on moving buildings; a stack that costs more cannot be picked up. */
  buildingMovesLeft?: number;
  /** Fired when wildcard drag starts/ends (for parent to track draggingCard). */
  onDragActiveChange?: (isDragging: boolean, card: Card | null) => void;
  /** When true, sets render at the compact (smaller) scale. */
  compact?: boolean;
  /** When true, allow the row to wrap to multiple lines if it overflows.
   *  Defaults to false (single row, parent scrolls horizontally). */
  wrap?: boolean;
}

/**
 * Memoised: a server update changes one player's table at most, and the store
 * hands every unchanged player (and the settings) back with the same
 * identity, so only the board that changed re-renders. Callers pass stable
 * handlers (see useLatestCallback); a handler rebuilt each render re-renders
 * the board every time.
 */
export const PlayerBoard = memo(function PlayerBoard({
  player,
  isYou,
  isCurrentTurn,
  settings: _settings,
  draggingCard,
  onWildcardClick,
  onRearrangeProperty,
  onMoveBuilding,
  buildingMovesLeft,
  onDragActiveChange,
  compact = false,
  wrap = false,
}: PlayerBoardProps) {
  const useSocialistTheme = useGameStore((s) => s.useSocialistTheme);

  const bankCards = player.bank;

  // Drop handlers — only wired for "you" + relevant handlers provided.
  const canDropProp = isYou && isCurrentTurn;
  const canDropBank = isYou && isCurrentTurn;

  // The handlers below go to every PropertySetDisplay, which is memoised so
  // that a drag starting (draggingCard changes, this board re-renders) does
  // not re-render every card on the table. That only works if the handlers
  // keep their identity, but the ones passed in are rebuilt on every render
  // of the table, so each is wrapped to a stable function that calls the
  // latest one.
  const handleWildcardClick = useLatestCallback(onWildcardClick);
  const handleDragActiveChange = useLatestCallback(onDragActiveChange);

  // ── Pointer-based wildcard rearrangement ────────────────────────
  // When a wildcard is dragged from one property set to a drop zone,
  // dispatch the appropriate action.
  const handleWildcardDrop = useLatestCallback(
    (card: Card, _sourceColor: PropertyColor, targetSpec: TouchDropSpec) => {
      if (targetSpec.kind === "set" && onRearrangeProperty) {
        onRearrangeProperty(card.id, targetSpec.color as PropertyColor);
      }
      // "bank" and "new-set" targets are ignored for wildcard rearrangement —
      // use the tap → dialog flow for those less common operations.
    },
  );

  // ── Pointer-based house/hotel moves ─────────────────────────────
  // A dragged building lands on another set (move it there) or on the
  // bank. The server decides whether the move is legal (and moves a
  // hotel together with its house), so we only translate the drop zone.
  const handleBuildingDrop = useLatestCallback(
    (card: Card, targetSpec: TouchDropSpec) => {
      if (!onMoveBuilding) return;
      if (targetSpec.kind === "set") {
        onMoveBuilding(card.id, {
          kind: "set",
          color: targetSpec.color as PropertyColor,
        });
      } else if (targetSpec.kind === "bank") {
        onMoveBuilding(card.id, { kind: "bank" });
      }
      // "new-set" is ignored: a building can't start a set of its own.
    },
  );

  return (
    <div>
      <PropertySetsRow
        sets={player.properties}
        bank={bankCards}
        align="center"
        compact={compact}
        wrap={wrap}
        isYou={isYou}
        isCurrentTurn={isCurrentTurn}
        useSocialistTheme={useSocialistTheme}
        onWildcardClick={handleWildcardClick}
        onWildcardDrop={handleWildcardDrop}
        onBuildingDrop={handleBuildingDrop}
        buildingMovesLeft={buildingMovesLeft}
        onDragActiveChange={handleDragActiveChange}
        touchDropEnabled={canDropProp || canDropBank}
        // Show the "+ NEW" drop slot only while a drag is in flight
        // so it doesn't clutter the row at rest.
        isDragInProgress={!!draggingCard}
      />
    </div>
  );
});

/**
 * Compute a player's "complete sets" count, respecting the allowDuplicateSets
 * setting. Used by board headers.
 */
export function completeSetsCount(
  player: ClientPlayer,
  allowDuplicateSets: boolean,
): number {
  const completes = player.properties.filter(isSetComplete);
  if (allowDuplicateSets) return completes.length;
  return new Set(completes.map((s) => s.color)).size;
}
