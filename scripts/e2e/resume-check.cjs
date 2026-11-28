'use strict';

// Resume check: does the client resync when the app comes back to the
// foreground? A phone that slept, or a network that changed, leaves the
// WebSocket looking open while nothing arrives on it (a half-open socket fires
// no `close`), so the table silently shows stale state until the player
// refreshes. In a real browser against a staged game this checks that
//   1. a `visibilitychange` to "visible" re-joins within 500 ms (exactly one
//      JOIN_ROOM), the server answers it, and the player is still on the game
//      table afterwards; a `visibilitychange` to "hidden" does nothing;
//   2. the `online` event does the same;
//   3. a healthy socket survives the 4 s probe: no close, no second socket;
//   4. with the socket closed and the 2 s reconnect timer pending, `online`
//      reconnects at once, and the timer, firing while that new socket is
//      still connecting, does not open a second one;
//   5. a half-open socket (alive from the browser's side, silent for good) is
//      replaced: the foreground event re-joins, and when nothing answers the
//      client drops that socket and reconnects, so state that changed while it
//      was dead (a card injected from another connection) shows up;
//   6. the lobby and a spectator resync with their own message
//      (LIST_PUBLIC_ROOMS / SPECTATE_ROOM), never a JOIN_ROOM.
//
// Half-open is made for real: Chromium is pointed (host-resolver-rules) at a
// small TCP proxy in this file that forwards the app's /ws connections to the
// dev server until told to freeze them. A frozen connection stays established
// on both ends and carries nothing, which is how a dead path looks to the
// browser, close handshake included.
//
//   node scripts/e2e/resume-check.cjs
//   E2E_OUT_DIR=/some/dir node scripts/e2e/resume-check.cjs
//
// Writes resume-check.json (every check, with timings) to the output dir, plus
// a screenshot of the table if anything failed. Exits 1 if any check fails.

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

const OUT_DIR = process.env.E2E_OUT_DIR || path.join(os.tmpdir(), 'e2e');

// The harness fixes the dev server on 5173; the proxy sits beside it.
const APP_PORT = 5173;
const PROXY_PORT = 5174;
const APP_URL = `http://localhost:${APP_PORT}`;
const WS_URL = `ws://localhost:${APP_PORT}/ws`;

const RESYNC_WITHIN_MS = 500; // from the event to the frame on the wire
const SETTLE_MS = 400; // quiet time to count frames after the first one
const PROBE_MS = 4000; // the client's probe window (useWebSocket)
const RECONNECT_MS = 2000; // the client's reconnect delay after a close
// Half-open: the probe fires at 4 s and the client reconnects then. Closing the
// dead socket and waiting for its `onclose` instead takes about a minute in
// Chromium (the close handshake never gets a reply), which is what this budget
// rules out.
const HALF_OPEN_BUDGET_MS = PROBE_MS + RECONNECT_MS;
const HAND_CARD = '[data-fan-hand] > *';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

const results = [];

/** Record one check. A check that cannot run is recorded as a failure. */
function check(name, pass, detail = '') {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(pass);
}

/** Poll `test` until it is truthy or `timeoutMs` passes. Resolves to the value. */
async function waitUntil(test, timeoutMs, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() >= deadline) return false;
    await sleep(stepMs);
  }
}

// ---------------------------------------------------------------------------
// Watching the page's sockets
// ---------------------------------------------------------------------------

function typeOf(payload) {
  try {
    return JSON.parse(payload).type;
  } catch {
    return '?';
  }
}

/**
 * Record the app's /ws sockets on `page` (Vite's own HMR socket is not one):
 * when each opened and closed, and every frame with the time it was seen.
 * Must be attached before the page loads its socket.
 */
function watchSockets(page) {
  const sockets = [];
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).pathname !== '/ws') return;
    const rec = { createdAt: Date.now(), closedAt: null, sent: [], received: [] };
    ws.on('framesent', ({ payload }) => rec.sent.push({ at: Date.now(), type: typeOf(payload) }));
    ws.on('framereceived', ({ payload }) =>
      rec.received.push({ at: Date.now(), type: typeOf(payload) }),
    );
    ws.on('close', () => {
      rec.closedAt = Date.now();
    });
    sockets.push(rec);
  });
  return sockets;
}

const framesOf = (sockets, kind, type, since) =>
  sockets.flatMap((s) => s[kind]).filter((f) => f.type === type && f.at >= since);

/** Pretend the page just came back: visibilityState is forced, then the event fires. */
function fireVisibility(page, state) {
  return page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

function fireOnline(page) {
  return page.evaluate(() => window.dispatchEvent(new Event('online')));
}

const handCount = (page) => page.locator(HAND_CARD).count();

// ---------------------------------------------------------------------------
// A TCP proxy that can leave the app's sockets dead
// ---------------------------------------------------------------------------

/**
 * Forwards everything from `listenPort` to `targetPort`. `freeze()` turns
 * every app socket (the /ws upgrade, told apart by its first request line)
 * into a half-open one: still established at both ends, but nothing flows and
 * neither side's close reaches the other. Connections opened afterwards are
 * healthy, like a network that came back. Vite's HMR socket is never touched:
 * it would reload the page once it reconnected.
 */
function startProxy(listenPort, targetPort) {
  const pairs = new Set();
  let slowNextApp = 0;
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, '127.0.0.1');
    const pair = { client, upstream, isApp: false, sniffed: false, frozen: false, delayMs: 0 };
    pairs.add(pair);
    const end = () => {
      pairs.delete(pair);
      client.destroy();
      upstream.destroy();
    };
    client.on('data', (chunk) => {
      if (!pair.sniffed) {
        pair.sniffed = true;
        pair.isApp = /^GET \/ws[ ?]/.test(chunk.toString('latin1', 0, 32));
        if (pair.isApp) [pair.delayMs, slowNextApp] = [slowNextApp, 0];
      }
      if (!pair.frozen) upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      // Equal delays keep the chunks in order.
      setTimeout(() => {
        if (!pair.frozen) client.write(chunk);
      }, pair.delayMs);
    });
    client.on('close', end);
    // A frozen connection's far end going away is not news to the browser.
    upstream.on('close', () => {
      if (!pair.frozen) end();
    });
    client.on('error', () => {});
    upstream.on('error', () => {});
  });

  const appPairs = () => [...pairs].filter((p) => p.isApp);
  return {
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', (err) => reject(new Error(`proxy port ${listenPort}: ${err.message}`)));
        server.listen(listenPort, '127.0.0.1', resolve);
      }),
    freeze: () => appPairs().forEach((p) => (p.frozen = true)),
    /** The next app socket takes `ms` longer to open: the server's replies are held back. */
    slowNextApp: (ms) => {
      slowNextApp = ms;
    },
    /** Cut the app sockets the way a server would, so the browser sees a close. */
    drop: () => appPairs().forEach((p) => p.client.destroy()),
    close: () => {
      for (const p of pairs) {
        p.client.destroy();
        p.upstream.destroy();
      }
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// ---------------------------------------------------------------------------
// A second connection that plays as the staged player
// ---------------------------------------------------------------------------

/** Join `staged`'s seat from Node and give that seat a card, unseen by the page. */
async function injectCardAsPlayer(staged) {
  const ws = new WebSocket(WS_URL);
  const seen = [];
  ws.onmessage = (event) => seen.push(JSON.parse(event.data));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('could not open the side connection'));
  });
  const post = (message) => ws.send(JSON.stringify(message));
  const handSize = () => {
    const last = [...seen].reverse().find((m) => m.type === 'GAME_STATE_UPDATE');
    return last?.payload.state.players.find((p) => p.id === staged.playerId)?.hand?.length;
  };

  post({
    type: 'JOIN_ROOM',
    payload: {
      roomCode: staged.roomCode,
      playerName: staged.playerName,
      playerId: staged.playerId,
    },
  });
  if (!(await waitUntil(() => handSize() !== undefined, 5000))) {
    throw new Error('side connection never got the staged seat back');
  }
  const before = handSize();
  post({
    type: 'DEV_INJECT_CARD',
    payload: { cardType: 'dealBreaker', targetPlayerId: staged.playerId },
  });
  if (!(await waitUntil(() => handSize() === before + 1, 5000))) {
    throw new Error('the server did not add the card');
  }
  return { ws, handSize: handSize() };
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

/** Fire one foreground event and check the re-join that should follow it. */
async function resyncOnEvent(page, sockets, label, fire, timings) {
  const startedAt = Date.now();
  await fire();
  const sent = await waitUntil(
    () => framesOf(sockets, 'sent', 'JOIN_ROOM', startedAt).length >= 1,
    RESYNC_WITHIN_MS,
    10,
  );
  const sentAt = framesOf(sockets, 'sent', 'JOIN_ROOM', startedAt)[0]?.at;
  timings[label] = sent ? sentAt - startedAt : null;
  check(
    `${label}: JOIN_ROOM sent within ${RESYNC_WITHIN_MS} ms`,
    sent,
    sent ? `${sentAt - startedAt} ms` : 'no JOIN_ROOM frame',
  );
  await sleep(SETTLE_MS);
  const count = framesOf(sockets, 'sent', 'JOIN_ROOM', startedAt).length;
  check(`${label}: exactly one JOIN_ROOM`, count === 1, `${count} sent`);
  const answered = framesOf(sockets, 'received', 'ROOM_JOINED', startedAt).length;
  check(`${label}: the server answered with ROOM_JOINED`, answered >= 1, `${answered} received`);
}

async function foregroundChecks(page, sockets, staged, timings) {
  const handBefore = await handCount(page);
  // React's dev double-mount opens (and drops) a socket before the live one,
  // so count from here rather than from zero.
  const open = sockets.length;

  await resyncOnEvent(page, sockets, 'visibilitychange (visible)', () => fireVisibility(page, 'visible'), timings);
  await resyncOnEvent(page, sockets, 'online', () => fireOnline(page), timings);

  // Hidden: nothing to resync for, and no probe to start.
  const hiddenAt = Date.now();
  await fireVisibility(page, 'hidden');
  await sleep(RESYNC_WITHIN_MS + SETTLE_MS);
  const hiddenJoins = framesOf(sockets, 'sent', 'JOIN_ROOM', hiddenAt).length;
  check('visibilitychange (hidden): no JOIN_ROOM', hiddenJoins === 0, `${hiddenJoins} sent`);
  await fireVisibility(page, 'visible'); // leave the page the way a user would

  // Each event left a probe pending, the next one restarted it, and the
  // server answered every re-join, so a healthy socket must outlive them.
  await sleep(PROBE_MS + 700);
  check(
    'healthy socket survives the probe (not closed, no second socket)',
    sockets.length === open && sockets[open - 1].closedAt === null,
    `${sockets.length - open} new socket(s), closed: ${sockets[open - 1].closedAt !== null}`,
  );

  // Re-joining from inside the game must leave the player in it.
  check(
    'still on the game table with the same hand',
    page.url().endsWith(`/game/${staged.roomCode}`) && (await handCount(page)) === handBefore,
    `${page.url().replace(APP_URL, '')}, ${await handCount(page)} cards (was ${handBefore})`,
  );
}

/** The socket is closed and the 2 s timer is pending: `online` must not wait for it. */
async function reconnectNowCheck(page, sockets, proxy, timings) {
  const open = sockets.length;
  // The replacement is slow to open, so the 2 s timer fires while it is still
  // connecting and has to leave it alone.
  proxy.slowNextApp(RECONNECT_MS + 1000);
  proxy.drop();
  const closed = await waitUntil(() => sockets[open - 1].closedAt !== null, 3000, 10);
  check('socket closed by the network (setup)', closed);
  if (!closed) return;

  const firedAt = Date.now();
  await fireOnline(page);
  const reopened = await waitUntil(() => sockets.length === open + 1, 1000, 10);
  const took = reopened ? sockets[open].createdAt - firedAt : null;
  timings.reconnectNowMs = took;
  check(
    `online with the socket closed reconnects at once (not after ${RECONNECT_MS} ms)`,
    reopened && took < RECONNECT_MS / 2,
    reopened ? `${took} ms` : 'no new socket',
  );

  // Let the pending timer fire (while the new socket is still connecting) and
  // the new socket finish opening: the timer must not add a second one.
  await sleep(RECONNECT_MS + 2500);
  check(
    'the reconnect timer opens no second socket',
    sockets.length === open + 1 && sockets[open].closedAt === null,
    `${sockets.length - open} new socket(s)`,
  );
  // The slow socket's replies are held back too, so give the answer time.
  const answered = await waitUntil(
    () => sockets[open].received.some((f) => f.type === 'ROOM_JOINED'),
    5000,
    50,
  );
  check(
    'reconnected socket re-joined and was answered',
    answered && sockets[open].sent.some((f) => f.type === 'JOIN_ROOM'),
  );
}

/** The socket looks open but is dead; something changed meanwhile. */
async function halfOpenCheck(page, sockets, proxy, staged, timings) {
  const staleHand = await handCount(page);
  proxy.freeze();
  const side = await injectCardAsPlayer(staged);
  try {
    await sleep(500);
    check(
      'half-open setup: the page is stale while the server moved on',
      (await handCount(page)) === staleHand && side.handSize === staleHand + 1,
      `page ${await handCount(page)} cards, server ${side.handSize}`,
    );

    const open = sockets.length;
    const firedAt = Date.now();
    await fireVisibility(page, 'visible');
    const sent = await waitUntil(
      () => framesOf(sockets, 'sent', 'JOIN_ROOM', firedAt).length >= 1,
      RESYNC_WITHIN_MS,
      10,
    );
    check('half-open: foreground event sends JOIN_ROOM into the dead socket', sent);

    const reconnected = await waitUntil(() => sockets.length > open, HALF_OPEN_BUDGET_MS, 50);
    const closedAfter = sockets[open - 1].closedAt ? sockets[open - 1].closedAt - firedAt : null;
    const reconnectedAfter = reconnected ? sockets[open].createdAt - firedAt : null;
    timings.halfOpen = { deadSocketClosedAfterMs: closedAfter, newSocketAfterMs: reconnectedAfter };
    check(
      `half-open: client abandons the dead socket and reconnects within ${HALF_OPEN_BUDGET_MS / 1000} s`,
      reconnected,
      reconnected
        ? `new socket ${reconnectedAfter} ms after the event; dead socket's own close: ${closedAfter ?? 'not yet'}`
        : `no new socket; dead socket's own close: ${closedAfter ?? 'not yet'}`,
    );
    if (!reconnected) return;

    const fresh = await waitUntil(
      async () => (await handCount(page)) === staleHand + 1,
      5000,
      50,
    );
    timings.halfOpen.stateResyncedAfterMs = fresh ? Date.now() - firedAt : null;
    check(
      'half-open: state resynced (the injected card is in the hand)',
      fresh,
      `${await handCount(page)} cards, expected ${staleHand + 1}`,
    );
    check(
      'half-open: the new socket re-joined and was answered',
      sockets[open].sent.some((f) => f.type === 'JOIN_ROOM') &&
        sockets[open].received.some((f) => f.type === 'ROOM_JOINED'),
    );
    await sleep(RECONNECT_MS + 500);
    check('half-open: exactly one replacement socket', sockets.length === open + 1, `${sockets.length - open}`);
  } finally {
    side.ws.close();
  }
}

/** Open `url` with no seat at all and fire a foreground event. */
async function seatlessResync(browser, url, wait, expectSent, expectReceived, label) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    const sockets = watchSockets(page);
    await page.goto(url);
    const ready = await waitUntil(
      () => sockets.some((s) => s.received.some((f) => f.type === expectReceived)),
      5000,
      25,
    );
    check(`${label}: connected and subscribed`, ready);
    if (!ready) return;
    await sleep(wait);

    const firedAt = Date.now();
    await fireVisibility(page, 'visible');
    const sent = await waitUntil(
      () => framesOf(sockets, 'sent', expectSent, firedAt).length >= 1,
      RESYNC_WITHIN_MS,
      10,
    );
    check(`${label}: ${expectSent} re-sent within ${RESYNC_WITHIN_MS} ms`, sent);
    await sleep(SETTLE_MS);
    const joins = framesOf(sockets, 'sent', 'JOIN_ROOM', firedAt).length;
    check(`${label}: no JOIN_ROOM`, joins === 0, `${joins} sent`);
    const answered = framesOf(sockets, 'received', expectReceived, firedAt).length;
    check(`${label}: the server answered with ${expectReceived}`, answered >= 1, `${answered} received`);
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function run() {
  const timings = {};
  const proxy = startProxy(PROXY_PORT, APP_PORT);
  await proxy.listen();
  let browser;
  let page;
  try {
    // The page still believes it is on :5173; its sockets go through the proxy.
    browser = await chromium.launch({
      args: [`--host-resolver-rules=MAP localhost:${APP_PORT} 127.0.0.1:${PROXY_PORT}`],
    });

    const staged = await stageGame({ bots: 3 });
    page = await openGame(browser, staged, { width: 1280, height: 800 });
    // openGame returns after the page's own socket is up, too late to watch
    // it: reload with the watcher attached. The saved seat comes back with it.
    const sockets = watchSockets(page);
    await page.reload();
    const joined = await waitUntil(
      () => sockets.some((s) => s.received.some((f) => f.type === 'ROOM_JOINED')),
      10_000,
    );
    check('setup: the table is up and watched', joined && (await handCount(page)) > 0);
    if (!joined) throw new Error('the staged game did not load');

    await foregroundChecks(page, sockets, staged, timings);
    await reconnectNowCheck(page, sockets, proxy, timings);
    await halfOpenCheck(page, sockets, proxy, staged, timings);

    await seatlessResync(browser, `${APP_URL}/`, 300, 'LIST_PUBLIC_ROOMS', 'PUBLIC_ROOMS', 'lobby');

    const watched = await stageGame({
      bots: 3,
      devSetup: (send) => send({ type: 'SET_ROOM_VISIBILITY', payload: { isPublic: true } }),
    });
    await seatlessResync(
      browser,
      `${APP_URL}/spectate/${watched.roomCode}`,
      300,
      'SPECTATE_ROOM',
      'SPECTATING',
      'spectator',
    );
  } catch (err) {
    check(`the script ran to the end (${err.message})`, false);
  } finally {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    if (page && results.some((r) => !r.pass)) {
      await page
        .screenshot({ path: path.join(OUT_DIR, 'resume-check-failure.png') })
        .catch(() => {});
    }
    if (browser) await browser.close();
    await proxy.close();
  }

  const failed = results.filter((r) => !r.pass);
  fs.writeFileSync(
    path.join(OUT_DIR, 'resume-check.json'),
    JSON.stringify({ timings, results }, null, 2),
  );
  console.log(`\n${results.length - failed.length}/${results.length} checks pass. Timings:`, timings);
  return failed.length === 0;
}

withStack(run)
  .then((ok) => {
    if (!ok) process.exitCode = 1;
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
