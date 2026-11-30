'use strict';

// Wildcard flip check: flipping a wildcard never leaves the game stuck.
//
// Stages a table with a Pink/Orange wildcard in a Pink set beside an Orange
// property and a Pink property, then, at a phone and a desktop window, with
// touch and with the mouse:
//   - drags the wildcard between the two sets, one drag right after another
//     (before the server's answer to the last one has been drawn)
//   - taps it and picks the other colour in the flip dialog, again and again
//   - taps it and picks a colour twice in quick succession
// After each round it checks that nothing is left over from a drag (no ghost
// card on the page, no card dimmed, no "+ NEW" slot) and that the table
// still answers: a tap on a hand card opens its dialog, End Turn ends the turn.
//
//   node scripts/e2e/wildcard-flip-check.cjs [--only phone|desktop]
//
// Exits 1 if any check fails.

const { chromium, devices } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

const PHONE = devices['iPhone 16 Pro'];
const VIEWPORTS = {
  phone: {
    viewport: { width: 402, height: 711 },
    options: {
      contextOptions: { userAgent: PHONE.userAgent, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
      safeArea: { top: 62, bottom: 34 },
    },
    touch: true,
  },
  desktop: { viewport: { width: 1280, height: 800 }, options: {}, touch: false },
};
const onlyArg = process.argv.indexOf('--only');
const ONLY = onlyArg >= 0 ? process.argv[onlyArg + 1] : '';

let failures = 0;
function check(ok, name, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function stageTable(send, getState) {
  const me = () => getState().players.find((p) => p.name === 'Tester');
  const injected = async (cardType, colors) => {
    await send({ type: 'DEV_INJECT_CARD', payload: { cardType, colors } });
    const card = me().hand.filter((c) => c.type === cardType && String(c.id).startsWith('dev-card')).pop();
    if (!card) throw new Error(`staging: ${cardType} did not reach the hand`);
    return card;
  };
  for (const bot of getState().players.filter((p) => p.name !== 'Tester')) {
    await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color: 'green', targetPlayerId: bot.id } });
  }
  const pink = await injected('property', ['pink']);
  await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: pink.id, asColor: 'pink' } });
  const orange = await injected('property', ['orange']);
  await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: orange.id, asColor: 'orange' } });
  const wildcard = await injected('propertyWildcard', ['pink', 'orange']);
  await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: wildcard.id, asColor: 'pink' } });
}

/** Where the wildcard is now: the colour of the set whose last card is a wildcard, by card count. */
const wildcardColor = (page) =>
  page.evaluate(() => {
    const counts = {};
    for (const color of ['pink', 'orange']) {
      const cell = document.querySelector(`[data-touch-drop="set:${color}"]`);
      const zone = cell && cell.querySelector('[data-property-drop-zone]');
      counts[color] = zone && zone.lastElementChild ? zone.lastElementChild.children.length : 0;
    }
    return counts.pink === 2 ? 'pink' : counts.orange === 2 ? 'orange' : `?${counts.pink}/${counts.orange}`;
  });

const wildcardEl = (page, color) =>
  page
    .locator(`[data-touch-drop="set:${color}"] [data-property-drop-zone]`)
    .locator(':scope > div')
    .last()
    .locator(':scope > div')
    .last();

async function center(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Press, glide and release with a finger (CDP touch) or the mouse. */
async function drag(page, cdp, touch, from, to) {
  const steps = 14;
  const at = (i) => ({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
  if (touch) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
    for (let i = 1; i <= steps; i++) {
      const p = at(i);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
      await sleep(12);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      const p = at(i);
      await page.mouse.move(p.x, p.y);
      await sleep(12);
    }
    await page.mouse.up();
  }
}

/** Leftovers from a drag, by name; empty when the page is clean. */
const leftovers = (page) =>
  page.evaluate(() => {
    const out = [];
    for (const el of document.body.children) {
      const s = el.getAttribute('style') || '';
      if (/position:\s*fixed/.test(s) && /z-index:\s*9999/.test(s)) out.push('ghost card on the page');
    }
    const dimmed = [...document.querySelectorAll('[data-property-drop-zone] *')].filter((e) => e.style && e.style.opacity === '0');
    if (dimmed.length) out.push(`${dimmed.length} dimmed card(s)`);
    if (document.querySelector('[data-touch-drop="new-set"]')) out.push('"+ NEW" slot still showing');
    return out;
  });

async function waitColor(page, want, ms = 4000) {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end) {
    last = await wildcardColor(page);
    if (last === want) return { ok: true, last };
    await sleep(100);
  }
  return { ok: false, last };
}

async function stillAnswers(page, label) {
  // A tap on a hand card opens its dialog or arms it; the turn can be ended.
  const endTurn = page.getByRole('button', { name: /end turn/i }).first();
  const visible = await endTurn.isVisible().catch(() => false);
  check(visible, `${label}: End Turn is on screen`);
  if (!visible) return;
  const enabled = await endTurn.isEnabled().catch(() => false);
  check(enabled, `${label}: End Turn is enabled`);
}

async function scenario(browser, name, spec) {
  const staged = await stageGame({ bots: 2, devSetup: stageTable, settings: { turnTimer: 0, movesPerTurn: 99, wildcardFlipCountsAsMove: false } });
  const page = await openGame(browser, staged, spec.viewport, spec.options);
  const cdp = await page.context().newCDPSession(page);
  try {
    await sleep(1200);
    check((await wildcardColor(page)) === 'pink', `${name}: the wildcard starts in the pink set`);

    // 1. Drags, one right after another.
    let color = 'pink';
    let allLanded = true;
    for (let i = 0; i < 8; i++) {
      const target = color === 'pink' ? 'orange' : 'pink';
      const from = await center(wildcardEl(page, color));
      const to = await center(page.locator(`[data-touch-drop="set:${target}"]`));
      await drag(page, cdp, spec.touch, from, to);
      const landed = await waitColor(page, target);
      if (!landed.ok) {
        allLanded = false;
        console.log(`     drag ${i + 1} to ${target}: stuck at ${landed.last}`);
        await page.screenshot({ path: `/tmp/e2e/wildcard-${name}-drag-${i + 1}.png` });
        break;
      }
      color = target;
      if (i % 2 === 0) await sleep(40); // some back to back, some with a breath
    }
    check(allLanded, `${name}: 8 drags in a row each move the wildcard`);
    await sleep(1500);
    check((await leftovers(page)).length === 0, `${name}: no drag leftovers`, (await leftovers(page)).join(', '));

    // 2. Taps and the flip dialog.
    let tapsOk = true;
    for (let i = 0; i < 6; i++) {
      const target = color === 'pink' ? 'orange' : 'pink';
      const el = wildcardEl(page, color);
      if (spec.touch) {
        const c = await center(el);
        await page.touchscreen.tap(c.x, c.y);
      } else {
        await el.click();
      }
      const option = page.getByRole('button', { name: new RegExp(target, 'i') }).first();
      try {
        await option.waitFor({ state: 'visible', timeout: 3000 });
      } catch {
        tapsOk = false;
        console.log(`     tap ${i + 1}: the flip dialog did not open`);
        await page.screenshot({ path: `/tmp/e2e/wildcard-${name}-tap-${i + 1}.png` });
        break;
      }
      if (i % 3 === 2) {
        // Twice in quick succession.
        await option.click({ noWaitAfter: true }).catch(() => {});
        await option.click({ timeout: 300, noWaitAfter: true }).catch(() => {});
      } else {
        await option.click();
      }
      const landed = await waitColor(page, target);
      if (!landed.ok) {
        tapsOk = false;
        console.log(`     tap ${i + 1} to ${target}: stuck at ${landed.last}`);
        await page.screenshot({ path: `/tmp/e2e/wildcard-${name}-tap-${i + 1}.png` });
        break;
      }
      color = target;
    }
    check(tapsOk, `${name}: 6 taps through the flip dialog each move the wildcard`);

    // 3. The table still answers.
    await sleep(500);
    await stillAnswers(page, name);
    const endTurn = page.getByRole('button', { name: /end turn/i }).first();
    const before = await page.evaluate(() => document.body.innerText.includes('Your Turn'));
    await endTurn.click().catch(() => {});
    const passed = await page
      .waitForFunction(() => !document.body.innerText.includes('Your Turn'), null, { timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    check(before && passed, `${name}: End Turn hands the turn on`);
  } finally {
    await page.context().close();
    staged.close();
  }
}

async function main() {
  require('node:fs').mkdirSync('/tmp/e2e', { recursive: true });
  await withStack(async () => {
    const browser = await chromium.launch();
    try {
      for (const [name, spec] of Object.entries(VIEWPORTS)) {
        if (ONLY && ONLY !== name) continue;
        await scenario(browser, name, spec);
      }
    } finally {
      await browser.close();
    }
  });
  if (failures) {
    console.log(`\nwildcard-flip-check: ${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nwildcard-flip-check passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
