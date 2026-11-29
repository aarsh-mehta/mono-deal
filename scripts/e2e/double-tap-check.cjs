'use strict';

// Double-tap check: does a card tapped twice go to the server once, and does
// the table stay quiet about it? Before the fix, a quick second tap on a card
// that was still in the hand sent the same play twice, and the server answered
// the second with a red "Card ... not in hand" banner for a play that had
// worked. Checked in a real browser, at a desktop and a phone-sized window:
//   1. a card tapped twice in a row is sent once, leaves the hand once, and no
//      error banner appears;
//   2. with "tap again to play" on, the first tap plays nothing and the second
//      plays the card once (that setting must keep working).
//
// It needs a server that also serves the built client (the way the Docker image
// does), not the Vite dev server:
//
//   (cd client && bun run build)
//   mkdir -p /tmp/e2e-site && rm -rf /tmp/e2e-site/public && cp -r client/dist /tmp/e2e-site/public
//   (cd /tmp/e2e-site && PORT=3100 NODE_ENV=production ROOM_PERSISTENCE=false \
//      bun <repo>/server/src/index.ts) &
//   E2E_BASE_URL=http://localhost:3100 node scripts/e2e/double-tap-check.cjs
//
// Playwright and Chromium are installed globally (see harness.cjs). Exits 1 if
// any check fails.

// Stages a game, opens it in Chromium and double-clicks cards, recording what
// the page sends and what it shows.
const { chromium } = require('playwright');

const BASE = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const WS = `${BASE.replace(/^http/, 'ws')}/ws`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: !!pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS);
    const conn = { state: null, waiters: [] };
    ws.onopen = () => resolve({ ws, conn });
    ws.onerror = () => reject(new Error('ws error'));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.payload && m.payload.state) conn.state = m.payload.state;
      conn.waiters = conn.waiters.filter((w) => !w(m));
    };
  });
}
const waitFor = (conn, test) =>
  new Promise((resolve) => {
    if (conn.state && test(conn.state)) return resolve(conn.state);
    conn.waiters.push((m) => {
      if (m.payload && m.payload.state && test(m.payload.state)) {
        resolve(m.payload.state);
        return true;
      }
      return false;
    });
  });

async function stage(settings, inject) {
  const created = await fetch(`${BASE}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { turnTimer: 0, botSpeed: 'normal', ...settings } }),
  });
  const { roomCode } = await created.json();
  const { ws, conn } = await connect();
  const joined = new Promise((res) => {
    conn.waiters.push((m) => {
      if (m.type === 'ROOM_JOINED') {
        res(m.payload.playerId);
        return true;
      }
      return false;
    });
  });
  ws.send(JSON.stringify({ type: 'JOIN_ROOM', payload: { roomCode, playerName: 'Tester' } }));
  const playerId = await joined;
  ws.send(JSON.stringify({ type: 'ADD_BOT' }));
  await waitFor(conn, (s) => s.players.length === 2);
  ws.send(JSON.stringify({ type: 'START_GAME' }));
  await waitFor(conn, (s) => s.phase === 'playing');
  for (const [cardType, n] of inject) {
    for (let i = 0; i < n; i++) {
      ws.send(JSON.stringify({ type: 'DEV_INJECT_CARD', payload: { cardType, targetPlayerId: playerId } }));
      await sleep(30);
    }
  }
  await sleep(200);
  ws.close();
  return { roomCode, playerId };
}

async function open(browser, staged, viewport, extra = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: viewport.width < 600 });
  await context.addInitScript(
    ({ playerId, roomCode, extra }) => {
      if (!localStorage.getItem('coopoly-settings')) {
        localStorage.setItem(
          'coopoly-settings',
          JSON.stringify({ state: { playerId, playerName: 'Tester', roomCode, ...extra }, version: 0 }),
        );
      }
    },
    { ...staged, extra },
  );
  const page = await context.newPage();
  const sent = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', (f) => {
      try {
        sent.push(JSON.parse(f.payload));
      } catch {}
    });
  });
  const toasts = [];
  await page.exposeFunction('__toast', (t) => toasts.push(t));
  await page.goto(`${BASE}/game/${staged.roomCode}`);
  await page.waitForSelector('[data-fan-hand] > *, [draggable="false"]', { timeout: 20000 });
  await sleep(800);
  // Watch for any red error banner.
  await page.evaluate(() => {
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('.bg-red-600\\/90')) window.__toast(el.textContent);
    }).observe(document.body, { childList: true, subtree: true });
  });
  return { page, sent, toasts, context };
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const [label, viewport] of [
      ['desktop', { width: 1280, height: 800 }],
      ['phone', { width: 390, height: 844 }],
    ]) {
      const staged = await stage({ movesPerTurn: 3, maxHandSize: 999 }, [['money', 6]]);
      const { page, sent, toasts, context } = await open(browser, staged, viewport);
      const cards = page.locator('[data-fan-hand] > *, [draggable="false"]');
      const before = await cards.count();
      const target = cards.nth(before - 1);
      await target.hover();
      const box = await target.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      if (viewport.width < 600) {
        // Two clicks in the same task on the same element: a double tap before
        // the page has had a chance to re-render.
        await target.evaluate((el) => {
          el.click();
          el.click();
        });
      } else {
        await page.mouse.dblclick(x, y);
      }
      await sleep(1200);
      const plays = sent.filter((f) => /^PLAY_/.test(f.type));
      check(`${label}: card tapped twice is sent once`, plays.length === 1, `sent ${plays.map((p) => p.type + ':' + (p.payload && p.payload.cardId)).join(',')}`);
      check(`${label}: no error banner`, toasts.length === 0, toasts.join('|'));
      const after = await cards.count();
      check(`${label}: card left the hand`, after === before - 1, `${before} -> ${after}`);
      await context.close();
    }
    // The tap-again-to-play setting keeps working: the first tap only picks the
    // card out, the second plays it, once.
    for (const [label, viewport] of [
      ['desktop', { width: 1280, height: 800 }],
      ['phone', { width: 390, height: 844 }],
    ]) {
      const staged = await stage({ movesPerTurn: 3, maxHandSize: 999 }, [['money', 4]]);
      const { page, sent, toasts, context } = await open(browser, staged, viewport, { tapToConfirm: true });
      const cards = page.locator('[data-fan-hand] > *, [draggable="false"]');
      const before = await cards.count();
      const target = cards.nth(before - 1);
      await target.hover();
      const box = await target.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.click(x, y);
      await sleep(500);
      const afterFirst = sent.filter((f) => /^PLAY_/.test(f.type)).length;
      await page.mouse.click(x, y);
      await sleep(1200);
      const plays = sent.filter((f) => /^PLAY_/.test(f.type));
      check(`${label} tap-to-confirm: first tap plays nothing`, afterFirst === 0, `frames ${afterFirst}`);
      check(`${label} tap-to-confirm: second tap plays the card once`, plays.length === 1, `frames ${plays.length}`);
      check(`${label} tap-to-confirm: no error banner`, toasts.length === 0, toasts.join('|'));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.pass);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
