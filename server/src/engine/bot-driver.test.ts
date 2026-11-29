import { describe, it, expect, afterEach, spyOn, type Mock } from "bun:test";
import { GameEngine } from "./game-engine.ts";
import { BotPlayer } from "./bot.ts";
import { createBotDriver } from "./bot-driver.ts";
import type { BotStrategyName } from "./bot/types.ts";
import { botStats } from "./bot/planner-bot.ts";
import {
  CardType,
  GamePhase,
  PropertyColor,
  TurnPhase,
  type GameSettings,
  type GameState,
  type PendingAction,
  isSetComplete,
} from "../models/types.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Small seeded PRNG so a failing game can be replayed from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const realRandom = Math.random;
const consoleSpies: Mock<(...args: unknown[]) => void>[] = [];
afterEach(() => {
  Math.random = realRandom;
  for (const spy of consoleSpies.splice(0)) spy.mockRestore();
});

/** Swallow (and record) what the driver logs on purpose in a test. */
function quiet(method: "error" | "warn"): Mock<(...args: unknown[]) => void> {
  const spy = spyOn(console, method).mockImplementation(() => {});
  consoleSpies.push(spy);
  return spy;
}

function int(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function randomSettings(rng: () => number): GameSettings {
  return {
    movesPerTurn: int(rng, 1, 5),
    maxHandSize: pick(rng, [3, 7, 999]),
    drawCardsPerTurn: int(rng, 1, 5),
    setsToWin: int(rng, 1, 3),
    moneyGoal: pick(rng, [0, 15, 30]),
    deckCount: int(rng, 1, 2),
    requireHouseBeforeHotel: rng() < 0.5,
    wildcardFlipCountsAsMove: rng() < 0.5,
    allowDuplicateSets: rng() < 0.5,
    botSpeed: "instant",
    turnTimer: 0,
  };
}

/** The settings a real game can finish under (see the bot design's settings region). */
function regionSettings(rng: () => number): GameSettings {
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
    botSpeed: "instant",
    turnTimer: 0,
  };
}

function isBot(game: GameState, id: string | undefined): boolean {
  return !!id && !!game.players.find((p) => p.id === id)?.isBot;
}

/**
 * Who has to act on the pending action next. During a Just Say No chain only
 * the chain participant who did not just play is owed a reply (everyone else
 * waits on the chain); otherwise every target that has not responded.
 */
function owingAction(game: GameState): string[] {
  const action = game.turn?.pendingAction;
  if (!action) return [];
  const chain = action.justSayNoChain;
  if (chain) {
    return [action.sourcePlayerId, chain.initiatorTargetId].filter(
      (id) => id !== chain.targetPlayerId,
    );
  }
  return action.targetPlayerIds.filter(
    (id) => !action.respondedPlayerIds.includes(id),
  );
}

/** True when nothing in the game is waiting on a bot. */
function noBotOwesAction(game: GameState): boolean {
  if (game.phase !== GamePhase.Playing) return true;
  const turn = game.turn;
  if (!turn) return true;

  // The driver places a bot's wildcard wherever it sits in the queue.
  const queued = turn.pendingWildcardAssignments ?? [];
  if (queued.length > 0) return !queued.some((a) => isBot(game, a.playerId));

  if (turn.pendingAction) {
    return !owingAction(game).some((id) => isBot(game, id));
  }

  return !isBot(game, turn.playerId);
}

/**
 * Whether the person's own screen offers them something to do: the wildcard
 * they are asked to place (wherever it sits in the queue), an action waiting
 * on them (a payment, an accept, the answer to a Just Say No), or their turn
 * to play. These are the client's rules (ActionPrompt, GameTable). A table
 * where no bot owes anything and this is false is waiting on nobody.
 */
function humanCanAct(game: GameState, humanId: string): boolean {
  const turn = game.turn;
  if (game.phase !== GamePhase.Playing || !turn) return true;
  if ((turn.pendingWildcardAssignments ?? []).some((a) => a.playerId === humanId)) {
    return true;
  }
  const action = turn.pendingAction;
  if (action) {
    const chain = action.justSayNoChain;
    if (chain) {
      return (
        chain.targetPlayerId !== humanId &&
        (action.sourcePlayerId === humanId || chain.initiatorTargetId === humanId)
      );
    }
    return (
      action.targetPlayerIds.includes(humanId) &&
      !action.respondedPlayerIds.includes(humanId)
    );
  }
  return turn.playerId === humanId && turn.phase === TurnPhase.Play;
}

/** A table no bot owes anything on and the person cannot act on either: it would wait for good. */
function waitingOnNobody(game: GameState, humanId: string): boolean {
  return (
    game.phase === GamePhase.Playing &&
    noBotOwesAction(game) &&
    !humanCanAct(game, humanId)
  );
}

/** Lets the human seat take one step, the way a person would. */
function standInAct(
  game: GameState,
  engine: GameEngine,
  bot: BotPlayer,
  humanId: string,
): void {
  const turn = game.turn;
  if (game.phase !== GamePhase.Playing || !turn) return;

  const queued = turn.pendingWildcardAssignments ?? [];
  if (queued.length > 0) {
    const mine = queued.find((a) => a.playerId === humanId);
    if (mine?.availableColors[0]) {
      engine.assignReceivedWildcard(
        game,
        humanId,
        mine.cardId,
        mine.availableColors[0],
      );
    }
    return;
  }

  if (turn.pendingAction) {
    if (owingAction(game).includes(humanId)) {
      bot.respondToAction(game, humanId);
    }
    return;
  }

  if (turn.playerId === humanId) bot.playTurn(game, humanId);
}

function describeState(game: GameState): string {
  const turn = game.turn;
  return JSON.stringify({
    turnPlayer: game.players.findIndex((p) => p.id === turn?.playerId),
    turnPhase: turn?.phase,
    pendingAction: turn?.pendingAction && {
      ...turn.pendingAction,
      seats: game.players.map((p) => ({ bot: !!p.isBot })),
      sourceSeat: game.players.findIndex(
        (p) => p.id === turn.pendingAction!.sourcePlayerId,
      ),
    },
    wildcards: turn?.pendingWildcardAssignments?.length ?? 0,
  });
}

function setupGame(
  rng: () => number,
  strategy: BotStrategyName = "legacy",
  options: { settings?: GameSettings; maxBots?: number } = {},
) {
  const engine = new GameEngine();
  const bot = new BotPlayer(engine, { strategy });
  const code = "STRESS";
  const game = engine.createGame(code);
  game.settings = options.settings ?? randomSettings(rng);
  const botCount = int(rng, 1, options.maxBots ?? 3);
  const humanSeat = int(rng, 0, botCount);
  let humanId = "";
  for (let seat = 0; seat <= botCount; seat++) {
    const name = seat === humanSeat ? "Human" : `Bot${seat}`;
    const p = engine.addPlayer(game, name);
    if (seat === humanSeat) humanId = p.id;
    else p.isBot = true;
  }
  engine.startGame(game);
  const driver = createBotDriver({
    getRoom: (c) => (c === code ? game : null),
    engine,
    bot,
    onChange: () => {},
    retryDelayMs: 0,
  });
  return { engine, bot, code, game, humanId, driver };
}

/**
 * A started game with the given seats (seat 0 has the turn) and a driver for
 * it. Nobody holds a Just Say No, so bot answers are predictable.
 */
function tableGame(
  seats: ("bot" | "human")[],
  overrides: Partial<Parameters<typeof createBotDriver>[0]> = {},
  settings: Partial<GameSettings> = {},
  seed = 7,
  strategy: BotStrategyName = "legacy",
) {
  Math.random = mulberry32(seed);
  const engine = new GameEngine();
  const bot = new BotPlayer(engine, { strategy });
  const code = "TABLE";
  const game = engine.createGame(code);
  game.settings = {
    ...game.settings,
    ...settings,
    botSpeed: "instant",
    turnTimer: 0,
  };
  const players = seats.map((kind, i) => {
    const p = engine.addPlayer(game, `${kind}${i}`);
    p.isBot = kind === "bot";
    return p;
  });
  engine.startGame(game);
  for (const p of players) {
    p.hand = p.hand.filter((c) => c.type !== CardType.JustSayNo);
  }
  const driver = createBotDriver({
    getRoom: (c) => (c === code ? game : null),
    engine,
    bot,
    onChange: () => {},
    retryDelayMs: 0,
    ...overrides,
  });
  return { engine, bot, code, game, players, driver };
}

/** Put an action on the table as if its source had just played it. */
function pend(game: GameState, action: PendingAction): void {
  game.turn!.pendingAction = action;
  game.turn!.phase = TurnPhase.ActionPending;
}

async function settle(
  driver: ReturnType<typeof createBotDriver>,
  code: string,
): Promise<void> {
  await driver.check(code);
  await driver.idle(code);
}

// ---------------------------------------------------------------------------

describe("bot driver", () => {
  it("asks the bot source to answer a bot target's Just Say No", async () => {
    // Seed 47 of the stress test: a bot sly-deals another bot, which says no.
    // The driver kept asking the target (who is waiting) and never the source.
    const { code, game, players, driver } = tableGame(["bot", "human", "bot"]);
    const [source, , target] = players;
    pend(game, {
      type: "slyDeal",
      sourcePlayerId: source!.id,
      targetPlayerIds: [target!.id],
      respondedPlayerIds: [],
      selectedCards: { targetCardId: "card_none" },
      justSayNoChain: {
        targetPlayerId: target!.id,
        initiatorTargetId: target!.id,
        depth: 1,
      },
    });

    await settle(driver, code);

    expect(noBotOwesAction(game)).toBe(true);
    expect(game.turn?.playerId).toBe(players[1]!.id);
  });

  it("asks the bot source to answer a human's Just Say No when other bots are still to pay", async () => {
    // A bot's birthday: the human says no while another bot target has not
    // paid. That bot can't act until the chain is settled by the source.
    const { code, game, players, driver } = tableGame(["bot", "human", "bot"]);
    const [source, human, other] = players;
    pend(game, {
      type: "birthday",
      sourcePlayerId: source!.id,
      targetPlayerIds: [human!.id, other!.id],
      respondedPlayerIds: [],
      amount: 2,
      justSayNoChain: {
        targetPlayerId: human!.id,
        initiatorTargetId: human!.id,
        depth: 1,
      },
    });

    await settle(driver, code);

    expect(noBotOwesAction(game)).toBe(true);
    expect(game.turn?.playerId).toBe(human!.id);
  });

  it("assigns the colour the bot chooses for a received wildcard", async () => {
    const { code, game, players, bot, driver } = tableGame(["bot", "human"]);
    const botPlayer = players[0]!;
    const wildcard = {
      id: "wc_choice",
      type: CardType.PropertyWildcard,
      value: 3,
      colors: [PropertyColor.Red, PropertyColor.Yellow],
    };
    botPlayer.properties.push({
      color: PropertyColor.Unassigned,
      cards: [wildcard],
      house: null,
      hotel: null,
    });
    game.turn!.pendingWildcardAssignments = [
      {
        playerId: botPlayer.id,
        cardId: wildcard.id,
        availableColors: [PropertyColor.Red, PropertyColor.Yellow],
      },
    ];
    game.turn!.phase = TurnPhase.ActionPending;
    bot.chooseWildcardColor = () => PropertyColor.Yellow;

    await settle(driver, code);

    const yellow = botPlayer.properties.find(
      (s) => s.color === PropertyColor.Yellow,
    );
    expect(yellow?.cards.map((c) => c.id)).toContain(wildcard.id);
  });

  it("places a bot's wildcard even when a person's is first in the queue", async () => {
    const { code, game, players, driver } = tableGame(["human", "bot"]);
    const [human, botPlayer] = players as [typeof players[0], typeof players[0]];
    const colors = [PropertyColor.Red, PropertyColor.Yellow];
    const mine = { id: "wc_person", type: CardType.PropertyWildcard, value: 3, colors };
    const theirs = { id: "wc_bot", type: CardType.PropertyWildcard, value: 3, colors };
    for (const [p, c] of [[human!, mine], [botPlayer!, theirs]] as const) {
      p.properties.push({
        color: PropertyColor.Unassigned,
        cards: [c],
        house: null,
        hotel: null,
      });
    }
    game.turn!.pendingWildcardAssignments = [
      { playerId: human!.id, cardId: mine.id, availableColors: colors },
      { playerId: botPlayer!.id, cardId: theirs.id, availableColors: colors },
    ];
    game.turn!.pendingWildcardAssignment = game.turn!.pendingWildcardAssignments[0]!;
    game.turn!.phase = TurnPhase.ActionPending;

    await settle(driver, code);

    // The bot did not wait for the person: only the person's is left to place.
    expect(game.turn!.pendingWildcardAssignments!.map((a) => a.cardId)).toEqual([mine.id]);
    expect(
      botPlayer!.properties.some((s) => s.color !== PropertyColor.Unassigned && s.cards.some((c) => c.id === theirs.id)),
    ).toBe(true);
  });

  it("still places a wildcard when the bot's own choice cannot be placed", async () => {
    quiet("error");
    const { code, game, players, bot, driver } = tableGame(["bot", "human"]);
    const botPlayer = players[0]!;
    const colors = [PropertyColor.Red, PropertyColor.Yellow];
    const wildcard = { id: "wc_refused", type: CardType.PropertyWildcard, value: 3, colors };
    botPlayer.properties.push({
      color: PropertyColor.Unassigned,
      cards: [wildcard],
      house: null,
      hotel: null,
    });
    game.turn!.pendingWildcardAssignments = [
      { playerId: botPlayer.id, cardId: wildcard.id, availableColors: colors },
    ];
    game.turn!.pendingWildcardAssignment = game.turn!.pendingWildcardAssignments[0]!;
    game.turn!.phase = TurnPhase.ActionPending;
    // A colour the card does not have: the engine refuses it, every time.
    bot.chooseWildcardColor = () => PropertyColor.Green;

    await settle(driver, code);

    expect(game.turn!.pendingWildcardAssignments).toEqual([]);
    expect(game.turn!.phase).not.toBe(TurnPhase.ActionPending);
  });

  it("a bot target's Just Say No against a person's rent is settled when the person answers", async () => {
    const { engine, code, game, players, driver } = tableGame(["human", "bot", "bot"]);
    const [human, saysNo, pays] = players as [typeof players[0], typeof players[0], typeof players[0]];
    human!.properties.push({
      color: PropertyColor.Brown,
      cards: [
        { id: "br1", type: CardType.Property, value: 1, colors: [PropertyColor.Brown] },
        { id: "br2", type: CardType.Property, value: 1, colors: [PropertyColor.Brown] },
      ],
      house: null,
      hotel: null,
    });
    const rent = {
      id: "rent_jsn",
      type: CardType.RentDual,
      value: 1,
      colors: [PropertyColor.Brown, PropertyColor.LightBlue],
    };
    human!.hand.push(rent);
    saysNo!.hand = [{ id: "jsn_bot", type: CardType.JustSayNo, value: 4 }];
    saysNo!.bank = [{ id: "sn_cash", type: CardType.Money, value: 5 }];
    pays!.bank = [{ id: "pay_cash", type: CardType.Money, value: 5 }];
    engine.playActionCard(game, human!.id, {
      action: "rentDual",
      cardId: rent.id,
      color: PropertyColor.Brown,
    });
    // The bot that has a Just Say No uses it (forced, so the test does not
    // depend on how it values the card).
    engine.respondJustSayNo(game, saysNo!.id);

    await settle(driver, code);

    // The chain waits on the person (the source); no bot owes anything and the
    // other bot waits for the chain to settle before it pays.
    expect(noBotOwesAction(game)).toBe(true);
    expect(game.turn!.pendingAction?.justSayNoChain?.targetPlayerId).toBe(saysNo!.id);

    // The person accepts the no: that bot is let off, the other one pays, and
    // the turn goes on.
    engine.respondAcceptAction(game, human!.id);
    await settle(driver, code);
    expect(game.turn!.pendingAction).toBeNull();
    expect(saysNo!.bank).toHaveLength(1);
    expect(pays!.bank).toHaveLength(0);
    expect(human!.bank.map((c) => c.id)).toEqual(["pay_cash"]);
  });

  it("still finishes a bot's turn when playing it throws once", async () => {
    const errors = quiet("error");
    const { code, game, players, bot, driver } = tableGame(["bot", "human"]);
    const real = bot.playTurnAsync.bind(bot);
    let thrown = false;
    bot.playTurnAsync = async (...args) => {
      if (!thrown) {
        thrown = true;
        throw new Error("boom");
      }
      return real(...args);
    };

    await settle(driver, code);

    expect(thrown).toBe(true);
    expect(errors).toHaveBeenCalled();
    expect(noBotOwesAction(game)).toBe(true);
    expect(game.turn?.playerId).toBe(players[1]!.id);
  });

  it("logs and retries when the loop itself throws", async () => {
    // onChange runs outside the loop's own try blocks, so a throw there
    // (a failed broadcast) escapes the loop. The second bot still has to pay.
    const errors = quiet("error");
    let calls = 0;
    const { code, game, players, driver } = tableGame(
      ["human", "bot", "bot"],
      {
        onChange: () => {
          if (calls++ === 0) throw new Error("broadcast failed");
        },
      },
    );
    const [human, a, b] = players;
    pend(game, {
      type: "birthday",
      sourcePlayerId: human!.id,
      targetPlayerIds: [a!.id, b!.id],
      respondedPlayerIds: [],
      amount: 2,
    });

    await settle(driver, code);

    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]?.[0])).toContain("retry 1/3");
    expect(calls).toBeGreaterThan(1);
    expect(noBotOwesAction(game)).toBe(true);
    expect(game.turn?.pendingAction).toBeNull();
  });

  it("stops retrying after three failures in a row", async () => {
    const errors = quiet("error");
    let calls = 0;
    const { code, driver } = tableGame(["bot", "human"], {
      getRoom: () => {
        calls++;
        throw new Error("room store down");
      },
    });

    await settle(driver, code);

    // The first run plus three retries.
    expect(calls).toBe(4);
    expect(String(errors.mock.calls.at(-1)?.[0])).toContain("giving up");
  });

  it("keeps going past the iteration cap until an all-bot game ends", async () => {
    // Each bot turn takes at least one loop iteration, so a game of more than
    // 50 turns runs past MAX_ITERATIONS. One card a turn keeps it long;
    // seed 11 plays 65 turns.
    const warnings = quiet("warn");
    const { code, game, bot, driver } = tableGame(
      ["bot", "bot", "bot"],
      {},
      { movesPerTurn: 1, drawCardsPerTurn: 1 },
      11,
    );
    const real = bot.playTurnAsync.bind(bot);
    let turns = 0;
    bot.playTurnAsync = (...args) => {
      turns++;
      return real(...args);
    };

    await settle(driver, code);

    expect(turns).toBeGreaterThan(50);
    expect(warnings).toHaveBeenCalled();
    expect(game.phase).toBe(GamePhase.Finished);
  });

  it("never leaves a bot owing an action", async () => {
    const SEEDS = 300;
    const MAX_ROUNDS = 400;
    const failures: string[] = [];

    for (let seed = 1; seed <= SEEDS; seed++) {
      const rng = mulberry32(seed);
      Math.random = rng;
      const { engine, bot, code, game, humanId, driver } = setupGame(rng);

      for (let round = 0; round < MAX_ROUNDS; round++) {
        await driver.check(code);
        await driver.idle(code);
        if (!noBotOwesAction(game) || waitingOnNobody(game, humanId)) {
          failures.push(
            `seed ${seed} round ${round} settings ${JSON.stringify(
              game.settings,
            )} state ${describeState(game)}`,
          );
          break;
        }
        if (game.phase === GamePhase.Finished) break;
        standInAct(game, engine, bot, humanId);
      }
    }

    expect(failures).toEqual([]);
  }, 60_000);

  /** Plays seeded games with the planner and reports every way a game went wrong. */
  async function playGames(
    seeds: number,
    maxRounds: number,
    settingsFor: (rng: () => number) => GameSettings,
  ) {
    const errors = quiet("error");
    quiet("warn");
    const fallbacksBefore = botStats.fallbacks;
    const failures: string[] = [];
    const unfinished: GameSettings[] = [];
    let finished = 0;
    const biggest: number[] = [];
    for (let seed = 1; seed <= seeds; seed++) {
      const rng = mulberry32(seed);
      Math.random = rng;
      const { engine, bot, code, game, humanId, driver } = setupGame(rng, "planner", {
        settings: settingsFor(rng),
        maxBots: 5,
      });
      for (let round = 0; round < maxRounds; round++) {
        await driver.check(code);
        await driver.idle(code);
        if (!noBotOwesAction(game) || waitingOnNobody(game, humanId)) {
          failures.push(`seed ${seed} round ${round} state ${describeState(game)}`);
          break;
        }
        if (game.phase === GamePhase.Finished) {
          finished++;
          break;
        }
        standInAct(game, engine, bot, humanId);
      }
      if (game.phase !== GamePhase.Finished) unfinished.push(game.settings);
      biggest.push(
        Math.max(...game.players.map((p) => p.properties.filter((s) => isSetComplete(s)).length)),
      );
    }
    return {
      failures,
      finished,
      unfinished,
      biggest,
      errors: errors.mock.calls.length,
      fallbacks: botStats.fallbacks - fallbacksBefore,
    };
  }

  it("planner stress: games across the settings region finish without a stall or an error", async () => {
    const SEEDS = 24;
    const { failures, unfinished, errors, fallbacks } = await playGames(SEEDS, 400, regionSettings);
    expect(failures).toEqual([]);
    expect(errors).toBe(0);
    expect(fallbacks).toBe(0);
    // A 60M bank out of a single deck cannot be reached against bots that
    // hoard (the old bot fails the same games); every other game must finish.
    expect(unfinished.filter((s) => !(s.moneyGoal >= 60 && s.deckCount === 1))).toEqual([]);
  }, 180_000);

  it("an unreachable money goal does not stall, and the bots keep building sets", async () => {
    const unreachable = (rng: () => number): GameSettings => ({
      ...regionSettings(rng),
      moneyGoal: 150,
      setsToWin: 5,
      deckCount: 1,
    });
    const { failures, biggest, errors, fallbacks } = await playGames(12, 300, unreachable);
    expect(failures).toEqual([]);
    expect(errors).toBe(0);
    expect(fallbacks).toBe(0);
    expect(biggest.reduce((n, x) => n + x, 0) / biggest.length).toBeGreaterThanOrEqual(2);
  }, 180_000);
});
