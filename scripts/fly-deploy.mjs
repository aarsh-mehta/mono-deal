#!/usr/bin/env node
// Create or update the single Fly.io machine that runs the game server.
//
//   FLY_API_TOKEN=... node scripts/fly-deploy.mjs <full-git-sha>
//
// The machine runs the stock `oven/bun` image. On every boot it downloads the
// source tree for the given commit from GitHub, installs the server's
// dependencies and starts it, so a deploy is "point the machine at a commit"
// — no Docker build or registry needed. The commit must already be pushed to
// the repository named by GAME_REPO, and that repository must be public.
//
// The game keeps its rooms in memory, so there must be exactly ONE machine;
// this script refuses to run if the app has more than one. Rooms survive
// restarts through the snapshot file on the `data` volume (see README,
// "Graceful Updates").
//
// Environment (all optional except the token):
//   FLY_API_TOKEN   Fly API token (a deploy/org token is enough)
//   FLY_APP         app name                      (default monodeal-game)
//   FLY_REGION      region of the machine/volume   (default iad)
//   GAME_REPO       GitHub "owner/name" to run     (default aarsh-mehta/mono-deal)
//   BOT_STRATEGY    "planner" (default) or "legacy" to roll the bots back

const APP = process.env.FLY_APP ?? "monodeal-game";
const REGION = process.env.FLY_REGION ?? "iad";
const REPO = process.env.GAME_REPO ?? "aarsh-mehta/mono-deal";
const API = process.env.FLY_MACHINES_API ?? "https://api.machines.dev/v1";
const TOKEN = process.env.FLY_API_TOKEN;
const VOLUME_NAME = "data";

const sha = process.argv[2];
if (!TOKEN) fail("FLY_API_TOKEN is not set.");
if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
  fail("Pass the full 40-character git commit SHA to deploy, e.g. $(git rev-parse HEAD).");
}

// Runs inside the machine at every boot.
const BOOT_SCRIPT = `
set -eu
mkdir -p /app /data
bun -e '(async () => {
  const r = await fetch(process.env.SOURCE_URL);
  if (!r.ok) throw new Error("source download failed: HTTP " + r.status);
  await Bun.write("/tmp/source.tgz", r);
})()'
tar -xzf /tmp/source.tgz -C /app --strip-components=1
cd /app/server
bun install --production --frozen-lockfile
exec bun src/index.ts
`.trim();

function machineConfig(volumeId) {
  return {
    image: "oven/bun:1",
    env: {
      PORT: "3000",
      NODE_ENV: "production",
      ROOM_SNAPSHOT_PATH: "/data/rooms.json",
      NOTICE_PATH: "/data/notice.json",
      ANALYTICS_ENABLED: "false",
      // "legacy" rolls the bots back to the old rule list; anything else is the planner.
      BOT_STRATEGY: process.env.BOT_STRATEGY ?? "planner",
      APP_SHA: sha,
      SOURCE_URL: `https://codeload.github.com/${REPO}/tar.gz/${sha}`,
    },
    init: { entrypoint: ["/bin/sh", "-c"], cmd: [BOOT_SCRIPT] },
    guest: { cpu_kind: "shared", cpus: 1, memory_mb: 512 },
    mounts: [{ volume: volumeId, path: "/data" }],
    services: [
      {
        protocol: "tcp",
        internal_port: 3000,
        autostop: "off",
        autostart: true,
        min_machines_running: 1,
        ports: [
          { port: 80, handlers: ["http"], force_https: true },
          { port: 443, handlers: ["http", "tls"] },
        ],
      },
    ],
    checks: {
      health: {
        type: "http",
        port: 3000,
        method: "GET",
        path: "/health",
        interval: "15s",
        timeout: "5s",
        grace_period: "90s",
      },
    },
    restart: { policy: "always" },
    // The server snapshots its rooms on SIGTERM; give it time to write.
    stop_config: { signal: "SIGTERM", timeout: "15s" },
    metadata: { app_sha: sha, repo: REPO },
  };
}

async function call(method, path, body) {
  const res = await fetch(`${API}/apps/${APP}${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) fail(`${method} ${path} -> HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

function fail(message) {
  console.error(`fly-deploy: ${message}`);
  process.exit(1);
}

const volumes = await call("GET", "/volumes");
const volume = volumes.find((v) => v.name === VOLUME_NAME && v.state !== "destroyed");
if (!volume) {
  fail(
    `no "${VOLUME_NAME}" volume in ${APP}. Create one first: POST ${API}/apps/${APP}/volumes ` +
      `{"name":"${VOLUME_NAME}","region":"${REGION}","size_gb":1}`,
  );
}

const machines = (await call("GET", "/machines")).filter((m) => m.state !== "destroyed");
if (machines.length > 1) {
  fail(`${APP} has ${machines.length} machines; rooms live in memory, so it must have exactly one.`);
}

const config = machineConfig(volume.id);
let machine;
if (machines.length === 0) {
  console.log(`Creating the machine in ${REGION} for ${sha.slice(0, 7)} ...`);
  machine = await call("POST", "/machines", { name: "game", region: REGION, config });
} else {
  console.log(`Updating machine ${machines[0].id} to ${sha.slice(0, 7)} ...`);
  machine = await call("POST", `/machines/${machines[0].id}`, { config });
}

await call("GET", `/machines/${machine.id}/wait?state=started&timeout=60`).catch((err) => {
  console.error(`(machine not "started" within 60 s yet: ${err.message})`);
});
console.log(`Machine ${machine.id} is deploying ${sha}.`);
console.log(`Health: https://${APP}.fly.dev/health   (the first boot downloads and installs, allow ~1 minute)`);
