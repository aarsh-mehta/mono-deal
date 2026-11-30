/** The same limits the server enforces, so the panel can say "slow down" without a round trip. */
export const CHAT_MAX_LENGTH = 200;
export const CHAT_RATE_LIMIT = 5;
export const CHAT_RATE_WINDOW_MS = 10_000;

/** True while fewer than 5 sends fall in the last 10 seconds. */
export function canSendChat(sentAt: number[], now: number): boolean {
  return (
    sentAt.filter((at) => now - at < CHAT_RATE_WINDOW_MS).length <
    CHAT_RATE_LIMIT
  );
}

/** The send times still inside the window, plus this send. */
export function recordSend(sentAt: number[], now: number): number[] {
  return [...sentAt.filter((at) => now - at < CHAT_RATE_WINDOW_MS), now];
}
