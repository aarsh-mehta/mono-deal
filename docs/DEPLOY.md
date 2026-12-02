> **Retired 2026-12-02.** The game now runs only on Oracle Cloud at
> https://monodeal.duckdns.org (see "Oracle Cloud" below and `docs/ORACLE_SETUP.md`).
> The Vercel projects, the Fly app and the Render service described in the older
> sections were deleted at the owner's request; those sections remain as history
> and as a way to recreate them.

# Deploying: website on Vercel, game server on Fly.io

The site is a static React build, but the game is not static: rooms live in the
server's memory and play happens over a WebSocket. Vercel's functions can hold
neither, so the pieces run in two places:

| Piece | Where | How it reaches the other |
| --- | --- | --- |
| Website (`client/` build) | Vercel | `/api/*` is rewritten to the Fly app by `vercel.json`; the browser opens the WebSocket straight to Fly through `VITE_WS_URL` (a rewrite cannot carry a WebSocket) |
| Game server (`server/`) | Fly.io, **one** machine | serves `/api`, `/ws` and `/health`; rooms are snapshotted to a Fly volume on shutdown |

Live addresses: server `https://monodeal-game.fly.dev` (health at `/health`),
website at the Vercel project's production domain.

## Game server (Fly.io)

One-time setup (already done for `monodeal-game`): create the app, a 1 GB volume
named `data` in the machine's region, and public IPs.

```bash
FLY_API_TOKEN=... node scripts/fly-deploy.mjs "$(git rev-parse HEAD)"
```

The script creates the machine, or updates the existing one, to run the given
commit. The machine runs the stock `oven/bun` image: on every boot it downloads
that commit's source from GitHub, runs `bun install` in `server/` and starts the
server. So:

- the commit must be **pushed** and the GitHub repository must be **public**;
- a deploy is "point the machine at a commit" (a restart, about a minute; rooms
  come back from the snapshot on the volume, see README "Graceful Updates");
- there must be **exactly one** machine, because rooms are in memory;
- the machine keeps running (no auto-stop) and checks `/health` every 15 s.

Defaults can be changed with `FLY_APP`, `FLY_REGION`, `GAME_REPO`. The volume's
region is fixed when it is created; to move regions create a new volume there,
and point the script at it (existing rooms are lost, they are not meant to
outlive a deploy by more than a snapshot).

Optional server settings are the environment variables in the README
("Configuration"), set in `machineConfig()` in the script. To roll the bots back
to the old rule-list player without changing code, deploy with
`BOT_STRATEGY=legacy` in the environment of the deploy command; the default is
the planner. `ADMIN_TOKEN` is not
set, so the maintenance-notice endpoints stay off.

## Website (Vercel)

`vercel.json` builds `client/` with Bun and serves `client/dist`, with an SPA
fallback and the `/api` rewrite. One project setting is needed: the environment
variable

```
VITE_WS_URL=wss://monodeal-game.fly.dev/ws
```

(for Production and Preview). It is read at build time, so changing it needs a
new deployment. Deploy with the Vercel CLI from the repository root, or connect
the GitHub repository to the project in the Vercel dashboard for deployments on
every push:

```bash
npx vercel deploy --prod
```

If the Fly app is ever renamed, update the rewrite destination in `vercel.json`
and `VITE_WS_URL`.

## Free hosting (Render), no card needed

Fly's trial stops a machine every 5 minutes until the account has a payment
method, which drops every player. Render's free web service has no such limit
and needs no card. The repository's `Dockerfile` builds the website and the
server into one container, so on Render a single service does everything (the
site, `/api`, `/ws`, `/health`) and Vercel is not needed.

- Create it from the public repository with `render.yaml` (New > Blueprint), or
  New > Web Service > the repository > Runtime Docker > Instance type Free, and
  pick the branch to run. Health check path `/health`.
- The page and the WebSocket share one address, so `VITE_WS_URL` stays unset.
- A free service sleeps after 15 minutes without traffic and wakes on the next
  visit (about a minute). Players connected keep it awake, and the table
  reconnects by itself. Open rooms do not survive a sleep, and the free disk is
  not kept, so there is no snapshot between runs.
- To keep it awake around the clock (one always-on free service fits Render's
  750 free hours a month), a free job on cron-job.org requests `/health` every
  5 minutes. Create it with the cron-job.org API (`PUT /jobs`, url
  `https://monodeal-game.onrender.com/health`, minutes 0,5,...,55).
- It has a small share of a CPU, so bots think a little slower; their time limit
  is fixed, so they play a little less deeply rather than stalling.

## Oracle Cloud (free, always on, no limits)

**Live since 2026-12-02: https://monodeal.duckdns.org** (a `VM.Standard.E2.1.Micro` in Mumbai, 92.4.94.23; the ARM shape had no capacity). `node scripts/check-live.cjs https://monodeal.duckdns.org` passes all four steps.

A real VM on Oracle's Always Free tier, with the whole game in one container
behind Caddy for HTTPS on a free DuckDNS name. Needs a credit card for
verification only, and the account must never be upgraded (an account that is not
upgraded cannot be billed). Step by step for the owner: `docs/ORACLE_SETUP.md`. The VM sets
itself up from one script, `deploy/oracle/setup.sh`, pasted into the instance's
cloud-init; its checks run with `bash deploy/oracle/test-setup.sh`. After it is up,
`node scripts/check-live.cjs https://<address>` plays a bot game over `wss` on it.

## Checks after a deploy

- `https://monodeal-game.fly.dev/health` returns `{"status":"ok",...}`.
- On the website, create a room, add a bot and start: the table should load and
  the bot should play. A "Reconnecting…" banner that never clears means the
  browser cannot reach `VITE_WS_URL`.

## Costs

Vercel's Hobby plan covers the website. On Fly, one `shared-cpu-1x` machine with
512 MB, a 1 GB volume and the shared IPv4 address come to a few dollars a month.
