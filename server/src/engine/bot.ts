import type {
  GameState,
  PendingWildcardAssignment,
  PropertyColor,
} from "../models/types.ts";
import type { GameEngine } from "./game-engine.ts";
import { LegacyBot } from "./bot/legacy.ts";
import { PlannerBot } from "./bot/planner-bot.ts";
import type { BotStrategy, BotStrategyName } from "./bot/types.ts";

/** How each named strategy is built. */
const registry: Record<BotStrategyName, (engine: GameEngine) => BotStrategy> = {
  legacy: (engine) => new LegacyBot(engine),
  planner: (engine) => new PlannerBot(engine),
};

/**
 * A name from an option or BOT_STRATEGY. Unset means the planner; a value that
 * is not a strategy (a typo) means legacy, the safe one.
 */
function resolveStrategyName(requested?: string): BotStrategyName {
  const name = requested ?? process.env.BOT_STRATEGY;
  if (!name) return "planner";
  return name === "planner" ? "planner" : "legacy";
}

/**
 * The bot the rest of the server talks to. It holds no logic of its own: every
 * call goes to the strategy picked at construction.
 */
export class BotPlayer implements BotStrategy {
  private strategy: BotStrategy;

  constructor(
    engine: GameEngine,
    options: { strategy?: BotStrategyName; impl?: BotStrategy } = {},
  ) {
    this.strategy =
      options.impl ?? registry[resolveStrategyName(options.strategy)](engine);
  }

  playTurnAsync(
    state: GameState,
    botPlayerId: string,
    onStateChange?: () => void,
  ): Promise<void> {
    return this.strategy.playTurnAsync(state, botPlayerId, onStateChange);
  }

  playTurn(state: GameState, botPlayerId: string): void {
    this.strategy.playTurn(state, botPlayerId);
  }

  respondToAction(state: GameState, botPlayerId: string): void {
    this.strategy.respondToAction(state, botPlayerId);
  }

  chooseWildcardColor(
    state: GameState,
    botPlayerId: string,
    assignment: PendingWildcardAssignment,
  ): PropertyColor {
    return this.strategy.chooseWildcardColor(state, botPlayerId, assignment);
  }
}
