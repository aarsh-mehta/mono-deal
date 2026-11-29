import type {
  GameState,
  PendingWildcardAssignment,
  PropertyColor,
} from "../../models/types.ts";

export type BotStrategyName = "legacy" | "planner";

/** What the room's bot driver and the websocket layer need from a bot. */
export interface BotStrategy {
  playTurnAsync(
    state: GameState,
    botId: string,
    onStateChange?: () => void,
  ): Promise<void>;
  playTurn(state: GameState, botId: string): void;
  respondToAction(state: GameState, botId: string): void;
  chooseWildcardColor(
    state: GameState,
    botId: string,
    assignment: PendingWildcardAssignment,
  ): PropertyColor;
}
