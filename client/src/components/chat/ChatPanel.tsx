import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Send, X } from "lucide-react";
import { useI18n } from "../../i18n";
import type { ChatMessage } from "../../types/game";
import { canSendChat, clampChat } from "../../utils/chat";
import { useChatStore } from "../../hooks/useChatStore";

interface ChatPanelProps {
  messages: ChatMessage[];
  myPlayerId: string | null;
  /** A bottom sheet on a phone, a popover on desktop. */
  compact: boolean;
  onSend: (text: string) => void;
  onClose: () => void;
}

const INK = "#f5ead0";

/**
 * The chat itself. Messages are rendered as React text, so whatever a friend
 * types (markup included) shows exactly as typed and is never interpreted.
 */
export function ChatPanel({
  messages,
  myPlayerId,
  compact,
  onSend,
  onClose,
}: ChatPanelProps) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [slowDown, setSlowDown] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // Newest message in view whenever one arrives or the panel opens.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!slowDown) return;
    const timer = setTimeout(() => setSlowDown(false), 2500);
    return () => clearTimeout(timer);
  }, [slowDown]);

  const submit = () => {
    const body = text.trim();
    if (!body) return;
    const now = Date.now();
    if (!canSendChat(useChatStore.getState().sentAt, now)) {
      setSlowDown(true);
      return;
    }
    useChatStore.getState().recordSent(now);
    onSend(body);
    setText("");
  };

  const panel: CSSProperties = compact
    ? {
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        maxHeight: "60dvh",
        height: "min(60dvh, 420px)",
        borderRadius: "16px 16px 0 0",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
      }
    : {
        position: "fixed",
        left: 16,
        bottom: 72,
        width: 340,
        height: 420,
        borderRadius: 14,
      };

  return (
    <>
      {/* Tap outside to close. Transparent, so the table stays in view. */}
      <div
        onPointerDown={onClose}
        style={{ position: "fixed", inset: 0, zIndex: 89 }}
      />
      <div
        role="dialog"
        aria-label={t.chat.title}
        data-testid="chat-panel"
        style={{
          ...panel,
          zIndex: 90,
          display: "flex",
          flexDirection: "column",
          background: "linear-gradient(180deg, rgba(34,26,22,0.98) 0%, rgba(18,12,10,0.99) 100%)",
          border: "1px solid rgba(245,234,208,0.14)",
          boxShadow: "0 12px 32px -8px rgba(0,0,0,0.6)",
          color: INK,
          fontFamily: "var(--font-ui)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "10px 14px",
            borderBottom: "1px solid rgba(245,234,208,0.08)",
            fontWeight: 700,
            fontSize: 14,
          }}
        >
          <span>{t.chat.title}</span>
          <button
            type="button"
            aria-label={t.chat.close}
            title={t.chat.close}
            onClick={onClose}
            style={{ background: "none", border: "none", color: INK, padding: 4, cursor: "pointer" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          ref={listRef}
          style={{ flex: 1, overflowY: "auto", padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}
        >
          {messages.length === 0 && (
            <div style={{ opacity: 0.5, fontSize: 13, textAlign: "center", marginTop: 24 }}>
              {t.chat.empty}
            </div>
          )}
          {messages.map((m) => {
            const mine = m.playerId === myPlayerId;
            return (
              <div
                key={m.id}
                data-testid="chat-message"
                style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "82%" }}
              >
                {!mine && (
                  <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 2 }}>{m.name}</div>
                )}
                <div
                  style={{
                    padding: "6px 10px",
                    borderRadius: 12,
                    fontSize: 14,
                    lineHeight: 1.35,
                    wordBreak: "break-word",
                    whiteSpace: "pre-wrap",
                    background: mine ? "rgba(240,193,74,0.2)" : "rgba(255,255,255,0.09)",
                  }}
                >
                  {m.text}
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ padding: "8px 10px 10px", borderTop: "1px solid rgba(245,234,208,0.08)" }}>
          {slowDown && (
            <div data-testid="chat-slow" style={{ fontSize: 12, opacity: 0.75, marginBottom: 6 }}>
              {t.chat.tooFast}
            </div>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <input
              data-testid="chat-input"
              type="text"
              value={text}
              placeholder={t.chat.placeholder}
              enterKeyHint="send"
              autoComplete="off"
              // Counted in characters, as the server counts them: maxLength would count
              // UTF-16 units and stop an emoji line at half the length.
              onChange={(e) => setText(clampChat(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              style={{
                flex: 1,
                minWidth: 0,
                // 16px keeps iOS from zooming the page when the field is focused.
                fontSize: 16,
                padding: "8px 10px",
                borderRadius: 10,
                border: "1px solid rgba(245,234,208,0.18)",
                background: "rgba(0,0,0,0.3)",
                color: INK,
                outline: "none",
              }}
            />
            <button
              type="button"
              data-testid="chat-send"
              aria-label={t.chat.send}
              title={t.chat.send}
              disabled={text.trim() === ""}
              onClick={submit}
              style={{
                width: 42,
                borderRadius: 10,
                border: "none",
                background: "var(--accent, #f0c14a)",
                color: "#1c1a14",
                opacity: text.trim() === "" ? 0.4 : 1,
                cursor: "pointer",
              }}
            >
              <Send className="w-4 h-4 mx-auto" />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
