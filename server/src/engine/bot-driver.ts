import { type GameState, GamePhase } from "../models/types.ts";
import type { GameEngine } from "./game-engine.ts";
import type { BotPlayer } from "./bot.ts";

export interface BotDriverDeps {
  getRoom(code: string): GameState | null;
  engine: GameEngine;
  bot: BotPlayer;
  /** Called after every bot move: broadcast state and check for a win. */
  onChange(code: string): void;
  /** Wait before retrying after the loop throws. Default 1000; tests pass 0. */
  retryDelayMs?: number;
}

/**
 * Drives bot seats for every room: answers pending actions owed by bots,
 * assigns their received wildcards, and plays their turns. One loop runs per
 * room at a time; a check that arrives while a loop runs is queued and run
 * when it finishes.
 */
export function createBotDriver(deps: BotDriverDeps): {
  check(code: string): Promise<void>;
  idle(code: string): Promise<void>;
} {
  const { engine, bot: botPlayer } = deps;
  const botTurnLocks = new Map<string, boolean>();
  const pendingBotChecks = new Set<string>();
  const running = new Map<string, Promise<void>>();

  async function checkBotTurn(roomCode: string): Promise<void> {
    if (botTurnLocks.get(roomCode)) {
      pendingBotChecks.add(roomCode);
      return;
    }
    botTurnLocks.set(roomCode, true);

    try {
      const loop = runBotTurnLoop(roomCode);
      running.set(roomCode, loop);
      await loop;
    } finally {
      botTurnLocks.delete(roomCode);
      running.delete(roomCode);
      if (pendingBotChecks.has(roomCode)) {
        pendingBotChecks.delete(roomCode);
        checkBotTurn(roomCode);
      }
    }
  }

  async function runBotTurnLoop(roomCode: string): Promise<void> {
    const MAX_ITERATIONS = 50;

    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const game = deps.getRoom(roomCode);
      if (!game || game.phase !== GamePhase.Playing) return;

      if (
        game.turn?.pendingWildcardAssignments &&
        game.turn.pendingWildcardAssignments.length > 0
      ) {
        const assignment = game.turn.pendingWildcardAssignments[0]!;
        const bot = game.players.find((p) => p.id === assignment.playerId);
        if (bot?.isBot) {
          const botSpeed = game.settings?.botSpeed ?? "normal";
          if (botSpeed !== "instant") {
            const baseDelay = Math.max(
              600,
              1800 -
                (game.players.filter((p) => p.connected).length - 2) * 300,
            );
            let delay = baseDelay + Math.random() * 600;
            if (botSpeed === "slow") delay *= 2;
            if (botSpeed === "fast") delay *= 0.5;
            await new Promise((resolve) => setTimeout(resolve, delay));
          }

          if (game.phase !== GamePhase.Playing) return;

          const color = assignment.availableColors[0];
          if (color) {
            try {
              engine.assignReceivedWildcard(
                game,
                bot.id,
                assignment.cardId,
                color,
              );
              deps.onChange(roomCode);
            } catch (e) {
              console.error(
                `[Bot] wildcard assignment failed for ${bot.name}:`,
                e,
              );
            }
          }
          continue;
        }
        return;
      }

      if (game.turn?.pendingAction) {
        const action = game.turn.pendingAction;
        const playerCount = game.players.filter((p) => p.connected).length;

        let botsToRespond = action.targetPlayerIds
          .filter((pid) => !action.respondedPlayerIds.includes(pid))
          .map((pid) => game.players.find((pl) => pl.id === pid))
          .filter((p) => p?.isBot);

        if (action.justSayNoChain && botsToRespond.length === 0) {
          const chainTargetId = action.justSayNoChain.targetPlayerId;

          const sourcePlayer = game.players.find(
            (p) => p.id === action.sourcePlayerId,
          );
          if (sourcePlayer?.isBot && sourcePlayer.id !== chainTargetId) {
            botsToRespond = [sourcePlayer];
          }

          if (botsToRespond.length === 0) {
            const initiatorId = action.justSayNoChain.initiatorTargetId;
            const botTarget = game.players.find(
              (p) => p.id === initiatorId && p.isBot && p.id !== chainTargetId,
            );
            if (botTarget) {
              botsToRespond = [botTarget];
            }
          }
        }

        if (botsToRespond.length === 0) return;

        for (const bot of botsToRespond) {
          if (!bot) continue;
          if (game.phase !== GamePhase.Playing) return;

          const botSpeed = game.settings?.botSpeed ?? "normal";
          if (botSpeed !== "instant") {
            const baseDelay = Math.max(600, 1800 - (playerCount - 2) * 300);
            let delay = baseDelay + Math.random() * 600;
            if (botSpeed === "slow") delay *= 2;
            if (botSpeed === "fast") delay *= 0.5;
            await new Promise((resolve) => setTimeout(resolve, delay));
          }

          if (game.phase !== GamePhase.Playing) return;

          try {
            botPlayer.respondToAction(game, bot.id);
          } catch (e) {
            console.error(`[Bot] respondToAction failed for ${bot.name}:`, e);
            try {
              engine.respondAcceptAction(game, bot.id);
            } catch {}
          }

          // Safety: if pending action still exists and this bot still hasn't
          // responded, force-accept to prevent stuck turns
          const currentAction = game.turn?.pendingAction;
          if (
            currentAction &&
            !currentAction.respondedPlayerIds.includes(bot.id) &&
            currentAction.targetPlayerIds.includes(bot.id)
          ) {
            console.warn(`[Bot] ${bot.name} failed to respond, force-accepting`);
            try {
              engine.respondAcceptAction(game, bot.id);
            } catch {}
          }

          deps.onChange(roomCode);
        }

        continue;
      }

      const currentPlayer = game.players[game.currentPlayerIndex];
      if (!currentPlayer?.isBot) return;

      const botSpeed = game.settings?.botSpeed ?? "normal";
      if (botSpeed !== "instant") {
        const playerCount = game.players.filter((p) => p.connected).length;
        const baseDelay = Math.max(400, 1000 - (playerCount - 2) * 150);
        let initialDelay = baseDelay + Math.random() * 300;
        if (botSpeed === "slow") initialDelay *= 2;
        if (botSpeed === "fast") initialDelay *= 0.5;
        await new Promise((resolve) => setTimeout(resolve, initialDelay));
      }

      if (game.phase !== GamePhase.Playing) return;

      try {
        await botPlayer.playTurnAsync(game, currentPlayer.id, () => {
          deps.onChange(roomCode);
        });
      } catch (e) {
        console.error(
          `[Bot] playTurnAsync failed for ${currentPlayer.name}:`,
          e,
        );
        try {
          engine.endTurn(game, currentPlayer.id);
        } catch {}
      }

      deps.onChange(roomCode);
    }
  }

  return {
    check: checkBotTurn,
    async idle(code: string): Promise<void> {
      // A finishing loop may start a queued one, so keep waiting until no
      // loop is running and none is queued.
      while (botTurnLocks.get(code) || pendingBotChecks.has(code)) {
        await (running.get(code) ?? Promise.resolve()).catch(() => {});
      }
    },
  };
}
