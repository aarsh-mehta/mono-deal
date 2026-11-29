/**
 * The host of a room: the first human, not whoever sits first. A person who
 * comes back after being dropped is seated after the bots, so position alone
 * would make a bot the host and leave every human without host controls.
 * Mirrors `hostOf` on the server.
 */
export function hostOf<T extends { isBot?: boolean }>(
  players: readonly T[],
): T | undefined {
  return players.find((p) => !p.isBot) ?? players[0];
}
