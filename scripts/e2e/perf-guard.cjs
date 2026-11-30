'use strict';

// Perf guard: the client must not freeze when a game is created, must not
// grow while it plays, and must keep the cost of a server update bounded.
// Runs on the production build in an emulated iPhone with the CPU slowed 4x
// (what a modest phone does to the page), and fails with a table of the
// numbers when a bound is crossed.
//
//   1. Create Game with the music on: no long task over CREATE_LONG_TASK_MS,
//      nothing decoded into PCM (decodeAudioData is never called), and the
//      renderer's memory stays within MUSIC_RSS_MB after skipping 3 tracks.
//      (Before the music was streamed: a 200-320 ms freeze, 65-100 MB of PCM
//      per track, 1 GB after ten tracks.)
//   2. A long 6-player bot game at instant speed, an autopilot playing the
//      human's seat, game after game: after each game the page is measured at
//      the end screen (forced GC), and the JS heap, event listeners and DOM
//      elements must not climb from the second game to the last. Main-thread
//      time per server update must stay under MS_PER_UPDATE.
//
//   node scripts/e2e/perf-guard.cjs
//   GAMES=8 THROTTLE=6 node scripts/e2e/perf-guard.cjs
//   ONLY=create node scripts/e2e/perf-guard.cjs   # or ONLY=game
//   E2E_SERVER_PORT=3100 E2E_CLIENT_PORT=5273 node scripts/e2e/perf-guard.cjs
//
// The bounds are loose on purpose: they catch a regression of the kind that
// was fixed (2x or worse), not noise between machines. Memory is read from
// /proc, so the RSS checks are skipped where that is not available.
//
// Exits 1 if a bound is crossed or a step cannot complete.

const fs = require('node:fs');
const { chromium, devices } = require('playwright');
const { withStack, stageGame } = require('./harness.cjs');

const THROTTLE = Number(process.env.THROTTLE || 4);
const GAMES = Number(process.env.GAMES || 5); // games to play to the end screen
const GAME_DEADLINE_S = Number(process.env.GAME_DEADLINE_S || 240);
const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT || 5173);
const BASE = `http://localhost:${CLIENT_PORT}`;
const PHONE = devices['iPhone 16 Pro'];
const ONLY = process.env.ONLY || ''; // 'create' or 'game' runs just that part

const LIMITS = {
  CREATE_LONG_TASK_MS: 150, // before: 200-320
  MUSIC_RSS_MB: 90, // growth after Create + 3 skipped tracks; before: 300+
  HEAP_GROWTH_MB: 6, // JS heap, second game end -> last game end
  LISTENER_GROWTH: 25,
  DOM_ELEMENTS: 3000, // at a game end screen; a game holds ~1300
  MS_PER_UPDATE: 70, // main-thread ms per server update at 4x; 34-40 now, 41-55 before
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const check = (ok, what, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(what);
};

// ── Browser plumbing ─────────────────────────────────────────────────────

function observePage() {
  window.__longTasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__longTasks.push({ start: e.startTime, ms: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // No long task API; the check below reports it.
  }
  window.__decoded = 0;
  if (window.AudioContext) {
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = function (...args) {
      window.__decoded++;
      return decode.apply(this, args);
    };
  }
}

async function newPhone(browser, storage) {
  const context = await browser.newContext({
    userAgent: PHONE.userAgent,
    viewport: { width: 402, height: 874 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  await context.addInitScript(observePage);
  await context.addInitScript((entries) => {
    try {
      for (const [key, value] of Object.entries(entries)) {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(value));
      }
    } catch {
      // Storage unavailable.
    }
  }, storage);
  const page = await context.newPage();
  page.on('pageerror', (err) => console.warn(`[perf-guard] page error: ${err.message}`));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('HeapProfiler.enable');
  if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  return { context, page, cdp };
}

async function metrics(cdp) {
  const { metrics: list } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
}

/** Total resident memory of the browser's renderer processes in MB, or null. */
async function rendererMB(browser) {
  try {
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    await session.detach();
    let kb = 0;
    for (const p of processInfo) {
      if (p.type !== 'renderer') continue;
      kb += Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p.id}/status`, 'utf8'))[1]);
    }
    return kb / 1024;
  } catch {
    return null;
  }
}

// ── 1. Create Game with the music on ─────────────────────────────────────

async function checkCreate(browser) {
  console.log('\n-- Create Game with the music on, then skipping tracks');
  const { context, page } = await newPhone(browser, {
    'coopoly-music': { state: { enabled: true }, version: 0 },
  });
  try {
    await page.goto(BASE);
    await page.getByPlaceholder('Enter your name').fill('Tester');
    await sleep(1500);
    const before = await rendererMB(browser);
    const t0 = await page.evaluate(() => performance.now());
    await page.getByRole('button', { name: /create game/i }).tap();
    await page.waitForURL(/\/room\//, { timeout: 60_000 });
    await sleep(6000); // the music loads and starts
    for (let i = 0; i < 3; i++) {
      await page.getByTitle(/next track/i).first().tap();
      await sleep(3500);
    }
    const info = await page.evaluate((from) => ({
      worst: Math.max(0, ...window.__longTasks.filter((t) => t.start >= from).map((t) => t.ms)),
      decoded: window.__decoded,
    }), t0);
    const after = await rendererMB(browser);
    check(info.worst <= LIMITS.CREATE_LONG_TASK_MS, 'no long task while creating a game and skipping tracks',
      `worst ${Math.round(info.worst)} ms, limit ${LIMITS.CREATE_LONG_TASK_MS}`);
    check(info.decoded === 0, 'no track is decoded into PCM', `${info.decoded} decodeAudioData calls`);
    if (before !== null && after !== null) {
      check(after - before <= LIMITS.MUSIC_RSS_MB, 'memory stays flat while the music plays',
        `+${Math.round(after - before)} MB, limit ${LIMITS.MUSIC_RSS_MB}`);
    }
  } finally {
    await context.close();
  }
}

// ── 2. A long game ───────────────────────────────────────────────────────

const PAY_TYPES = new Set(['rent', 'debtCollector', 'birthday']);

/** The pending question for `me`, if any (the client's isPlayerWaitingForAction). */
function isWaiting(state, me) {
  const turn = state.turn;
  if (!turn) return false;
  if ((turn.pendingWildcardAssignments || []).some((a) => a.playerId === me)) return true;
  if (turn.pendingWildcardAssignment && turn.pendingWildcardAssignment.playerId === me) return true;
  const pa = turn.pendingAction;
  if (!pa) return false;
  if (pa.justSayNoChain) {
    const c = pa.justSayNoChain;
    return c.targetPlayerId !== me && (pa.sourcePlayerId === me || me === c.initiatorTargetId);
  }
  return pa.targetPlayerIds.includes(me) && !pa.respondedPlayerIds.includes(me);
}

/** One move for the human seat: bank or play whatever is in hand, pay, end the turn. */
function nextMove(state, me, refused) {
  if (state.phase !== 'playing' || !state.turn) return null;
  const turn = state.turn;
  const mine = state.players.find((p) => p.id === me);
  if (!mine) return null;
  if (isWaiting(state, me)) {
    const wild = (turn.pendingWildcardAssignments || []).find((a) => a.playerId === me)
      || (turn.pendingWildcardAssignment && turn.pendingWildcardAssignment.playerId === me ? turn.pendingWildcardAssignment : null);
    if (wild) return { type: 'ASSIGN_RECEIVED_WILDCARD', payload: { cardId: wild.cardId, color: wild.availableColors[0] } };
    const pa = turn.pendingAction;
    if (pa.justSayNoChain || !PAY_TYPES.has(pa.type)) return { type: 'ACCEPT_ACTION' };
    const cards = [...mine.bank, ...mine.properties.flatMap((s) => [...s.cards, ...(s.house ? [s.house] : []), ...(s.hotel ? [s.hotel] : [])])]
      .filter((c) => c.value > 0)
      .sort((a, b) => a.value - b.value);
    let sum = 0;
    const pick = [];
    for (const c of cards) {
      if (sum >= (pa.amount || 0)) break;
      pick.push(c.id);
      sum += c.value;
    }
    return { type: 'PAY_WITH_CARDS', payload: { cardIds: pick } };
  }
  if (turn.playerId !== me || turn.phase !== 'play') return null;
  const hand = mine.hand || [];
  if (turn.cardsPlayed < state.settings.movesPerTurn) {
    const card = hand.find((c) => !refused.has(c.id));
    if (card) {
      return card.type === 'property' || card.type === 'propertyWildcard'
        ? { type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: card.id, asColor: card.colors && card.colors[0] } }
        : { type: 'PLAY_CARD_TO_BANK', payload: { cardId: card.id } };
    }
  }
  const limit = state.settings.maxHandSize;
  if (limit !== 999 && hand.length > limit) {
    const lowest = [...hand].sort((a, b) => a.value - b.value).slice(0, hand.length - limit).map((c) => c.id);
    return { type: 'DISCARD_CARDS', payload: { cardIds: lowest } };
  }
  return { type: 'END_TURN' };
}

async function checkLongGame(browser) {
  console.log(`\n-- ${GAMES} games of 6 players at instant bot speed`);
  const staged = await stageGame({
    bots: 5,
    settings: { botSpeed: 'instant', turnTimer: 600, setsToWin: 5, deckCount: 2 },
  });

  // The human's moves go out over a second socket on the same seat, opened
  // before the page so that the page takes over the broadcasts. That keeps
  // the autopilot independent of the CPU-throttled page.
  const controller = new WebSocket(`${BASE.replace('http', 'ws')}/ws`);
  await new Promise((resolve, reject) => {
    controller.onopen = resolve;
    controller.onerror = () => reject(new Error('controller socket'));
  });
  const joined = new Promise((resolve) => {
    controller.onmessage = (e) => JSON.parse(e.data).type === 'ROOM_JOINED' && resolve();
  });
  controller.send(JSON.stringify({ type: 'JOIN_ROOM', payload: { roomCode: staged.roomCode, playerName: staged.playerName, playerId: staged.playerId } }));
  await joined;

  const { context, page, cdp } = await newPhone(browser, {
    'coopoly-settings': { state: { playerId: staged.playerId, playerName: staged.playerName, roomCode: staged.roomCode }, version: 0 },
  });
  const send = (message) => controller.send(JSON.stringify(message));
  const refused = new Set();
  let last = null;
  let state = null;
  let updates = 0;
  let sentAt = 0;
  let lastActivity = Date.now();
  let gamesEnded = 0;
  let finishedHandled = false;
  const endSamples = [];

  const think = () => {
    if (!state || state.phase !== 'playing') return;
    const move = nextMove(state, staged.playerId, refused);
    if (!move) return;
    last = move;
    sentAt = Date.now();
    send(move);
  };
  controller.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type !== 'ERROR') return;
    if (last && last.payload && last.payload.cardId) refused.add(last.payload.cardId);
    lastActivity = Date.now();
  };

  const sampleEnd = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    await cdp.send('HeapProfiler.collectGarbage');
    const m = await metrics(cdp);
    const elements = await page.evaluate(() => document.getElementsByTagName('*').length);
    endSamples.push({ game: gamesEnded, heapMB: m.JSHeapUsedSize / 1e6, listeners: m.JSEventListeners, elements });
  };

  await cdp.send('Network.enable');
  cdp.on('Network.webSocketFrameReceived', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.response.payloadData);
    } catch {
      return;
    }
    const next = msg.payload && msg.payload.state;
    if (!next) return;
    updates++;
    lastActivity = Date.now();
    // Frames reach us late (the page is throttled); one stamped before our
    // last move was sent cannot show its effect.
    if (next.serverNow && next.serverNow < sentAt) return;
    state = next;
    if (state.phase === 'finished') {
      if (finishedHandled) return;
      finishedHandled = true;
      gamesEnded++;
      setTimeout(async () => {
        await sampleEnd();
        console.log(`   game ${gamesEnded} over: heap ${endSamples.at(-1).heapMB.toFixed(1)} MB, listeners ${endSamples.at(-1).listeners}, elements ${endSamples.at(-1).elements}`);
        if (gamesEnded < GAMES) {
          finishedHandled = false;
          send({ type: 'REMATCH' });
        }
      }, 2500);
      return;
    }
    think();
  });
  // If nothing has moved for a few seconds (a refused move), try again.
  const watchdog = setInterval(() => {
    if (Date.now() - lastActivity > 3000) {
      lastActivity = Date.now();
      think();
    }
  }, 1000);

  try {
    await page.goto(`${BASE}/game/${staged.roomCode}`);
    await page.waitForFunction(() => document.querySelectorAll('[draggable="false"]').length > 0, null, { timeout: 60_000 });
    await sleep(1500);
    const start = await metrics(cdp);
    const updatesAtStart = updates;
    const deadline = Date.now() + GAME_DEADLINE_S * 1000;
    while (endSamples.length < GAMES && Date.now() < deadline) await sleep(500);
    const end = await metrics(cdp);

    check(endSamples.length >= GAMES, `played ${GAMES} games to the end screen`, `${endSamples.length} within ${GAME_DEADLINE_S}s`);
    if (endSamples.length >= 3) {
      const first = endSamples[1]; // the first game warms caches
      const lastSample = endSamples.at(-1);
      check(lastSample.heapMB - first.heapMB <= LIMITS.HEAP_GROWTH_MB, 'JS heap does not grow from game to game',
        `${first.heapMB.toFixed(1)} -> ${lastSample.heapMB.toFixed(1)} MB, limit +${LIMITS.HEAP_GROWTH_MB}`);
      check(lastSample.listeners - first.listeners <= LIMITS.LISTENER_GROWTH, 'event listeners do not pile up',
        `${first.listeners} -> ${lastSample.listeners}, limit +${LIMITS.LISTENER_GROWTH}`);
      check(Math.max(...endSamples.map((s) => s.elements)) <= LIMITS.DOM_ELEMENTS, 'the DOM stays bounded',
        `at most ${Math.max(...endSamples.map((s) => s.elements))} elements, limit ${LIMITS.DOM_ELEMENTS}`);
    }
    const handled = updates - updatesAtStart;
    if (handled > 100) {
      const perUpdate = ((end.TaskDuration - start.TaskDuration) * 1000) / handled;
      check(perUpdate <= LIMITS.MS_PER_UPDATE, 'main-thread time per server update stays bounded',
        `${perUpdate.toFixed(1)} ms over ${handled} updates at ${THROTTLE}x, limit ${LIMITS.MS_PER_UPDATE}`);
    } else {
      check(false, 'enough server updates to measure', `${handled}`);
    }
  } finally {
    clearInterval(watchdog);
    controller.close();
    await context.close();
  }
}

// ── Main ─────────────────────────────────────────────────────────────────

withStack(
  async () => {
    const browser = await chromium.launch();
    try {
      if (ONLY !== 'game') await checkCreate(browser);
      if (ONLY !== 'create') await checkLongGame(browser);
    } finally {
      await browser.close();
    }
  },
  { prod: true },
)
  .then(() => {
    if (failures.length) {
      console.error(`\nperf-guard FAILED: ${failures.join('; ')}`);
      process.exitCode = 1;
    } else {
      console.log('\nperf-guard passed');
    }
  })
  .catch((err) => {
    console.error(`perf-guard FAILED: ${err.message}`);
    process.exitCode = 1;
  });
