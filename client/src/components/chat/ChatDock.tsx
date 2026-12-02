import { MessageCircle } from "lucide-react";
import { createPortal } from "react-dom";
import { useChatSlot } from "../../hooks/useChatSlot";
import { useChatStore } from "../../hooks/useChatStore";
import { useGameStore } from "../../hooks/useGameStore";
import { useLayout } from "../../hooks/useLayout";
import { useI18n } from "../../i18n";
import { ChatPanel } from "./ChatPanel";

/**
 * Where the chat button sits. On the table it goes into the top bar's slot, so
 * it can never lie over the board, bank or hand however full they get. On the
 * waiting room and end screen, which have no top bar, it floats at the
 * viewport's bottom left (scripts/e2e/chat-check.cjs asserts both).
 */
const FLOAT_SIZE = 44;
const BAR_SIZE = 32;
const floatPosition = (compact: boolean) =>
  compact
    ? { left: 10, bottom: "calc(env(safe-area-inset-bottom, 0px) + 196px)" }
    : { left: 16, bottom: 16 };

export function ChatDock({ onSend }: { onSend: (text: string) => void }) {
  const { t } = useI18n();
  const open = useChatStore((s) => s.open);
  const unread = useChatStore((s) => s.unread);
  const messages = useChatStore((s) => s.messages);
  const setOpen = useChatStore((s) => s.setOpen);
  const myPlayerId = useGameStore((s) => s.playerId);
  const compact = useLayout() === "compact";
  const slot = useChatSlot((s) => s.slot);
  const slotKind = useChatSlot((s) => s.kind);

  const button = (
      <button
        type="button"
        data-testid="chat-button"
        aria-label={open ? t.chat.close : t.chat.open}
        title={t.chat.title}
        onClick={() => setOpen(!open)}
        style={
          slot && slotKind === "lobby"
            ? {
                // Same glass as the Rules and music buttons beside it.
                position: "relative",
                height: 34,
                padding: "0 9px",
                flexShrink: 0,
                borderRadius: 10,
                background: "rgba(255,255,255,0.06)",
                border: "1px solid rgba(255,255,255,0.08)",
                color: "rgba(245,234,208,0.78)",
                backdropFilter: "blur(8px)",
                WebkitBackdropFilter: "blur(8px)",
                boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06), 0 1px 0 rgba(0,0,0,0.4)",
                display: "inline-flex",
                alignItems: "center",
                cursor: "pointer",
              }
            : slot
            ? {
                position: "relative",
                width: BAR_SIZE,
                height: BAR_SIZE,
                flexShrink: 0,
                borderRadius: 8,
                border: "1px solid rgba(255,255,255,0.06)",
                background: "rgba(0,0,0,0.35)",
                color: "rgba(255,255,255,0.85)",
                boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }
            : {
                position: "fixed",
                ...floatPosition(compact),
                width: FLOAT_SIZE,
                height: FLOAT_SIZE,
                zIndex: 80,
                borderRadius: 999,
                border: "1px solid rgba(245,234,208,0.2)",
                background: "linear-gradient(180deg, rgba(40,30,26,0.94) 0%, rgba(20,14,12,0.97) 100%)",
                color: "#f5ead0",
                boxShadow: "0 6px 16px -4px rgba(0,0,0,0.5)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }
        }
      >
        <MessageCircle className={slot ? "w-4 h-4" : "w-5 h-5"} />
        {unread > 0 && (
          <span
            data-testid="chat-unread"
            aria-hidden="true"
            style={{
              position: "absolute",
              top: 4,
              right: 4,
              width: 11,
              height: 11,
              borderRadius: 999,
              background: "var(--accent, #f0c14a)",
              border: "2px solid rgba(20,14,12,0.97)",
            }}
          />
        )}
      </button>
  );

  return (
    <>
      {slot ? createPortal(button, slot) : button}
      {open && (
        <ChatPanel
          messages={messages}
          myPlayerId={myPlayerId}
          compact={compact}
          onSend={onSend}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
