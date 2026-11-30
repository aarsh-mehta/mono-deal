import type { ChatMessage, GameState } from "./models/types.ts";

export const CHAT_MAX_LENGTH = 200;
export const CHAT_HISTORY_LIMIT = 100;
export const CHAT_RATE_LIMIT = 5;
export const CHAT_RATE_WINDOW_MS = 10_000;

/** A raw string this long is refused before any work is done on it. */
const CHAT_RAW_LIMIT = 2_000;

/**
 * The text of a chat message once cleaned: control characters removed, then
 * trimmed. `null` when it is not a string, empty after cleaning, or longer
 * than 200 characters (counted as characters, so emoji and non-Latin scripts
 * are not penalised). Markup is left as the sender typed it; the client shows
 * it as plain text.
 */
export function cleanChatText(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > CHAT_RAW_LIMIT) return null;
  const text = raw.replace(/\p{Cc}/gu, "").trim();
  if (text === "") return null;
  if (Array.from(text).length > CHAT_MAX_LENGTH) return null;
  return text;
}

/** At most `limit` messages per player in any `windowMs`. A refused attempt is not counted. */
export class ChatRateLimiter {
  private readonly sent = new Map<string, number[]>();

  constructor(
    private readonly limit: number = CHAT_RATE_LIMIT,
    private readonly windowMs: number = CHAT_RATE_WINDOW_MS,
  ) {}

  allow(playerId: string, now: number): boolean {
    const recent = (this.sent.get(playerId) ?? []).filter(
      (at) => now - at < this.windowMs,
    );
    if (recent.length >= this.limit) {
      this.sent.set(playerId, recent);
      return false;
    }
    recent.push(now);
    this.sent.set(playerId, recent);
    return true;
  }

  forget(playerId: string): void {
    this.sent.delete(playerId);
  }
}

/** Add a message to the room's history, keeping the last 100. */
export function appendChat(game: GameState, message: ChatMessage): void {
  const chat = (game.chat ??= []);
  chat.push(message);
  if (chat.length > CHAT_HISTORY_LIMIT) {
    chat.splice(0, chat.length - CHAT_HISTORY_LIMIT);
  }
}

export function chatOf(game: GameState): ChatMessage[] {
  return game.chat ?? [];
}

/**
 * Chat out of a restored snapshot: anything that is not a list of well-formed
 * messages is dropped (a bad field must not cost a room), and at most the last
 * 100 are kept.
 */
export function sanitizeChat(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const valid = raw.filter(
    (m): m is ChatMessage =>
      !!m &&
      typeof m === "object" &&
      typeof m.id === "string" &&
      typeof m.playerId === "string" &&
      typeof m.name === "string" &&
      typeof m.text === "string" &&
      typeof m.at === "number" &&
      Number.isFinite(m.at),
  );
  return valid.slice(-CHAT_HISTORY_LIMIT);
}
