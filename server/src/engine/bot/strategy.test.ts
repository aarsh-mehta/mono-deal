import { describe, it, expect, afterEach } from "bun:test";
import { GameEngine } from "../game-engine.ts";
import { BotPlayer } from "../bot.ts";
import {
  CardType,
  GamePhase,
  PropertyColor,
  type GameState,
  type PendingWildcardAssignment,
} from "../../models/types.ts";
import type { BotStrategy } from "./types.ts";

function recordingStrategy() {
  const calls: { method: string; args: unknown[] }[] = [];
  const impl: BotStrategy = {
    async playTurnAsync(...args) {
      calls.push({ method: "playTurnAsync", args });
    },
    playTurn(...args) {
      calls.push({ method: "playTurn", args });
    },
    respondToAction(...args) {
      calls.push({ method: "respondToAction", args });
    },
    chooseWildcardColor(...args) {
      calls.push({ method: "chooseWildcardColor", args });
      return PropertyColor.Yellow;
    },
  };
  return { impl, calls };
}

const savedStrategy = process.env.BOT_STRATEGY;
afterEach(() => {
  if (savedStrategy === undefined) delete process.env.BOT_STRATEGY;
  else process.env.BOT_STRATEGY = savedStrategy;
});

describe("BotPlayer strategy seam", () => {
  it("hands all four calls to its strategy", async () => {
    const engine = new GameEngine();
    const { impl, calls } = recordingStrategy();
    const bot = new BotPlayer(engine, { impl });
    const state = {} as GameState;
    const onChange = () => {};
    const assignment: PendingWildcardAssignment = {
      playerId: "b",
      cardId: "c",
      availableColors: [PropertyColor.Red, PropertyColor.Yellow],
    };

    await bot.playTurnAsync(state, "b", onChange);
    bot.playTurn(state, "b");
    bot.respondToAction(state, "b");
    const color = bot.chooseWildcardColor(state, "b", assignment);

    expect(calls.map((c) => c.method)).toEqual([
      "playTurnAsync",
      "playTurn",
      "respondToAction",
      "chooseWildcardColor",
    ]);
    expect(calls[0]!.args).toEqual([state, "b", onChange]);
    expect(calls[3]!.args).toEqual([state, "b", assignment]);
    expect(color).toBe(PropertyColor.Yellow);
  });

  it("falls back to legacy for BOT_STRATEGY values it does not know", async () => {
    process.env.BOT_STRATEGY = "nope";
    const engine = new GameEngine();
    const state = engine.createGame("STRAT");
    state.settings.botSpeed = "instant";
    state.settings.turnTimer = 0;
    const [first] = [
      engine.addPlayer(state, "Bot"),
      engine.addPlayer(state, "Human"),
    ];
    first!.isBot = true;
    engine.startGame(state);
    // A dealt hand might hold an action that waits for the human to answer.
    first!.hand = [{ id: "only_money", type: CardType.Money, value: 1 }];

    const bot = new BotPlayer(engine);
    await bot.playTurnAsync(state, first!.id);

    expect(state.phase).toBe(GamePhase.Playing);
    expect(state.turn!.playerId).not.toBe(first!.id);
  });
});
