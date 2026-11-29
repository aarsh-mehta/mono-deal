import { type GameState, GamePhase, type PropertyColor } from "../models/types.ts";
import type { GameEngine } from "./game-engine.ts";
import type { BotStrategy } from "./bot/types.ts";

export interface BotDriverDeps {
  getRoom(code: string): GameState | null;
  engine: GameEngine;
  bot: BotStrategy;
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
  const retryDelayMs = deps.retryDelayMs ?? 1000;
  const MAX_RETRIES = 3;
  const botTurnLocks = new Map<string, boolean>();
  const pendingBotChecks = new Set<string>();
  const running = new Map<string, Promise<boolean>>();
  /** Checks scheduled to run after retryDelayMs. */
  const scheduled = new Map<string, Promise<void>>();
  /** Loop runs in a row that threw, per room. */
  const failures = new Map<string, number>();

  async function checkBotTurn(roomCode: string): Promise<void> {
    if (botTurnLocks.get(roomCode)) {
      pendingBotChecks.add(roomCode);
      return;
    }
    botTurnLocks.set(roomCode, true);

    try {
      const loop = runBotTurnLoop(roomCode);
      running.set(roomCode, loop);
      const finished = await loop;
      failures.delete(roomCode);
      if (!finished) {
        // Hit MAX_ITERATIONS with work possibly left: come back rather than
        // leave the room waiting on the turn watchdog.
        retryLater(roomCode);
      }
    } catch (e) {
      const count = (failures.get(roomCode) ?? 0) + 1;
      if (count <= MAX_RETRIES) {
        failures.set(roomCode, count);
        console.error(
          `[Bot] loop failed in ${roomCode} (retry ${count}/${MAX_RETRIES}):`,
          e,
        );
        retryLater(roomCode);
      } else {
        failures.delete(roomCode);
        console.error(`[Bot] loop failed in ${roomCode}, giving up:`, e);
      }
    } finally {
      botTurnLocks.delete(roomCode);
      running.delete(roomCode);
      if (pendingBotChecks.has(roomCode)) {
        pendingBotChecks.delete(roomCode);
        checkBotTurn(roomCode);
      }
    }
  }

  /** Run another check after retryDelayMs, unless one is already waiting. */
  function retryLater(roomCode: string): void {
    if (scheduled.has(roomCode)) return;
    const retry = new Promise<void>((resolve) =>
      setTimeout(resolve, retryDelayMs),
    ).then(() => {
      scheduled.delete(roomCode);
      return checkBotTurn(roomCode);
    });
    scheduled.set(roomCode, retry);
  }

  /**
   * Play every bot move the room is waiting on. Resolves true when it stopped
   * because nothing is left for a bot to do, false when it hit the cap.
   */
  async function runBotTurnLoop(roomCode: string): Promise<boolean> {
    const MAX_ITERATIONS = 50;

    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const game = deps.getRoom(roomCode);
      if (!game || game.phase !== GamePhase.Playing) return true;

      if (
        game.turn?.pendingWildcardAssignments &&
        game.turn.pendingWildcardAssignments.length > 0
      ) {
        // The first one a bot has to place, wherever it sits in the queue: a
        // person's wildcard ahead of it does not hold the bot's up (the engine
        // takes them in any order), and the person's own prompt appears
        // regardless of which one is first.
        const assignment = game.turn.pendingWildcardAssignments.find(
          (a) => game.players.find((p) => p.id === a.playerId)?.isBot,
        );
        const bot = assignment
          ? game.players.find((p) => p.id === assignment.playerId)
          : undefined;
        if (assignment && bot?.isBot) {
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

          if (game.phase !== GamePhase.Playing) return true;

          // Its choice first; if that cannot be placed (or it has none), any
          // colour the card may take. Looping on a choice that keeps being
          // refused would leave the table waiting on this bot for good.
          let color: PropertyColor | undefined;
          try {
            color = botPlayer.chooseWildcardColor(game, bot.id, assignment);
          } catch (e) {
            console.error(`[Bot] wildcard colour failed for ${bot.name}:`, e);
          }
          const tries = [
            ...(color ? [color] : []),
            ...assignment.availableColors.filter((c) => c !== color),
          ];
          let placed = false;
          for (const candidate of tries) {
            try {
              engine.assignReceivedWildcard(
                game,
                bot.id,
                assignment.cardId,
                candidate,
              );
              placed = true;
              break;
            } catch (e) {
              console.error(
                `[Bot] wildcard assignment failed for ${bot.name}:`,
                e,
              );
            }
          }
          if (placed) {
            deps.onChange(roomCode);
          } else if (engine.healTurn(game)) {
            // Nothing could place it, so the engine drops what can never be placed.
            deps.onChange(roomCode);
          } else {
            return true;
          }
          continue;
        }
        return true;
      }

      if (game.turn?.pendingAction) {
        const action = game.turn.pendingAction;
        const playerCount = game.players.filter((p) => p.connected).length;

        // During a Just Say No chain only the chain participant who did not
        // just play may answer; other targets wait for the chain to settle.
        // Asking them (or the target who just said no) makes no progress.
        let botsToRespond = action.justSayNoChain
          ? []
          : action.targetPlayerIds
              .filter((pid) => !action.respondedPlayerIds.includes(pid))
              .map((pid) => game.players.find((pl) => pl.id === pid))
              .filter((p) => p?.isBot);

        if (action.justSayNoChain) {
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

        if (botsToRespond.length === 0) return true;

        for (const bot of botsToRespond) {
          if (!bot) continue;
          if (game.phase !== GamePhase.Playing) return true;

          const botSpeed = game.settings?.botSpeed ?? "normal";
          if (botSpeed !== "instant") {
            const baseDelay = Math.max(600, 1800 - (playerCount - 2) * 300);
            let delay = baseDelay + Math.random() * 600;
            if (botSpeed === "slow") delay *= 2;
            if (botSpeed === "fast") delay *= 0.5;
            await new Promise((resolve) => setTimeout(resolve, delay));
          }

          if (game.phase !== GamePhase.Playing) return true;

          try {
            botPlayer.respondToAction(game, bot.id);
          } catch (e) {
            console.error(`[Bot] respondToAction failed for ${bot.name}:`, e);
            try {
              engine.settleFor(game, bot.id);
            } catch {}
          }

          // Safety: if pending action still exists and this bot still hasn't
          // responded, force-accept to prevent stuck turns. A bot that just
          // said no has answered; it is waiting on the other side.
          const currentAction = game.turn?.pendingAction;
          if (
            currentAction &&
            !currentAction.respondedPlayerIds.includes(bot.id) &&
            currentAction.targetPlayerIds.includes(bot.id) &&
            currentAction.justSayNoChain?.targetPlayerId !== bot.id
          ) {
            console.warn(`[Bot] ${bot.name} failed to respond, settling for it`);
            try {
              engine.settleFor(game, bot.id);
            } catch {}
          }

          deps.onChange(roomCode);
        }

        continue;
      }

      const currentPlayer = game.players[game.currentPlayerIndex];
      if (!currentPlayer?.isBot) return true;

      const botSpeed = game.settings?.botSpeed ?? "normal";
      if (botSpeed !== "instant") {
        const playerCount = game.players.filter((p) => p.connected).length;
        const baseDelay = Math.max(400, 1000 - (playerCount - 2) * 150);
        let initialDelay = baseDelay + Math.random() * 300;
        if (botSpeed === "slow") initialDelay *= 2;
        if (botSpeed === "fast") initialDelay *= 0.5;
        await new Promise((resolve) => setTimeout(resolve, initialDelay));
      }

      if (game.phase !== GamePhase.Playing) return true;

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

    console.warn(
      `[Bot] ${roomCode} hit ${MAX_ITERATIONS} iterations, checking again`,
    );
    return false;
  }

  return {
    check: checkBotTurn,
    async idle(code: string): Promise<void> {
      // A finishing loop may start a queued one or schedule a retry, so
      // keep waiting until no loop is running, queued or scheduled.
      while (
        botTurnLocks.get(code) ||
        pendingBotChecks.has(code) ||
        scheduled.has(code)
      ) {
        // The loop's own failure is check()'s to handle, not idle()'s.
        await (
          running.get(code) ??
          scheduled.get(code) ??
          Promise.resolve()
        ).catch(() => {});
      }
    },
  };
}
