'use strict';

// Layout check: does the game table fit the window without the user zooming
// out? For each viewport x bot count it stages a fresh game with full-looking
// tables and checks, in a real browser:
//   1. the active opponent's panel ([data-table-panel]) does not clip its
//      content (scrollHeight <= clientHeight + 1). The panel itself clips
//      nothing (its children shrink to fit and clip in turn), so the same
//      rule is applied to the active opponent's carousel page, whose
//      overflow-y: hidden is where the set stacks actually get cut off;
//   2. every hand card is fully inside the viewport;
//   3. tapping a hand card opens a dialog/sheet that is fully inside the
//      viewport;
//   4. nothing is cut off or hidden behind a sideways scroll: the scaled
//      table does not overflow its box, our own platter and End Turn are on
//      screen, and (table layout) the opponent's sets and ours fit their
//      boxes' width.
// On windows wide enough for the table layout the same is also checked on a
// late-game table (four complete sets each, a hotel, a hand of 12).
//
// It then checks the other screens at those windows: the lobby fits outright,
// the public list shows its games, the waiting room's Start Game and Add Bot
// buttons are on screen with six players, the end screen shows its result and
// its Rematch / Leave bar, and none of them is wider than the window. The
// MacBook sizes (1440x780, 1512x860, 1280x680, 1728x1000, browser chrome
// already subtracted) are the first four viewports below.
// Prints a pass/fail table and saves one screenshot per case.
//
//   node scripts/e2e/layout-check.cjs
//   node scripts/e2e/layout-check.cjs --viewport 1440x780 --only table
//   node scripts/e2e/layout-check.cjs --no-stack   # reuse :3000 and :5173
//   E2E_OUT_DIR=/some/dir node scripts/e2e/layout-check.cjs
//
// Exits 1 if any case fails.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

const OUT_DIR = process.env.E2E_OUT_DIR || path.join(os.tmpdir(), 'e2e');

// Typical MacBook browser windows, browser chrome already subtracted (CSS px).
// Nobody should have to zoom the browser out at any of them.
const MACBOOK = [
  { width: 1440, height: 780 },
  { width: 1512, height: 860 },
  { width: 1280, height: 680 },
  { width: 1728, height: 1000 },
];
const VIEWPORTS = [
  ...MACBOOK,
  { width: 1280, height: 650 },
  { width: 1440, height: 760 },
  { width: 1512, height: 820 },
  { width: 390, height: 664 },
  { width: 360, height: 640 },
  { width: 412, height: 780 },
];
const BOT_COUNTS = [3, 5];

function parseArgs(argv) {
  const o = { viewports: [], only: null, stack: true };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === '--viewport') {
      const [width, height] = value().split('x').map(Number);
      o.viewports.push({ width, height });
    } else if (flag === '--only') o.only = value(); // table | screens
    else if (flag === '--no-stack') o.stack = false; // reuse a running server and Vite
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  return o;
}

// Same hook the harness waits on: desktop fan children, compact peek cards.
const HAND_CARD_SELECTOR = '[data-fan-hand] > *, [draggable="false"]';

/**
 * Fill the tables so the panels have real content to fit: two complete sets
 * (a 3-card and a 4-card stack) and some money for every bot and for us.
 * Two sets stays under the default three-set win.
 */
async function fillTables(send, getState) {
  // An action card to tap: it opens the play dialog (money would go straight
  // to the bank). A Deal Breaker is valid once opponents have complete sets.
  await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'dealBreaker' } });
  for (const p of getState().players) {
    await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color: 'green', targetPlayerId: p.id } });
    await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color: 'railroad', targetPlayerId: p.id } });
    await send({ type: 'DEV_SET_MONEY', payload: { amount: 12, targetPlayerId: p.id } });
  }
}

/**
 * A late game: four complete sets and a fat bank for every player (the win is
 * moved out of reach), a house and a hotel on our green set, two more
 * single properties of ours, and a hand of 12. The widest and tallest table a
 * real game gets to without ending.
 */
async function fillHeavy(send, getState) {
  const me = () => getState().players.find((p) => p.name === 'Tester');
  for (const p of getState().players) {
    for (const color of ['green', 'railroad', 'lightBlue', 'brown']) {
      await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color, targetPlayerId: p.id } });
    }
    await send({ type: 'DEV_SET_MONEY', payload: { amount: 25, targetPlayerId: p.id } });
  }
  // The tallest stack a rival's table can hold: a complete set under a house and a hotel.
  for (const p of getState().players) {
    if (p.name !== 'Tester') await send({ type: 'DEV_GIVE_BUILDINGS', payload: { color: 'lightBlue', targetPlayerId: p.id } });
  }
  const injected = async (cardType, colors) => {
    await send({ type: 'DEV_INJECT_CARD', payload: { cardType, colors } });
    return me().hand.filter((c) => c.type === cardType && String(c.id).startsWith('dev-card')).pop();
  };
  for (const color of ['pink', 'orange']) {
    const card = await injected('property', [color]);
    await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: card.id, asColor: color } });
  }
  // (Four of the five plays: a house and a hotel are plays too, and the fifth would hand the turn to the bots.)
  const house = await injected('house');
  await send({ type: 'PLAY_ACTION_CARD', payload: { action: 'house', cardId: house.id, setColor: 'green' } });
  const hotel = await injected('hotel');
  await send({ type: 'PLAY_ACTION_CARD', payload: { action: 'hotel', cardId: hotel.id, setColor: 'green' } });
  await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'dealBreaker' } });
  while (me().hand.length < 12) {
    await send({ type: 'DEV_INJECT_CARD', payload: { cardType: me().hand.length % 2 ? 'money' : 'rentWild' } });
  }
}

const HEAVY_SETTINGS = { setsToWin: 5, movesPerTurn: 5, maxHandSize: 999 };

/** Measurements taken inside the page. */
function measure() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const inside = (r) => r.left >= -1 && r.top >= -1 && r.right <= vw + 1 && r.bottom <= vh + 1;
  const box = (r) => `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;

  // The opponent's table is the first [data-table-panel] in either layout
  // (the desktop deck rail is the second).
  const panel = document.querySelector('[data-table-panel]');
  const zoom = document.querySelector('[data-zoom-scale]');
  // The carousel page on screen: the one whose centre is nearest the panel's.
  let page = null;
  if (panel) {
    const pr = panel.getBoundingClientRect();
    const cx = pr.left + pr.width / 2;
    let best = Infinity;
    for (const el of panel.querySelectorAll('[data-opp-page-id]')) {
      const r = el.getBoundingClientRect();
      const d = Math.abs(r.left + r.width / 2 - cx);
      if (d < best) {
        best = d;
        page = el;
      }
    }
  }
  // The table layout (the fan hand is its mark) lays boards out in full; only
  // the phone layout scrolls them sideways by design.
  const tableLayout = !!document.querySelector('[data-fan-hand]');
  const zoomBox = zoom && zoom.parentElement;
  const platter = document.querySelector('[data-platter]');
  const mine = platter && platter.querySelector('.scrollbar-hide');
  const endTurn = [...document.querySelectorAll('button')].find((b) => /end turn/i.test(b.textContent));
  return {
    panel: panel && { scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight },
    page: page && {
      scrollHeight: page.scrollHeight,
      clientHeight: page.clientHeight,
      scrollWidth: page.scrollWidth,
      clientWidth: page.clientWidth,
    },
    // Something laid out past the edge of the scaled table is cut off.
    clipped: !!zoomBox && (zoomBox.scrollWidth > zoomBox.clientWidth + 1 || zoomBox.scrollHeight > zoomBox.clientHeight + 1),
    tableLayout,
    platter: platter ? { inside: inside(platter.getBoundingClientRect()), box: box(platter.getBoundingClientRect()) } : null,
    mine: mine && { scrollWidth: mine.scrollWidth, clientWidth: mine.clientWidth },
    endTurn: endTurn ? { inside: inside(endTurn.getBoundingClientRect()), box: box(endTurn.getBoundingClientRect()) } : null,
    scale: zoom ? Number(zoom.getAttribute('data-zoom-scale')) : null,
    cards: [...document.querySelectorAll('[data-fan-hand] > *, [draggable="false"]')].map((c) => {
      const r = c.getBoundingClientRect();
      return { inside: inside(r), box: box(r) };
    }),
  };
}

function dialogBox() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const dialogs = [...document.querySelectorAll('[role="dialog"]')];
  if (!dialogs.length) return null;
  const r = dialogs[dialogs.length - 1].getBoundingClientRect();
  return {
    inside: r.left >= -1 && r.top >= -1 && r.right <= vw + 1 && r.bottom <= vh + 1,
    box: `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`,
  };
}

async function openCardDialog(page) {
  // Tap the Sly Deal fillTables put in the hand. Depending on settings the
  // first tap may only arm or peek the card, so tap up to three times.
  const card = page.locator(HAND_CARD_SELECTOR).filter({ hasText: /Deal ?Breaker/i }).first();
  for (let attempt = 0; attempt < 3; attempt++) {
    await card.click({ force: true });
    try {
      await page.waitForSelector('[role="dialog"]', { timeout: 1500 });
      // Let the sheet's spring / the modal's fade finish: wait until the
      // box stops moving.
      let last = null;
      for (let i = 0; i < 20; i++) {
        await page.waitForTimeout(150);
        const box = await page.evaluate(dialogBox);
        if (last && box && box.box === last.box) return box;
        last = box;
      }
      return last;
    } catch {
      // Not open yet; tap again.
    }
  }
  return null;
}

async function runCase(browser, viewport, bots, heavy = false) {
  const name = `${viewport.width}x${viewport.height}-${bots}bots${heavy ? '-heavy' : ''}`;
  const staged = await stageGame({
    bots,
    settings: heavy ? HEAVY_SETTINGS : undefined,
    devSetup: heavy ? fillHeavy : fillTables,
  });
  const page = await openGame(browser, staged, viewport);
  try {
    // Let the opponent carousel settle.
    await page.waitForTimeout(800);
    const m = await page.evaluate(measure);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const dialog = await openCardDialog(page);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}-dialog.png`) });

    const fits = (b) => !!b && b.scrollHeight <= b.clientHeight + 1;
    // Nothing of ours is cut off or hidden behind a scroll: the opponent's
    // sets and our own fit their boxes (the phone layout scrolls its boards
    // sideways by design), and the table's own chrome is on screen.
    const wide = !m.tableLayout || (!!m.page && m.page.scrollWidth <= m.page.clientWidth + 1 && (!m.mine || m.mine.scrollWidth <= m.mine.clientWidth + 1));
    const chromeOk = !m.clipped && (!m.platter || m.platter.inside) && (!m.endTurn || m.endTurn.inside);
    const panelOk = fits(m.panel) && fits(m.page) && wide && chromeOk;
    const cardsOut = m.cards.filter((c) => !c.inside);
    const handOk = m.cards.length > 0 && cardsOut.length === 0;
    const dialogOk = !!dialog && dialog.inside;
    return {
      name,
      scale: m.scale,
      panel: m.panel && m.page
        ? `${m.panel.scrollHeight}/${m.panel.clientHeight}, page ${m.page.scrollHeight}/${m.page.clientHeight}` +
          (m.tableLayout
            ? `, wide ${m.page.scrollWidth}/${m.page.clientWidth}${m.mine ? ` mine ${m.mine.scrollWidth}/${m.mine.clientWidth}` : ''}`
            : '') +
          (m.clipped ? ', CLIPPED' : '') +
          (m.platter && !m.platter.inside ? `, platter out ${m.platter.box}` : '') +
          (m.endTurn && !m.endTurn.inside ? `, end turn out ${m.endTurn.box}` : '')
        : 'missing',
      panelOk,
      hand: `${m.cards.length - cardsOut.length}/${m.cards.length} in${cardsOut.length ? ` (out: ${cardsOut[0].box})` : ''}`,
      handOk,
      dialog: dialog ? dialog.box : 'did not open',
      dialogOk,
      pass: panelOk && handOk && dialogOk,
    };
  } finally {
    await page.context().close();
  }
}

// ---------------------------------------------------------------------------
// The other screens: lobby, public games, waiting room, end screen. Checked at
// desktop-class windows only. They are pages that scroll when they are long,
// so what is asserted is what a player must not have to scroll or zoom for:
// the lobby fits outright, the public list shows a few games, the waiting
// room's Start Game and Add Bot buttons are on screen with a full table of six
// (the settings column beside it may run long), and the end screen shows its
// result and its Rematch / Leave bar. None of them is ever wider than the
// window.
// ---------------------------------------------------------------------------

function pageFacts() {
  const se = document.scrollingElement;
  return { vw: innerWidth, vh: innerHeight, scrollH: se.scrollHeight, scrollW: se.scrollWidth };
}

/** `[bottom, top]` of the first button called `name`, or null. */
async function buttonBox(page, name) {
  const b = page.getByRole('button', { name }).first();
  if ((await b.count()) === 0) return null;
  return b.boundingBox();
}

async function plainPage(browser, viewport, route, playerName) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  if (playerName) {
    await context.addInitScript((name) => {
      localStorage.setItem('coopoly-settings', JSON.stringify({ state: { playerName: name }, version: 0 }));
    }, playerName);
  }
  const page = await context.newPage();
  await page.goto(`http://localhost:5173${route}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(1200);
  return page;
}

async function runScreens(browser, viewport) {
  const tag = `${viewport.width}x${viewport.height}`;
  const out = [];
  const record = (screen, problems, detail) =>
    out.push({ name: `${tag} ${screen}`, problems, detail, pass: problems.length === 0 });
  const shot = (page, screen) => page.screenshot({ path: path.join(OUT_DIR, `${tag}-${screen}.png`) });
  const noSideways = (f, problems) => {
    if (f.scrollW > f.vw + 1) problems.push(`page is ${f.scrollW}px wide in a ${f.vw}px window`);
  };

  // Lobby: fits without scrolling.
  {
    const page = await plainPage(browser, viewport, '/');
    const f = await page.evaluate(pageFacts);
    const problems = [];
    noSideways(f, problems);
    if (f.scrollH > f.vh + 1) problems.push(`page is ${f.scrollH}px tall in a ${f.vh}px window`);
    await shot(page, 'lobby');
    record('lobby', problems, `${f.scrollW}x${f.scrollH}`);
    await page.context().close();
  }

  // Public games: three open games listed, no scrolling for them.
  {
    const hosts = [];
    for (const [bots, start] of [[2, false], [3, false], [1, true]]) {
      hosts.push(await stageGame({ bots, start, isPublic: true, keepOpen: true }));
    }
    const page = await plainPage(browser, viewport, '/games', 'Tester');
    const f = await page.evaluate(pageFacts);
    const problems = [];
    noSideways(f, problems);
    if (f.scrollH > f.vh + 1) problems.push(`page is ${f.scrollH}px tall in a ${f.vh}px window`);
    const listed = await page.getByRole('button', { name: /join|watch|spectate/i }).count();
    if (listed < 3) problems.push(`only ${listed} join/watch buttons for 3 open games`);
    await shot(page, 'games');
    record('public games', problems, `${f.scrollW}x${f.scrollH}, ${listed} buttons`);
    await page.context().close();
    hosts.forEach((h) => h.close());
  }

  // Waiting room, host, full table of six.
  {
    const staged = await stageGame({ bots: 5, start: false });
    const page = await openGame(browser, staged, viewport, { route: 'room' });
    const f = await page.evaluate(pageFacts);
    const problems = [];
    noSideways(f, problems);
    for (const [label, name] of [['Start Game', /start game/i], ['Add Bot', /add bot/i]]) {
      const box = await buttonBox(page, name);
      if (!box) problems.push(`no ${label} button`);
      else if (box.y < 0 || box.y + box.height > f.vh) {
        problems.push(`${label} is off screen (${Math.round(box.y)}..${Math.round(box.y + box.height)} of ${f.vh})`);
      }
    }
    await shot(page, 'waiting');
    record('waiting room (6 players)', problems, `${f.scrollW}x${f.scrollH}`);
    await page.context().close();
  }

  // End screen: a win for us in a six-player game.
  {
    const staged = await stageGame({
      bots: 5,
      settings: { setsToWin: 1 },
      devSetup: async (send, getState) => {
        for (const p of getState().players) {
          await send({ type: 'DEV_SET_MONEY', payload: { amount: 12, targetPlayerId: p.id } });
        }
        await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color: 'green' } });
      },
    });
    const page = await openGame(browser, staged, viewport, { route: `/game/${staged.roomCode}` });
    await page.waitForTimeout(1500);
    const f = await page.evaluate(pageFacts);
    const problems = [];
    noSideways(f, problems);
    for (const [label, name] of [['Rematch', /rematch/i], ['Leave', /^leave$/i]]) {
      const box = await buttonBox(page, name);
      if (!box) problems.push(`no ${label} button`);
      else if (box.y < 0 || box.y + box.height > f.vh) problems.push(`${label} is off screen`);
    }
    const heading = page.getByText(/wins/i).first();
    const hb = (await heading.count()) ? await heading.boundingBox() : null;
    if (!hb) problems.push('no winner heading');
    else if (hb.y < 0 || hb.y + hb.height > f.vh) problems.push('the winner heading is off screen');
    await shot(page, 'end');
    record('end screen (6 players)', problems, `${f.scrollW}x${f.scrollH}`);
    await page.context().close();
  }
  return out;
}

function printScreens(rows) {
  for (const r of rows) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  (${r.detail})`);
    for (const p of r.problems) console.log(`      - ${p}`);
  }
  console.log(`\n${rows.filter((r) => r.pass).length}/${rows.length} screen cases pass.`);
}

function printTable(rows) {
  const cols = [
    ['case', (r) => r.name],
    ['scale', (r) => (r.scale == null ? '-' : r.scale.toFixed(3))],
    ['panel, page scroll/client', (r) => `${r.panelOk ? 'ok' : 'FAIL'} ${r.panel}`],
    ['hand cards', (r) => `${r.handOk ? 'ok' : 'FAIL'} ${r.hand}`],
    ['dialog box', (r) => `${r.dialogOk ? 'ok' : 'FAIL'} ${r.dialog}`],
    ['result', (r) => (r.pass ? 'PASS' : 'FAIL')],
  ];
  const cells = rows.map((r) => cols.map(([, f]) => String(f(r))));
  const widths = cols.map(([h], i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (vals) => vals.map((v, i) => v.padEnd(widths[i])).join(' | ');
  console.log(line(cols.map(([h]) => h)));
  console.log(widths.map((w) => '-'.repeat(w)).join('-|-'));
  for (const c of cells) console.log(line(c));
  const passed = rows.filter((r) => r.pass).length;
  console.log(`\n${passed}/${rows.length} cases pass. Screenshots in ${OUT_DIR}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const inStack = opts.stack ? withStack : (fn) => fn();
  const viewports = opts.viewports.length ? opts.viewports : VIEWPORTS;
  const { tables, screens } = await inStack(async () => {
    const browser = await chromium.launch();
    const tables = [];
    const screens = [];
    try {
      for (const viewport of viewports) {
        if (opts.only !== 'screens') {
          // The late-game table too, wherever there is room for the table layout.
          const variants = BOT_COUNTS.map((bots) => [bots, false]);
          if (viewport.width >= 1024) variants.push([5, true]);
          for (const [bots, heavy] of variants) {
            try {
              tables.push(await runCase(browser, viewport, bots, heavy));
            } catch (err) {
              const name = `${viewport.width}x${viewport.height}-${bots}bots${heavy ? '-heavy' : ''}`;
              console.error(`[layout-check] ${name}: ${err.message}`);
              tables.push({
                name, scale: null, panel: 'error', panelOk: false,
                hand: 'error', handOk: false, dialog: 'error', dialogOk: false, pass: false,
              });
            }
          }
        }
        if (opts.only !== 'table' && viewport.width >= 1024) {
          try {
            screens.push(...(await runScreens(browser, viewport)));
          } catch (err) {
            console.error(`[layout-check] screens ${viewport.width}x${viewport.height}: ${err.message}`);
            screens.push({
              name: `${viewport.width}x${viewport.height} screens`, problems: [err.message], detail: 'error', pass: false,
            });
          }
        }
      }
    } finally {
      await browser.close();
    }
    return { tables, screens };
  });
  if (tables.length) printTable(tables);
  if (screens.length) {
    if (tables.length) console.log('');
    printScreens(screens);
  }
  if ([...tables, ...screens].some((r) => !r.pass)) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
