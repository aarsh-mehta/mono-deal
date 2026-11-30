import { describe, expect, test } from "bun:test";
import { CHAT_RATE_WINDOW_MS, canSendChat, clampChat, recordSend } from "./chat";

describe("canSendChat", () => {
  test("allows a send while fewer than 5 fall in the last 10 seconds", () => {
    const now = 100_000;
    expect(canSendChat([], now)).toBe(true);
    expect(canSendChat([now - 1, now - 2, now - 3, now - 4], now)).toBe(true);
  });

  test("refuses the sixth send inside the window", () => {
    const now = 100_000;
    expect(canSendChat([now - 1, now - 2, now - 3, now - 4, now - 5], now)).toBe(false);
  });

  test("allows a send again once the oldest of five is 10 001 ms old", () => {
    const first = 100_000;
    const sent = [first, first + 1, first + 2, first + 3, first + 4];
    expect(canSendChat(sent, first + CHAT_RATE_WINDOW_MS - 1)).toBe(false);
    expect(canSendChat(sent, first + CHAT_RATE_WINDOW_MS + 1)).toBe(true);
  });
});

describe("recordSend", () => {
  test("drops entries older than the window and adds the new send", () => {
    const now = 50_000;
    const out = recordSend([now - CHAT_RATE_WINDOW_MS - 1, now - 5_000], now);
    expect(out).toEqual([now - 5_000, now]);
  });
});

describe("clampChat", () => {
  test("keeps up to 200 characters, counting emoji and combined characters once", () => {
    expect(clampChat("😀".repeat(200))).toBe("😀".repeat(200));
    expect(clampChat("अ".repeat(200))).toBe("अ".repeat(200));
    expect(clampChat("hello")).toBe("hello");
  });

  test("cuts at 200 characters without splitting an emoji", () => {
    expect(clampChat("😀".repeat(201))).toBe("😀".repeat(200));
    const cut = clampChat("a".repeat(199) + "😀😀");
    expect(Array.from(cut)).toHaveLength(200);
    expect(cut.endsWith("😀")).toBe(true);
    expect(cut.charCodeAt(cut.length - 1) >= 0xdc00 && cut.charCodeAt(cut.length - 1) <= 0xdfff).toBe(true);
  });
});
