import { create } from "zustand";
import type { ChatMessage } from "../types/game";
import { recordSend } from "../utils/chat";

/** Messages kept on screen; the server keeps the same number. */
export const CHAT_STORE_LIMIT = 100;

interface ChatStore {
  messages: ChatMessage[];
  /** Messages from others that arrived while the panel was closed. */
  unread: number;
  open: boolean;
  /** When this player sent their recent messages, for the send limit. Kept here so closing the panel does not reset it. */
  sentAt: number[];

  addMessage: (message: ChatMessage, myPlayerId: string | null) => void;
  setHistory: (messages: ChatMessage[]) => void;
  setOpen: (open: boolean) => void;
  recordSent: (now: number) => void;
  reset: () => void;
}

/**
 * Chat lives in its own store, apart from the game store the table reads, so a
 * message re-renders the chat button and panel and nothing else. Not persisted:
 * the server hands the history back when you rejoin.
 */
export const useChatStore = create<ChatStore>()((set) => ({
  messages: [],
  unread: 0,
  open: false,
  sentAt: [],

  addMessage: (message, myPlayerId) =>
    set((state) => ({
      messages: [...state.messages, message].slice(-CHAT_STORE_LIMIT),
      unread:
        !state.open && message.playerId !== myPlayerId
          ? state.unread + 1
          : state.unread,
    })),
  setHistory: (messages) =>
    set({ messages: messages.slice(-CHAT_STORE_LIMIT), unread: 0 }),
  setOpen: (open) => set((state) => ({ open, unread: open ? 0 : state.unread })),
  recordSent: (now) => set((state) => ({ sentAt: recordSend(state.sentAt, now) })),
  reset: () => set({ messages: [], unread: 0, open: false, sentAt: [] }),
}));
