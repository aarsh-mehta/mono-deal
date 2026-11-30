import { create } from "zustand";

interface ChatSlot {
  /** The spot in the table's top bar where the chat button goes, while a table is on screen. */
  slot: HTMLElement | null;
  setSlot: (slot: HTMLElement | null) => void;
}

/**
 * The top bar registers its spot here and the chat button (mounted at the app
 * root) renders into it. Screens without a top bar leave it empty and the
 * button floats instead.
 */
export const useChatSlot = create<ChatSlot>()((set) => ({
  slot: null,
  setSlot: (slot) => set({ slot }),
}));
