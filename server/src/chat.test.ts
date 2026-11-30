import { describe, it, expect } from "bun:test";
import {
  CHAT_HISTORY_LIMIT,
  ChatRateLimiter,
  appendChat,
  chatOf,
  cleanChatText,
} from "./chat.ts";
import { GameEngine } from "./engine/game-engine.ts";
import { toClientState, type ChatMessage } from "./models/types.ts";

const message = (n: number): ChatMessage => ({
  id: `m${n}`,
  playerId: "p1",
  name: "Ann",
  text: `message ${n}`,
  at: n,
});

describe("cleanChatText", () => {
  it("refuses text that is empty once cleaned", () => {
    for (const raw of ["", "   ", "\n\t", "\u0007\u0000", 42, null, undefined, {}]) {
      expect(cleanChatText(raw)).toBeNull();
    }
  });

  it("cleans and keeps ordinary text, markup stays literal", () => {
    expect(cleanChatText("  hi \n there\u0007 ")).toBe("hi  there");
    expect(cleanChatText("<b>x</b>")).toBe("<b>x</b>");
  });

  it("counts characters, not UTF-16 units", () => {
    expect(cleanChatText("😀".repeat(200))).toBe("😀".repeat(200));
    expect(cleanChatText("😀".repeat(201))).toBeNull();
    expect(cleanChatText("अ".repeat(200))).toBe("अ".repeat(200));
    expect(cleanChatText("a".repeat(201))).toBeNull();
  });

  it("refuses a huge payload without cleaning it", () => {
    const start = performance.now();
    expect(cleanChatText("x".repeat(1_000_000))).toBeNull();
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("ChatRateLimiter", () => {
  it("limits a player to 5 messages in 10 seconds", () => {
    const limiter = new ChatRateLimiter();
    const t = 1_000_000;
    for (let i = 0; i < 5; i++) expect(limiter.allow("a", t)).toBe(true);
    expect(limiter.allow("a", t + 9_999)).toBe(false);
    // A refused attempt is not counted, so it does not push the block out.
    expect(limiter.allow("a", t + 10_001)).toBe(true);
    // Players are independent.
    expect(limiter.allow("b", t)).toBe(true);
  });

  it("forget clears a player's history", () => {
    const limiter = new ChatRateLimiter();
    for (let i = 0; i < 5; i++) limiter.allow("a", 0);
    expect(limiter.allow("a", 1)).toBe(false);
    limiter.forget("a");
    expect(limiter.allow("a", 2)).toBe(true);
  });
});

describe("room history", () => {
  it("keeps the last 100 messages", () => {
    const engine = new GameEngine();
    const game = engine.createGame("CHAT");
    expect(chatOf(game)).toEqual([]);
    for (let n = 1; n <= 105; n++) appendChat(game, message(n));
    expect(chatOf(game)).toHaveLength(CHAT_HISTORY_LIMIT);
    expect(chatOf(game)[0]!.id).toBe("m6");
    expect(chatOf(game)[99]!.id).toBe("m105");
  });

  it("never puts chat in the client state", () => {
    const engine = new GameEngine();
    const game = engine.createGame("CHAT");
    const ann = engine.addPlayer(game, "Ann");
    appendChat(game, message(1));
    const view = toClientState(game, ann.id);
    expect("chat" in view).toBe(false);
    expect(JSON.stringify(view)).not.toContain("message 1");
  });
});
