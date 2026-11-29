export type BotSpeed = "slow" | "normal" | "fast" | "instant";

/**
 * Pause between a bot's moves, in ms, by number of players (more players,
 * shorter pause).
 * 2 players: 800-1200ms, 3: 600-1000ms, 4: 500-900ms, 5-6: 400-800ms.
 */
export function delayFor(
  playerCount: number,
  botSpeed: BotSpeed = "normal",
): number {
  if (botSpeed === "instant") return 0;

  const baseDelay = Math.max(400, 1200 - (playerCount - 2) * 200);
  const variance = 400;
  const delay = baseDelay + Math.random() * variance;

  if (botSpeed === "slow") return delay * 2;
  if (botSpeed === "fast") return delay * 0.5;
  return delay;
}
