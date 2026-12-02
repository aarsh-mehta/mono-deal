'use strict';

// Peek detail check (desktop): hand cards in the fan stay plain (no tiny rent
// numbers), and the card under the cursor opens up to its full face, with the
// rent table, so a card can be read before it is played. (Its size is judged by
// eye in a screenshot: on-screen widths vary with each card's tilt.)
//
//   node scripts/e2e/peek-detail-check.cjs
//
// Exits 1 if any check fails.

const { chromium } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

let failures = 0;
function check(ok, name, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** For each property card in the fan: is its rent table showing, and how wide is the card? */
const readFan = (page) =>
  page.evaluate(() => {
    const rail = document.querySelector('[data-fan-hand]');
    if (!rail) return [];
    return [...rail.querySelectorAll('.mdc.prop')].map((face) => {
      const box = face.querySelector('.rentbox');
      const rect = face.getBoundingClientRect();
      const shown = !!box && getComputedStyle(box).display !== 'none' && box.getBoundingClientRect().width > 0;
      return { name: (face.querySelector('.banner')?.textContent || '').trim(), shown, width: Math.round(rect.width), x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    });
  });

async function main() {
  await withStack(async () => {
    const browser = await chromium.launch();
    try {
      const staged = await stageGame({
        bots: 1,
        settings: { turnTimer: 0 },
        devSetup: async (send) => {
          for (const colors of [['pink'], ['green'], ['red']]) {
            await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'property', colors } });
          }
        },
      });
      const page = await openGame(browser, staged, { width: 1440, height: 780 });
      await sleep(1500);

      // Park the mouse far from the hand so nothing is peeked.
      await page.mouse.move(700, 80);
      await sleep(400);
      const rest = await readFan(page);
      check(rest.length >= 3, 'the fan shows the injected property cards', `${rest.length} found`);
      check(rest.every((c) => !c.shown), 'at rest, no card in the fan shows rent numbers', rest.filter((c) => c.shown).map((c) => c.name).join(', '));

      // Hover each property card in turn: that one shows its rent table, the others do not.
      const targets = rest.slice(0, 3);
      for (const t of targets) {
        await page.mouse.move(t.x, t.y + 40, { steps: 6 });
        await sleep(500);
        const now = await readFan(page);
        const peeked = now.filter((c) => c.shown);
        check(peeked.length === 1 && peeked[0].name === t.name, `hovering ${t.name} opens its rent table`, peeked.map((c) => c.name).join(', ') || 'none showing');
      }
    } finally {
      await browser.close();
    }
  });
  if (failures) {
    console.log(`\npeek-detail-check: ${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\npeek-detail-check passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
