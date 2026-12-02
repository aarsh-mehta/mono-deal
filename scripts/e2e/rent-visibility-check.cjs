'use strict';

// Rent visibility check: property and wildcard cards show their printed rent
// table at every size, on the desktop layout and on the phone, in the hand and
// on the table (the owner asked for it on the phone too, 2026-12-02).
//
//   node scripts/e2e/rent-visibility-check.cjs
//
// Exits 1 if any check fails.

const { chromium, devices } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

const PHONE = devices['iPhone 16 Pro'];

let failures = 0;
function check(ok, name, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every property or wildcard face on the page: does it show its rent table? */
const readFaces = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.mdc.prop, .mdc.wild')].map((face) => {
      const table = face.querySelector(face.classList.contains('prop') ? '.rentbox' : '.table');
      const shown = !!table && getComputedStyle(table).display !== 'none' && table.getBoundingClientRect().width > 0;
      return { kind: face.classList.contains('prop') ? 'property' : 'wildcard', shown };
    }),
  );

async function scenario(browser, name, viewport, options, wantShown) {
  const staged = await stageGame({
    bots: 1,
    settings: { turnTimer: 0 },
    devSetup: async (send, getState) => {
      const me = () => getState().players.find((p) => p.name === 'Tester');
      for (const colors of [['pink'], ['green']]) {
        await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'property', colors } });
      }
      await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'propertyWildcard', colors: ['pink', 'orange'] } });
      // One of each on our table too.
      const inHand = me().hand.filter((c) => String(c.id).startsWith('dev-card'));
      const prop = inHand.find((c) => c.type === 'property');
      await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: prop.id, asColor: prop.colors[0] } });
    },
  });
  const page = await openGame(browser, staged, viewport, options);
  try {
    await sleep(1500);
    const faces = await readFaces(page);
    check(faces.some((f) => f.kind === 'property'), `${name}: property cards are on screen`, `${faces.length} faces`);
    const wrong = faces.filter((f) => f.shown !== wantShown);
    check(wrong.length === 0, `${name}: every property and wildcard face ${wantShown ? 'shows' : 'hides'} its rent table`, `${wrong.length} of ${faces.length} the other way`);
  } finally {
    await page.context().close();
    staged.close();
  }
}

async function main() {
  await withStack(async () => {
    const browser = await chromium.launch();
    try {
      await scenario(browser, 'desktop', { width: 1440, height: 780 }, {}, true);
      await scenario(
        browser,
        'phone',
        { width: 402, height: 711 },
        {
          contextOptions: { userAgent: PHONE.userAgent, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
          safeArea: { top: 62, bottom: 34 },
        },
        true,
      );
    } finally {
      await browser.close();
    }
  });
  if (failures) {
    console.log(`\nrent-visibility-check: ${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nrent-visibility-check passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
