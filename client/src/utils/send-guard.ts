/**
 * Keeps one tap from becoming two requests.
 *
 * A card played, a payment made, a turn ended: the screen only reflects it
 * once the server answers, and until then the same card is still sitting
 * there to be tapped again. Both taps go out, the second one reaches a server
 * that has already moved on, and the player is shown an error for something
 * that worked. Asking `allow` first lets the first through and holds back an
 * identical one for a moment.
 *
 * The window is short and anything that goes wrong lets go of it early (see
 * `release` and `reset`), so a request that really did fail can be tried again
 * straight away.
 */
export interface SendGuard {
  /** True if `key` may go out now; false when the same one went out a moment ago. */
  allow(key: string): boolean;
  /** Let go of one request, e.g. because it never left (the connection was down). */
  release(key: string): void;
  /** Let go of everything, e.g. because the server refused something. */
  reset(): void;
}

/** Long enough to outlast a double tap and the round trip; short enough that a real retry is not held up. */
export const SEND_GUARD_MS = 1500;

export function createSendGuard(
  options: { ttlMs?: number; now?: () => number } = {},
): SendGuard {
  const ttl = options.ttlMs ?? SEND_GUARD_MS;
  const now = options.now ?? (() => Date.now());
  const sent = new Map<string, number>();

  return {
    allow(key) {
      const t = now();
      for (const [k, at] of sent) {
        if (t - at >= ttl) sent.delete(k);
      }
      if (sent.has(key)) return false;
      sent.set(key, t);
      return true;
    },
    release(key) {
      sent.delete(key);
    },
    reset() {
      sent.clear();
    },
  };
}
