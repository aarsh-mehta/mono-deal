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
//      viewport.
// Prints a pass/fail table and saves one screenshot per case.
//
//   node scripts/e2e/layout-check.cjs
//   E2E_OUT_DIR=/some/dir node scripts/e2e/layout-check.cjs
//
// Exits 1 if any case fails.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

const OUT_DIR = process.env.E2E_OUT_DIR || path.join(os.tmpdir(), 'e2e');

const VIEWPORTS = [
  { width: 1280, height: 650 },
  { width: 1440, height: 760 },
  { width: 1512, height: 820 },
  { width: 390, height: 664 },
  { width: 360, height: 640 },
  { width: 412, height: 780 },
];
const BOT_COUNTS = [3, 5];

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
  return {
    panel: panel && { scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight },
    page: page && { scrollHeight: page.scrollHeight, clientHeight: page.clientHeight },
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

async function runCase(browser, viewport, bots) {
  const name = `${viewport.width}x${viewport.height}-${bots}bots`;
  const staged = await stageGame({ bots, devSetup: fillTables });
  const page = await openGame(browser, staged, viewport);
  try {
    // Let the opponent carousel settle.
    await page.waitForTimeout(800);
    const m = await page.evaluate(measure);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const dialog = await openCardDialog(page);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}-dialog.png`) });

    const fits = (b) => !!b && b.scrollHeight <= b.clientHeight + 1;
    const panelOk = fits(m.panel) && fits(m.page);
    const cardsOut = m.cards.filter((c) => !c.inside);
    const handOk = m.cards.length > 0 && cardsOut.length === 0;
    const dialogOk = !!dialog && dialog.inside;
    return {
      name,
      scale: m.scale,
      panel: m.panel && m.page
        ? `${m.panel.scrollHeight}/${m.panel.clientHeight}, page ${m.page.scrollHeight}/${m.page.clientHeight}`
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
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const rows = await withStack(async () => {
    const browser = await chromium.launch();
    const results = [];
    try {
      for (const viewport of VIEWPORTS) {
        for (const bots of BOT_COUNTS) {
          try {
            results.push(await runCase(browser, viewport, bots));
          } catch (err) {
            const name = `${viewport.width}x${viewport.height}-${bots}bots`;
            console.error(`[layout-check] ${name}: ${err.message}`);
            results.push({
              name, scale: null, panel: 'error', panelOk: false,
              hand: 'error', handOk: false, dialog: 'error', dialogOk: false, pass: false,
            });
          }
        }
      }
    } finally {
      await browser.close();
    }
    return results;
  });
  printTable(rows);
  if (rows.some((r) => !r.pass)) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
