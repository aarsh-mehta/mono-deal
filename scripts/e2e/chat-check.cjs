'use strict';

// Chat check: two humans in one room talk through the Chat button and panel.
//
//   1. waiting room, desktop: a message from a second human shows an unread
//      dot, opening clears it, the message reads as typed (markup stays text),
//      my own message reaches them, the input stops at 200 characters, a sixth
//      message inside 10 s is held back with a notice, and a reload brings the
//      history back
//   2. the table, desktop and phone: opening and closing never covers another
//      control, the turn badge or the hand; messages arriving while the panel
//      is closed cause no extra change inside the table
//   3. the end screen and the phone waiting room: the button covers nothing
//   4. a spectator sees no chat button
//
// The second human is a raw WebSocket, so only one browser seat is needed.
//
//   node scripts/e2e/chat-check.cjs [--only 1|2|3|4]
//
// Exits 1 if any check fails.

const { chromium, devices } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT || 5173);
const WS_URL = `ws://localhost:${CLIENT_PORT}/ws`;
const PHONE = devices['iPhone 16 Pro'];
const PHONE_VIEWPORT = { width: 402, height: 711 };
const PHONE_OPTIONS = {
  contextOptions: {
    userAgent: PHONE.userAgent,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  safeArea: { top: 62, bottom: 34 },
};
const DESKTOP = { width: 1280, height: 800 };
const onlyArg = process.argv.indexOf('--only');
const ONLY = onlyArg >= 0 ? Number(process.argv[onlyArg + 1]) : 0;

let failures = 0;
function check(ok, name, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await test();
    if (value) return value;
    await sleep(100);
  }
  return false;
}

/** A second human, played by a raw socket. */
function joinAs(roomCode, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const inbox = [];
    let id = null;
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      inbox.push(msg);
      if (msg.type === 'ROOM_JOINED') id = msg.payload.playerId;
    };
    ws.onerror = () => reject(new Error('second human could not connect'));
    ws.onopen = () => ws.send(JSON.stringify({ type: 'JOIN_ROOM', payload: { roomCode, playerName: name } }));
    const human = {
      inbox,
      get id() {
        return id;
      },
      send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
      chats: () => inbox.filter((m) => m.type === 'CHAT_MESSAGE').map((m) => m.payload.message),
      errors: () => inbox.filter((m) => m.type === 'ERROR').map((m) => m.payload.message),
      close: () => ws.close(),
    };
    until(() => id).then((ok) => (ok ? resolve(human) : reject(new Error('second human never joined'))));
  });
}

const button = (page) => page.locator('[data-testid="chat-button"]');
const openPanel = async (page) => {
  await button(page).click();
  await page.locator('[data-testid="chat-panel"]').waitFor({ timeout: 5000 });
};
const shows = (page, text) =>
  until(() => page.locator('[data-testid="chat-message"]', { hasText: text }).count().then((n) => n > 0), 5000);

/** What the chat button covers or sticks out of, by name; empty when nothing. */
const offenders = (page) =>
  page.evaluate(() => {
    const btn = document.querySelector('[data-testid="chat-button"]');
    if (!btn) return ['no chat button'];
    const b = btn.getBoundingClientRect();
    const hit = (r) => r.right - r.left > 0 && r.bottom - r.top > 0 && r.left < b.right - 2 && r.right > b.left + 2 && r.top < b.bottom - 2 && r.bottom > b.top + 2;
    const visible = (el) => {
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
    };
    const out = [];
    for (const el of document.querySelectorAll('button, a[href], input, textarea, select, [role="button"], [data-fan-hand], [data-fan-hand] > *')) {
      if (el === btn || btn.contains(el) || !visible(el)) continue;
      if (hit(el.getBoundingClientRect())) out.push((el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 30) || el.tagName);
    }
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length === 0 && /cards played/i.test(el.textContent || '')) {
        const r = el.getBoundingClientRect();
        if (hit({ left: r.left - 12, right: r.right + 12, top: r.top - 12, bottom: r.bottom + 12 })) out.push('turn badge');
      }
    }
    if (b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight) out.push('outside the viewport');
    return out;
  });

/** On the table the button sits in the top bar, so it never lies over the board, bank or hand however full they get. */
async function checkInTopBar(page, label) {
  const result = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="chat-button"]');
    const bar = document.querySelector('[data-testid="top-bar"]');
    if (!btn || !bar) return { ok: false, why: btn ? 'no top bar' : 'no button' };
    const b = btn.getBoundingClientRect();
    const r = bar.getBoundingClientRect();
    const ok = b.left >= r.left - 1 && b.right <= r.right + 1 && b.top >= r.top - 1 && b.bottom <= r.bottom + 1;
    return { ok, why: ok ? '' : `button ${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}x${Math.round(b.height)} vs bar ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` };
  });
  check(result.ok, `${label}: the chat button sits in the top bar`, result.why);
}

/** In the waiting room the button sits in the top row on the same line as the Rules button, so it never covers the form. */
async function checkInTopRow(page, label) {
  const box = await button(page).boundingBox();
  const rules = await page.getByRole('button', { name: /rules/i }).first().boundingBox();
  const ok = !!box && !!rules && Math.abs(box.y + box.height / 2 - (rules.y + rules.height / 2)) <= 6;
  check(ok, `${label}: the chat button sits in the top row beside Rules`, box && rules ? `chat y ${Math.round(box.y)}, rules y ${Math.round(rules.y)}` : 'no box');
}

async function startFromWaitingRoom(page) {
  await page.getByRole('button', { name: /start game/i }).click();
  await page.waitForFunction(() => document.querySelector('[data-fan-hand]'), null, { timeout: 20000 });
  await page.waitForTimeout(1200);
}

// --------------------------------------------------------------------------

async function scenarioWaitingRoom(browser) {
  const staged = await stageGame({ bots: 1, start: false, settings: { turnTimer: 0 } });
  const page = await openGame(browser, staged, DESKTOP, { route: 'room' });
  const bea = await joinAs(staged.roomCode, 'Bea');
  await button(page).waitFor({ timeout: 10000 });

  bea.send('CHAT_SEND', { text: 'hello Tester' });
  const dot = await until(() => page.locator('[data-testid="chat-unread"]').count().then((n) => n > 0), 5000);
  check(!!dot, 'unread dot appears for a message while the panel is closed');
  await openPanel(page);
  check(await shows(page, 'hello Tester'), "the other player's message is shown");
  check((await page.locator('[data-testid="chat-unread"]').count()) === 0, 'opening clears the unread dot');

  bea.send('CHAT_SEND', { text: '<img src=x onerror="window.__xss=1">' });
  check(await shows(page, '<img src=x onerror="window.__xss=1">'), 'markup is shown as typed');
  check((await page.evaluate(() => window.__xss)) === undefined, 'markup is never interpreted');

  const input = page.locator('[data-testid="chat-input"]');
  await input.fill('x'.repeat(250));
  check((await input.inputValue()).length === 200, 'the input stops at 200 characters');
  await input.fill('');

  await input.fill('hello Bea');
  await input.press('Enter');
  check(!!(await until(() => bea.chats().some((m) => m.text === 'hello Bea'))), 'my message reaches the other player');
  check(!!(await until(() => page.locator('[data-testid="chat-message"]', { hasText: 'hello Bea' }).count().then((n) => n > 0))), 'my own message shows in my panel');

  for (let i = 1; i < 5; i++) {
    await input.fill(`more ${i}`);
    await input.press('Enter');
  }
  await input.fill('one too many');
  await input.press('Enter');
  const slow = await until(() => page.locator('[data-testid="chat-slow"]').count().then((n) => n > 0), 3000);
  await sleep(500);
  const mine = bea.chats().filter((m) => m.playerId !== bea.id);
  check(!!slow && mine.length === 5, 'a sixth message inside 10 s is held back with a notice', `sent ${mine.length}`);

  await page.reload();
  await button(page).waitFor({ timeout: 15000 });
  await overlapAndPanel(page, 'waiting room (desktop)', DESKTOP);
  await checkInTopRow(page, 'waiting room (desktop)');
  await openPanel(page);
  check(await shows(page, 'hello Tester'), 'a reload brings the history back');

  await page.context().close();
  bea.close();
  return staged;
}

async function overlapAndPanel(page, label, viewport) {
  const found = await offenders(page);
  check(found.length === 0, `${label}: the button covers nothing`, found.join(', '));
  await openPanel(page);
  const box = await page.locator('[data-testid="chat-panel"]').boundingBox();
  const fits = box && box.x >= -1 && box.y >= -1 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1;
  const inputBox = await page.locator('[data-testid="chat-input"]').boundingBox();
  check(!!fits && !!inputBox, `${label}: the open panel and its input are on screen`);
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="chat-panel"]').waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
  check((await page.locator('[data-testid="chat-panel"]').count()) === 0, `${label}: Escape closes the panel`);
}

async function scenarioTable(browser) {
  const staged = await stageGame({ bots: 1, start: false, isPublic: true, keepOpen: true, settings: { turnTimer: 0 } });
  const bea = await joinAs(staged.roomCode, 'Bea');
  const desktop = await openGame(browser, staged, DESKTOP, { route: 'room' });
  await button(desktop).waitFor({ timeout: 10000 });
  await startFromWaitingRoom(desktop);
  await overlapAndPanel(desktop, 'table (desktop)', DESKTOP);
  await checkInTopBar(desktop, 'table (desktop)');

  // Messages arriving while the panel is closed leave the table alone.
  await desktop.evaluate(() => {
    window.__mut = 0;
    const root = document.querySelector('[data-zoom-scale]');
    // The chat button lives in the top bar now, so its own unread dot is not a table change.
    const own = (node) => (node.nodeType === 1 ? node : node.parentElement)?.closest('[data-testid="chat-button"]');
    new MutationObserver((records) => (window.__mut += records.filter((r) => !own(r.target)).length)).observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  await sleep(3000);
  const control = await desktop.evaluate(() => window.__mut);
  await desktop.evaluate(() => (window.__mut = 0));
  for (let i = 0; i < 5; i++) {
    bea.send('CHAT_SEND', { text: `table talk ${i}` });
    await sleep(250);
  }
  await sleep(3000 - 1250 > 0 ? 1750 : 0);
  const withChat = await desktop.evaluate(() => window.__mut);
  check(withChat <= control, 'messages while the panel is closed change nothing inside the table', `${withChat} with chat, ${control} without`);
  await desktop.context().close();

  const phone = await openGame(browser, staged, PHONE_VIEWPORT, { ...PHONE_OPTIONS, route: 'game' });
  await button(phone).waitFor({ timeout: 10000 });
  await overlapAndPanel(phone, 'table (phone)', PHONE_VIEWPORT);
  await checkInTopBar(phone, 'table (phone)');
  await phone.context().close();

  // A spectator of the public room gets no chat.
  const spectatorContext = await browser.newContext({ viewport: DESKTOP });
  const spectator = await spectatorContext.newPage();
  await spectator.goto(`http://localhost:${CLIENT_PORT}/spectate/${staged.roomCode}`);
  await spectator.waitForLoadState('networkidle').catch(() => {});
  await sleep(1500);
  check((await spectator.locator('[data-testid="chat-button"]').count()) === 0, 'a spectator has no chat button');
  await spectatorContext.close();
  return { staged, bea };
}

async function scenarioEndScreen(browser, staged, bea) {
  for (const color of ['brown', 'lightBlue', 'pink']) {
    bea.send('DEV_GIVE_COMPLETE_SET', { color, targetPlayerId: bea.id });
    await sleep(200);
  }
  const desktop = await openGame(browser, staged, DESKTOP, { route: '/game/' + staged.roomCode });
  await button(desktop).waitFor({ timeout: 10000 });
  await overlapAndPanel(desktop, 'end screen (desktop)', DESKTOP);
  await desktop.context().close();
  const phone = await openGame(browser, staged, PHONE_VIEWPORT, { ...PHONE_OPTIONS, route: '/game/' + staged.roomCode });
  await button(phone).waitFor({ timeout: 10000 });
  await overlapAndPanel(phone, 'end screen (phone)', PHONE_VIEWPORT);
  await phone.context().close();
  bea.close();
  staged.close();
}

async function scenarioPhoneWaitingRoom(browser) {
  const staged = await stageGame({ bots: 3, start: false, settings: { turnTimer: 0 } });
  const page = await openGame(browser, staged, PHONE_VIEWPORT, { ...PHONE_OPTIONS, route: 'room' });
  await button(page).waitFor({ timeout: 10000 });
  await overlapAndPanel(page, 'waiting room (phone)', PHONE_VIEWPORT);
  await checkInTopRow(page, 'waiting room (phone)');
  await page.context().close();
}

async function main() {
  await withStack(async () => {
    const browser = await chromium.launch();
    try {
      if (!ONLY || ONLY === 1) await scenarioWaitingRoom(browser);
      if (!ONLY || ONLY === 3) await scenarioPhoneWaitingRoom(browser);
      if (!ONLY || ONLY === 2 || ONLY === 4) {
        const { staged, bea } = await scenarioTable(browser);
        if (!ONLY || ONLY === 4) await scenarioEndScreen(browser, staged, bea);
        else {
          bea.close();
          staged.close();
        }
      }
    } finally {
      await browser.close();
    }
  });
  console.log(failures === 0 ? '\nchat-check passed' : `\nchat-check: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
