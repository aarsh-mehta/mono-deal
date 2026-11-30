import { MessageCircle } from "lucide-react";
import { useChatStore } from "../../hooks/useChatStore";
import { useGameStore } from "../../hooks/useGameStore";
import { useLayout } from "../../hooks/useLayout";
import { useI18n } from "../../i18n";
import { ChatPanel } from "./ChatPanel";

/**
 * Where the chat button sits, in one place. It is fixed to the viewport (the
 * dock is mounted at the app root, outside the table's scaled box), and its
 * spot is chosen so it covers neither the corner buttons, the turn badge nor
 * the hand (scripts/e2e/chat-check.cjs asserts that at phone and desktop sizes).
 */
const BUTTON_SIZE = 44;
const buttonPosition = (compact: boolean) =>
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

  return (
    <>
      <button
        type="button"
        data-testid="chat-button"
        aria-label={open ? t.chat.close : t.chat.open}
        title={t.chat.title}
        onClick={() => setOpen(!open)}
        style={{
          position: "fixed",
          ...buttonPosition(compact),
          width: BUTTON_SIZE,
          height: BUTTON_SIZE,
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
        }}
      >
        <MessageCircle className="w-5 h-5" />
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
