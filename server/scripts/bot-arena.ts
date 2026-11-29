// Self-play: the planner bot against the old bot.
//   bun run bot-arena --games 400 --players 2 --seed 1 [--settings default|matrix] [--moves 3000] [--all-legacy] [--first 0]
import { runArena } from "../src/engine/bot/arena.ts";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const games = Number(arg("games", "400"));
const players = Number(arg("players", "2"));
const seed = Number(arg("seed", "1"));
const settings = arg("settings", "default") === "matrix" ? "matrix" : undefined;
const maxMoves = Number(arg("moves", "3000"));
const allLegacy = process.argv.includes("--all-legacy");
const first = Number(arg("first", "0"));

const started = Date.now();
const r = await runArena({ games, players, seed, settings, maxMoves, allLegacy, first });
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
console.log(`players ${players}, games ${games}, seed ${seed}, settings ${settings ?? "default"}`);
console.log(`planner wins   ${r.plannerWins}/${r.finished} finished = ${pct(r.winRate)}  (95% CI ${pct(r.ci95[0])} to ${pct(r.ci95[1])})`);
console.log(`fair share     ${pct(1 / players)}`);
console.log(`mean turns     ${r.meanTurns.toFixed(1)}`);
console.log(`stalls         ${r.stalls}`);
for (const stalled of r.stalledGames) console.log(`  stalled game ${stalled.game}: ${JSON.stringify(stalled.settings)}`);
console.log(`exceptions     ${r.exceptions}`);
console.log(`fallbacks      ${r.fallbacks}`);
console.log(`rejected moves ${r.rejectedCandidates}`);
console.log(`decision ms    p50 ${r.decisionMs.p50.toFixed(1)}  p90 ${r.decisionMs.p90.toFixed(1)}  max ${r.decisionMs.max.toFixed(1)}`);
console.log(`took ${((Date.now() - started) / 1000).toFixed(0)} s`);
