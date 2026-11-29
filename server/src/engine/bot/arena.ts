import {
  type GameSettings,
  type GameState,
  type PendingWildcardAssignment,
  GamePhase,
  type PropertyColor,
} from "../../models/types.ts";
import { createBotDriver } from "../bot-driver.ts";
import { GameEngine } from "../game-engine.ts";
import { LegacyBot } from "./legacy.ts";
import { PlannerBot, botStats } from "./planner-bot.ts";
import { planTurn } from "./planner.ts";
import { simStats } from "./simulate.ts";
import { seeded } from "./test-helpers.ts";
import type { BotStrategy } from "./types.ts";

export interface ArenaOptions {
  games: number;
  players: number;
  seed: number;
  /** Settings for every game, or "matrix" to draw them from the settings region per game. */
  settings?: Partial<GameSettings> | "matrix";
  /** Called with each game after it ends or is stopped, for diagnosing a stall. */
  inspect?: (game: GameState, plannerId: string | undefined) => void;
  /** Index of the first game (default 0), to replay one game of a longer run. */
  first?: number;
  /** Everybody plays the old bot (no planner), to see how it fares under the same settings. */
  allLegacy?: boolean;
  /** Bot moves in one game before it is stopped and counted as a stall (default 3000; a game is about 200). */
  maxMoves?: number;
}

export interface ArenaResult {
  games: number;
  /** Games somebody won. */
  finished: number;
  plannerWins: number;
  /** plannerWins out of finished games. */
  winRate: number;
  ci95: [number, number];
  meanTurns: number;
  /** Games stopped at the move budget without a winner. */
  stalls: number;
  /** Which games those were, with their settings, so a stall can be replayed. */
  stalledGames: { game: number; settings: Partial<GameSettings> }[];
  /** Errors the bot driver logged. */
  exceptions: number;
  /** Times the planner gave up and the old bot played for it (should be 0). */
  fallbacks: number;
  rejectedCandidates: number;
  decisionMs: { p50: number; p90: number; max: number };
}

/** The 95% Wilson interval for `wins` out of `n`. */
export function wilson95(wins: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/** Sends each seat's calls to the strategy that plays it. */
class RoutedBot implements BotStrategy {
  constructor(private readonly byPlayer: Map<string, BotStrategy>) {}
  private of(id: string): BotStrategy {
    return this.byPlayer.get(id)!;
  }
  playTurnAsync(state: GameState, botId: string, onStateChange?: () => void) {
    return this.of(botId).playTurnAsync(state, botId, onStateChange);
  }
  playTurn(state: GameState, botId: string) {
    this.of(botId).playTurn(state, botId);
  }
  respondToAction(state: GameState, botId: string) {
    this.of(botId).respondToAction(state, botId);
  }
  chooseWildcardColor(state: GameState, botId: string, a: PendingWildcardAssignment): PropertyColor {
    return this.of(botId).chooseWildcardColor(state, botId, a);
  }
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}
const int = (rng: () => number, lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

/** Settings a real game can finish under (the bot design's settings region). */
function regionSettings(rng: () => number): Partial<GameSettings> {
  return {
    movesPerTurn: int(rng, 1, 5),
    maxHandSize: pick(rng, [3, 7, 999]),
    drawCardsPerTurn: int(rng, 1, 5),
    setsToWin: int(rng, 1, 4),
    moneyGoal: pick(rng, [0, 15, 30, 60]),
    deckCount: int(rng, 1, 4),
    requireHouseBeforeHotel: rng() < 0.5,
    wildcardFlipCountsAsMove: rng() < 0.5,
    allowDuplicateSets: rng() < 0.5,
  };
}

const quantile = (xs: number[], q: number) =>
  xs.length === 0 ? 0 : [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * q) - 1)]!;

/**
 * Self-play: in every game one seat is the planner and the rest are the old
 * bot; the planner's seat rotates. Games are seeded, so a result can be
 * reproduced, and run through the same bot driver the server uses.
 */
export async function runArena(options: ArenaOptions): Promise<ArenaResult> {
  const maxMoves = options.maxMoves ?? 3000;
  const realRandom = Math.random;
  const realError = console.error;
  let exceptions = 0;
  console.error = () => {
    exceptions++;
  };
  const decisionTimes: number[] = [];
  const rejectedBefore = simStats.rejected;
  const fallbacksBefore = botStats.fallbacks;
  const realWarn = console.warn;
  console.warn = () => {};
  let plannerWins = 0;
  let finished = 0;
  const stalledGames: ArenaResult["stalledGames"] = [];
  let turns = 0;

  try {
    for (let g = options.first ?? 0; g < (options.first ?? 0) + options.games; g++) {
      const rng = seeded(options.seed * 100_003 + g);
      Math.random = rng;
      const engine = new GameEngine();
      const code = `ARENA${g}`;
      const game = engine.createGame(code);
      const extra = options.settings === "matrix" ? regionSettings(rng) : (options.settings ?? {});
      Object.assign(game.settings, extra, { botSpeed: "instant", turnTimer: 0 });

      const plannerSeat = options.allLegacy ? -1 : g % options.players;
      const planner = new PlannerBot(engine, {
        plan: async (...args) => {
          const start = performance.now();
          try {
            return await planTurn(...args);
          } finally {
            decisionTimes.push(performance.now() - start);
          }
        },
      });
      const legacy = new LegacyBot(engine);
      const strategies = new Map<string, BotStrategy>();
      for (let seat = 0; seat < options.players; seat++) {
        const p = engine.addPlayer(game, `Seat${seat}`);
        p.isBot = true;
        strategies.set(p.id, seat === plannerSeat ? planner : legacy);
      }
      engine.startGame(game);

      let lastTurn = "";
      let moves = 0;
      // Past the move budget the room "disappears", which ends the driver's loop.
      const driver = createBotDriver({
        getRoom: (c) => (c === code && moves <= maxMoves ? game : null),
        engine,
        bot: new RoutedBot(strategies),
        onChange: () => {
          moves++;
          const key = `${game.currentPlayerIndex}:${game.turn?.playerId}`;
          if (key !== lastTurn && game.turn) {
            lastTurn = key;
            turns++;
          }
        },
        retryDelayMs: 0,
      });

      await driver.check(code);
      await driver.idle(code);
      options.inspect?.(game, [...strategies].find(([, s]) => s === planner)?.[0]);
      if (game.phase === GamePhase.Finished && game.winner) {
        finished++;
        if (game.winner === [...strategies].find(([, s]) => s === planner)?.[0]) plannerWins++;
      } else {
        stalledGames.push({ game: g, settings: { ...game.settings } });
      }
    }
  } finally {
    Math.random = realRandom;
    console.error = realError;
    console.warn = realWarn;
  }

  return {
    games: options.games,
    finished,
    plannerWins,
    winRate: finished === 0 ? 0 : plannerWins / finished,
    ci95: wilson95(plannerWins, finished),
    meanTurns: options.games === 0 ? 0 : turns / options.games,
    stalls: stalledGames.length,
    stalledGames,
    exceptions,
    fallbacks: botStats.fallbacks - fallbacksBefore,
    rejectedCandidates: simStats.rejected - rejectedBefore,
    decisionMs: {
      p50: quantile(decisionTimes, 0.5),
      p90: quantile(decisionTimes, 0.9),
      max: Math.max(0, ...decisionTimes),
    },
  };
}
