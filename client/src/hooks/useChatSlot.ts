import { create } from "zustand";

/** Which top row the slot is in, so the button can match the buttons beside it. */
export type ChatSlotKind = "bar" | "lobby";

interface ChatSlot {
  /** The spot in a top row where the chat button goes, while that screen is showing. */
  slot: HTMLElement | null;
  kind: ChatSlotKind;
  setSlot: (slot: HTMLElement | null, kind?: ChatSlotKind) => void;
}

/**
 * The table's top bar and the waiting room's top row register their spot here and
 * the chat button (mounted at the app root) renders into it. Screens with
 * neither leave it empty and the button floats instead.
 */
export const useChatSlot = create<ChatSlot>()((set) => ({
  slot: null,
  kind: "bar",
  setSlot: (slot, kind = "bar") => set({ slot, kind }),
}));
