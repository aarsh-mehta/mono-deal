'use strict';

// Browser verification harness: stage a game on a throwaway local stack and
// open it in Chromium at any viewport. Verification tooling only; the app
// code never imports this.
//
//   const { chromium } = require('playwright');
//   const { withStack, stageGame, openGame } = require('./harness.cjs');
//
//   await withStack(async () => {
//     const staged = await stageGame({ bots: 3 });
//     const browser = await chromium.launch();
//     const page = await openGame(browser, staged, { width: 1280, height: 800 });
//     ...
//   });
//
// Playwright and Chromium are installed globally, so this needs no
// dependency of its own. Run the file directly for a smoke test.
// (The harness never requires playwright itself; callers bring the browser.)

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER_DIR = path.join(ROOT, 'server');
const CLIENT_DIR = path.join(ROOT, 'client');

// Override to run next to another stack (E2E_SERVER_PORT is also what
// client/vite.config.ts proxies to).
const SERVER_PORT = Number(process.env.E2E_SERVER_PORT || 3000);
const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT || 5173);
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
// Everything the browser talks to goes through Vite, which proxies /api and
// /ws to the server (client/vite.config.ts), so the harness takes that route
// too.
const CLIENT_URL = `http://localhost:${CLIENT_PORT}`;

const PLAYER_NAME = 'Tester';
// The server's default 30 s turn clock starts at START_GAME and keeps running
// while the staging socket is closed (bots stay connected), so a cold Vite
// page load would see the staged turn force-ended. A long timer survives that
// and keeps the timer pill in the UI, unlike turnTimer 0 ("off").
const DEFAULT_STAGE_SETTINGS = { turnTimer: 600 };
const STORAGE_KEY = 'coopoly-settings';
// A card in the player's hand. The desktop layout fans the hand inside
// [data-fan-hand]. The compact layout's peek rail has no hook of its own, but
// its card wrappers are the only draggable={false} elements in the client.
const HAND_CARD_SELECTOR = '[data-fan-hand] > *, [draggable="false"]';

// ---------------------------------------------------------------------------
// withStack
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRunning(child) {
  return child.exitCode === null && child.signalCode === null;
}

/** Signal the child's whole process group; vite and bun can have children. */
function signalGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}

/** Start a child in its own process group, keeping the tail of its output. */
function start(label, command, args, { cwd, env }) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const tail = [];
  const keep = (chunk) => {
    tail.push(...chunk.toString().split('\n').filter(Boolean));
    tail.splice(0, Math.max(0, tail.length - 30));
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('error', (err) => keep(`failed to start: ${err.message}`));
  return { label, child, tail };
}

/** SIGTERM the group, then SIGKILL if it has not gone within a few seconds. */
async function stop({ child }) {
  if (!isRunning(child)) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  signalGroup(child, 'SIGTERM');
  const killer = setTimeout(() => signalGroup(child, 'SIGKILL'), 3000);
  await exited;
  clearTimeout(killer);
}

/** `vite build` into client/dist; rejects with the tail of its output. */
function build(vite) {
  return new Promise((resolve, reject) => {
    // E2E_BUILD_ARGS="--minify false" keeps function names for CPU profiles.
    const extra = (process.env.E2E_BUILD_ARGS || '').split(' ').filter(Boolean);
    const proc = start('vite build', vite, ['build', ...extra], { cwd: CLIENT_DIR, env: {} });
    proc.child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`vite build failed:\n${proc.tail.join('\n')}`)),
    );
  });
}

async function answers(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

/** Poll `url` until it returns 2xx, or fail early if its process dies. */
async function waitUntilUp(url, { label, child, tail }, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isRunning(child)) {
      throw new Error(`${label} exited before it came up:\n${tail.join('\n')}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(200);
  }
  throw new Error(
    `${label} did not answer ${url} within ${timeoutMs / 1000}s:\n${tail.join('\n')}`,
  );
}

/**
 * Run `fn` against a fresh local stack: the game server on :3000 (rooms in
 * memory only) and the Vite dev server on :5173. Both are always killed
 * afterwards, whether `fn` returns, throws or the process is interrupted.
 * Resolves to whatever `fn` returns.
 *
 * `prod: true` (or E2E_PROD=1) serves the production build instead of the
 * dev server: `vite build`, then `vite preview` on the same port with the
 * same /api and /ws proxy. Measure performance that way; React's dev build
 * is several times slower and holds extra memory.
 */
async function withStack(fn, { prod = process.env.E2E_PROD === '1' } = {}) {
  // Another server already on these ports would answer our health check and
  // we would stage games on it instead.
  for (const [port, url] of [
    [SERVER_PORT, `${SERVER_URL}/health`],
    [CLIENT_PORT, CLIENT_URL],
  ]) {
    if (await answers(url)) {
      throw new Error(`Port ${port} is already in use; stop whatever is running there first.`);
    }
  }

  const vite = path.join(CLIENT_DIR, 'node_modules', '.bin', 'vite');
  for (const [dir, installed] of [
    [SERVER_DIR, path.join(SERVER_DIR, 'node_modules')],
    [CLIENT_DIR, vite],
  ]) {
    if (!fs.existsSync(installed)) {
      throw new Error(`${dir} has no dependencies installed; run "bun install" there first.`);
    }
  }

  const procs = [];
  const killNow = () => procs.forEach(({ child }) => signalGroup(child, 'SIGKILL'));
  const onSignal = (signal) => {
    Promise.all(procs.map(stop)).finally(() =>
      process.exit(128 + (signal === 'SIGINT' ? 2 : 15)),
    );
  };
  const onSigint = () => onSignal('SIGINT');
  const onSigterm = () => onSignal('SIGTERM');
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  process.on('exit', killNow);

  try {
    const server = start('server', 'bun', ['src/index.ts'], {
      cwd: SERVER_DIR,
      env: {
        PORT: String(SERVER_PORT),
        ROOM_PERSISTENCE: 'false',
        NODE_ENV: 'development',
        ANALYTICS_ENABLED: 'false',
      },
    });
    procs.push(server);
    if (prod) await build(vite);
    const client = start(
      'vite',
      vite,
      [...(prod ? ['preview'] : []), '--port', String(CLIENT_PORT), '--strictPort'],
      { cwd: CLIENT_DIR, env: { E2E_SERVER_PORT: String(SERVER_PORT) } },
    );
    procs.push(client);

    await Promise.all([
      waitUntilUp(`${SERVER_URL}/health`, server),
      waitUntilUp(CLIENT_URL, client),
    ]);
    return await fn();
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    await Promise.all(procs.map(stop));
    process.off('exit', killNow);
  }
}

// ---------------------------------------------------------------------------
// stageGame
// ---------------------------------------------------------------------------

const SERVER_REPLY_TIMEOUT_MS = 5000;

/**
 * A WebSocket to the server with the bookkeeping staging needs: the latest
 * state the server sent, and waits that fail with the server's own message
 * when it answers a request with ERROR.
 */
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const waiting = new Set();
    let state = null;
    let closed = false;

    const conn = {
      get state() {
        return state;
      },
      post(message) {
        ws.send(JSON.stringify(message));
      },
      /** Resolve with the first message `match` accepts. */
      next(what, match) {
        return new Promise((ok, fail) => {
          const waiter = { match, ok, fail };
          waiter.timer = setTimeout(() => {
            waiting.delete(waiter);
            fail(new Error(`Timed out after ${SERVER_REPLY_TIMEOUT_MS}ms waiting for ${what}`));
          }, SERVER_REPLY_TIMEOUT_MS);
          waiting.add(waiter);
          if (closed) settle(waiter, new Error('staging socket closed'));
        });
      },
      close() {
        ws.close();
      },
    };

    function settle(waiter, result) {
      clearTimeout(waiter.timer);
      waiting.delete(waiter);
      if (result instanceof Error) waiter.fail(result);
      else waiter.ok(result);
    }

    ws.onopen = () => resolve(conn);
    ws.onerror = () => reject(new Error(`Could not open a WebSocket to ${url}`));
    ws.onclose = () => {
      closed = true;
      for (const waiter of [...waiting]) settle(waiter, new Error('staging socket closed'));
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.payload && msg.payload.state) state = msg.payload.state;
      if (msg.type === 'ERROR') {
        console.warn(`[harness] server error: ${msg.payload.message}`);
        for (const waiter of [...waiting]) settle(waiter, new Error(msg.payload.message));
        return;
      }
      for (const waiter of [...waiting]) {
        if (waiter.match(msg)) settle(waiter, msg);
      }
    };
  });
}

/**
 * Create a room, seat a human host plus `bots` bots and start the game, then
 * hand the table to `devSetup` to arrange. Resolves to the staging player's
 * credentials, which `openGame` seeds into a browser.
 *
 * `devSetup(send, getState)` is optional and may be async:
 *   - `send(message)` posts a ClientMessage and resolves with the next
 *     ClientGameState the server broadcasts (the staging player's view), or
 *     rejects with the server's error text. DEV_* messages that leave out
 *     `targetPlayerId` are aimed at the staging player.
 *   - `getState()` returns the latest ClientGameState seen.
 * The host acts first, with the usual 3 plays per turn; stage the table before
 * ending that turn, since bots take over once it ends. Nothing here runs in
 * the browser, so `devSetup` can close over anything in the calling script.
 *
 * `settings` (optional) are game settings sent when the room is created (see
 * GameSettings in server/src/models/types.ts), merged over the harness default
 * `{ turnTimer: 600 }`. The default matters: the clock starts at START_GAME
 * and keeps running after this function closes its socket (bots stay
 * connected), so the server's own 30 s would force-end the staged turn if the
 * browser took longer than that to open the game. Even at 600 s, `openGame`
 * must reach the room within about 60 s of this returning: the staging seat
 * is only held that long (SEAT_HOLD_MS in the websocket handler) before the
 * server drops it. Pass `settings: { turnTimer: 0 }` for no clock at all.
 *
 * `start: false` stops at the waiting room (the bots seated, no START_GAME;
 * `devSetup` does not run), and `isPublic: true` lists the room on the public
 * games screen (only while its host is connected: `keepOpen: true` leaves the
 * staging socket open, and the result's `close()` shuts it). Open a room with
 * `openGame(..., { route: 'room' })`.
 */
async function stageGame({
  bots,
  devSetup,
  settings,
  start = true,
  isPublic = false,
  keepOpen = false,
} = {}) {
  if (!Number.isInteger(bots) || bots < 1) {
    throw new Error('stageGame needs bots >= 1; a game needs at least two players');
  }

  const created = await fetch(`${CLIENT_URL}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { ...DEFAULT_STAGE_SETTINGS, ...settings } }),
  });
  if (!created.ok) throw new Error(`POST /api/rooms failed: ${created.status}`);
  const { roomCode } = await created.json();

  const conn = await connect(`${CLIENT_URL.replace('http', 'ws')}/ws`);
  let leaveOpen = false;
  try {
    const isStateUpdate = (m) => m.type === 'GAME_STATE_UPDATE';

    const joined = conn.next('ROOM_JOINED', (m) => m.type === 'ROOM_JOINED');
    conn.post({ type: 'JOIN_ROOM', payload: { roomCode, playerName: PLAYER_NAME } });
    const { playerId } = (await joined).payload;

    // Wait on the resulting seat count rather than "the next update": joining
    // is followed by an update of its own that would answer the wrong request.
    for (let seats = 2; seats <= bots + 1; seats++) {
      const seated = waitForState(conn, (s) => s.players.length === seats, `seat ${seats}`);
      conn.post({ type: 'ADD_BOT' });
      await seated;
    }

    if (isPublic) conn.post({ type: 'SET_ROOM_VISIBILITY', payload: { isPublic: true } });

    if (start) {
      const started = waitForState(conn, (s) => s.phase === 'playing', 'the game to start');
      conn.post({ type: 'START_GAME' });
      await started;
    }

    if (start && devSetup) {
      const send = (message) => {
        const aimed =
          message.type.startsWith('DEV_') && message.payload?.targetPlayerId === undefined
            ? { ...message, payload: { ...message.payload, targetPlayerId: playerId } }
            : message;
        const reply = conn
          .next(`a state update after ${message.type}`, isStateUpdate)
          .then((m) => m.payload.state);
        // A caller that does not await must not crash the process on a
        // rejection; the server's error has already been logged.
        reply.catch(() => {});
        conn.post(aimed);
        return reply;
      };
      await devSetup(send, () => conn.state);
    }

    // A public room is listed only while its host is connected.
    leaveOpen = keepOpen;
    return { roomCode, playerId, playerName: PLAYER_NAME, close: () => conn.close() };
  } finally {
    // The seat is held for a minute once this closes; openGame takes it back.
    if (!leaveOpen) conn.close();
  }
}

/** Resolve once `test` passes for a state the server has sent. */
async function waitForState(conn, test, what) {
  if (conn.state && test(conn.state)) return conn.state;
  const msg = await conn.next(what, (m) => m.payload?.state && test(m.payload.state));
  return msg.payload.state;
}

// ---------------------------------------------------------------------------
// openGame
// ---------------------------------------------------------------------------

/**
 * Open `staged` (from `stageGame`) in a fresh browser context at `viewport`
 * ({ width, height }) and wait until the staging player's hand has rendered.
 * Resolves to the page; `page.context().close()` tears the context down.
 *
 * `options` (optional):
 *   - `contextOptions`: merged over the context defaults, e.g. a Playwright
 *     device descriptor's `deviceScaleFactor`, `isMobile` and `hasTouch` to
 *     emulate a phone (there is no WebKit here, so iOS is emulated in
 *     Chromium; see mobile.cjs).
 *   - `safeArea`: `{ top, bottom, left, right }` in CSS px, applied through
 *     CDP as the page's env(safe-area-inset-*), as a notched iPhone reports.
 *   - `route`: the screen to open, `'game'` (default, waits for the hand),
 *     `'room'` (the waiting room) or any path starting with `/` (waits for
 *     the page to settle; the seat is still the staged player's).
 */
async function openGame(browser, staged, viewport = { width: 1280, height: 800 }, options = {}) {
  const { roomCode, playerId, playerName } = staged;
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    ...options.contextOptions,
  });

  // On load the client re-joins from these credentials (README "Graceful
  // Updates"), so the seat staged above is reclaimed without any lobby UI.
  // The key is only written when absent: a reload must keep what the app has
  // saved since.
  await context.addInitScript(
    ({ key, persisted }) => {
      try {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(persisted));
      } catch {
        // Storage unavailable; the test will fail at the wait below.
      }
    },
    {
      key: STORAGE_KEY,
      persisted: {
        state: { playerId, playerName, roomCode },
        version: 0,
      },
    },
  );

  try {
    const page = await context.newPage();
    page.on('pageerror', (err) => console.warn(`[harness] page error: ${err.message}`));
    if (options.safeArea) {
      const { top = 0, bottom = 0, left = 0, right = 0 } = options.safeArea;
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', {
        insets: { top, bottom, left, right },
      });
    }
    const route = options.route || 'game';
    const url = route.startsWith('/')
      ? route
      : route === 'room'
        ? `/room/${roomCode}`
        : `/game/${roomCode}`;
    await page.goto(`${CLIENT_URL}${url}`);
    if (route !== 'game') {
      // Not a table: no hand to wait for. Let the entrance animation finish.
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(900);
      return page;
    }
    // Rendered and finished fading in, so a screenshot or a drag that follows
    // does not catch the hand mid-entrance.
    await page.waitForFunction(
      (selector) => {
        const cards = [...document.querySelectorAll(selector)];
        return cards.length > 0 && cards.every((c) => getComputedStyle(c).opacity === '1');
      },
      HAND_CARD_SELECTOR,
      { timeout: 20_000 },
    );
    return page;
  } catch (err) {
    await context.close();
    throw err;
  }
}

module.exports = { withStack, stageGame, openGame };

// ---------------------------------------------------------------------------
// Smoke test: node scripts/e2e/harness.cjs
// ---------------------------------------------------------------------------

if (require.main === module) {
  const assert = require('node:assert');
  const os = require('node:os');
  const { chromium } = require('playwright');
  const OUT_DIR = process.env.E2E_OUT_DIR || path.join(os.tmpdir(), 'e2e');

  withStack(async () => {
    const staged = await stageGame({
      bots: 3,
      devSetup: (send, getState) =>
        assert.strictEqual(getState().settings.turnTimer, 600, 'staged turn timer default'),
    });
    console.log('staged', staged);
    const browser = await chromium.launch();
    try {
      const page = await openGame(browser, staged, { width: 1280, height: 800 });
      fs.mkdirSync(OUT_DIR, { recursive: true });
      const shot = path.join(OUT_DIR, 'smoke-1280x800.png');
      await page.screenshot({ path: shot });
      console.log('screenshot', shot);
    } finally {
      await browser.close();
    }
  }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
