import { beforeEach, describe, expect, test } from "bun:test";
import { CHAT_STORE_LIMIT, useChatStore } from "./useChatStore";
import { canSendChat } from "../utils/chat";
import type { ChatMessage } from "../types/game";

const msg = (n: number, playerId = "other"): ChatMessage => ({
  id: `m${n}`,
  playerId,
  name: "Bo",
  text: `line ${n}`,
  at: n,
});

beforeEach(() => useChatStore.getState().reset());

describe("useChatStore", () => {
  test("keeps only the last 100", () => {
    for (let n = 1; n <= 105; n++) useChatStore.getState().addMessage(msg(n), "me");
    const { messages } = useChatStore.getState();
    expect(messages).toHaveLength(CHAT_STORE_LIMIT);
    expect(messages[0]!.id).toBe("m6");
    expect(messages[99]!.id).toBe("m105");
  });

  test("counts unread only for others while closed", () => {
    const store = useChatStore.getState();
    store.addMessage(msg(1, "me"), "me"); // my own message
    expect(useChatStore.getState().unread).toBe(0);
    store.addMessage(msg(2, "other"), "me");
    expect(useChatStore.getState().unread).toBe(1);
    store.setOpen(true);
    store.addMessage(msg(3, "other"), "me"); // panel open: they are being read
    expect(useChatStore.getState().unread).toBe(0);
  });

  test("opening clears unread", () => {
    const store = useChatStore.getState();
    store.addMessage(msg(1), "me");
    store.addMessage(msg(2), "me");
    expect(useChatStore.getState().unread).toBe(2);
    store.setOpen(true);
    expect(useChatStore.getState().unread).toBe(0);
    expect(useChatStore.getState().open).toBe(true);
  });

  test("history replaces the list and clears unread", () => {
    const store = useChatStore.getState();
    store.addMessage(msg(1), "me");
    store.setHistory([msg(7), msg(8)]);
    const state = useChatStore.getState();
    expect(state.messages.map((m) => m.id)).toEqual(["m7", "m8"]);
    expect(state.unread).toBe(0);
  });

  test("history is capped at the last 100 too", () => {
    useChatStore.getState().setHistory(Array.from({ length: 120 }, (_, i) => msg(i + 1)));
    expect(useChatStore.getState().messages).toHaveLength(CHAT_STORE_LIMIT);
    expect(useChatStore.getState().messages[0]!.id).toBe("m21");
  });

  test("reset empties everything", () => {
    const store = useChatStore.getState();
    store.addMessage(msg(1), "me");
    store.setOpen(true);
    store.reset();
    expect(useChatStore.getState()).toMatchObject({ messages: [], unread: 0, open: false });
  });

  test("send times outlive the panel, so closing it does not reset the rate limit", () => {
    const store = useChatStore.getState();
    const t = 1_000_000;
    store.setOpen(true);
    for (let i = 0; i < 5; i++) store.recordSent(t + i);
    store.setOpen(false);
    store.setOpen(true);
    expect(canSendChat(useChatStore.getState().sentAt, t + 100)).toBe(false);
    expect(canSendChat(useChatStore.getState().sentAt, t + 10_100)).toBe(true);
  });

  test("reset forgets send times too", () => {
    const store = useChatStore.getState();
    for (let i = 0; i < 5; i++) store.recordSent(i);
    store.reset();
    expect(useChatStore.getState().sentAt).toEqual([]);
  });
});
