'use strict';

// Interaction check: on a phone, a card in the hand still plays the two ways
// players use. Stages a table with two money cards in the host's hand, opens
// it as an iPhone with touch, and checks that
//   - with "tap to confirm" on, the first tap only picks a card out and the
//     second tap plays it (the hand shrinks by one, once)
//   - a touch drag from the hand onto the bank plays a card
// Run it after changing how the table renders; the table's boards are memoised
// and a handler that stopped reaching them would show up here.
//
//   node scripts/e2e/interaction-check.cjs
//
// Exits 1 if either interaction fails.

const assert = require('node:assert');
const { chromium, devices } = require('playwright');
const { withStack, stageGame } = require('./harness.cjs');

const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT || 5173);
const BASE = `http://localhost:${CLIENT_PORT}`;
const PHONE = devices['iPhone 16 Pro'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HAND = '[draggable="false"]';

async function main() {
  const staged = await stageGame({
    bots: 1,
    devSetup: async (send) => {
      await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'money' } });
      await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'money' } });
    },
  });

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      userAgent: PHONE.userAgent,
      viewport: { width: 402, height: 874 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      serviceWorkers: 'block',
    });
    await context.addInitScript(
      ({ key, persisted }) => {
        try {
          if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(persisted));
        } catch {
          // Storage unavailable; the wait below fails.
        }
      },
      {
        key: 'coopoly-settings',
        persisted: {
          state: {
            playerId: staged.playerId,
            playerName: staged.playerName,
            roomCode: staged.roomCode,
            tapToConfirm: true,
          },
          version: 0,
        },
      },
    );
    const page = await context.newPage();
    page.on('pageerror', (err) => console.warn(`[interaction-check] page error: ${err.message}`));
    await page.goto(`${BASE}/game/${staged.roomCode}`);
    await page.waitForFunction(
      (sel) => document.querySelectorAll(sel).length > 0,
      HAND,
      { timeout: 20_000 },
    );
    await sleep(1500); // let the hand finish sliding in

    const handSize = () => page.evaluate((sel) => document.querySelectorAll(sel).length, HAND);
    const centreOf = async (index) => {
      const box = await page.locator(HAND).nth(index).boundingBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    const start = await handSize();
    assert.ok(start >= 3, `expected a dealt hand, saw ${start} cards`);

    // 1. Tap to confirm: the injected money card is the last in the hand.
    // Aim at the card's exposed left strip no card overlaps (the last card is
    // on top, so its centre is clear).
    let at = await centreOf(start - 1);
    await page.touchscreen.tap(at.x, at.y);
    await sleep(600);
    assert.strictEqual(await handSize(), start, 'the first tap only picks the card out');
    at = await centreOf(start - 1);
    await page.touchscreen.tap(at.x, at.y);
    await page.waitForFunction((n) => document.querySelectorAll('[draggable="false"]').length === n, start - 1, { timeout: 5000 });
    console.log('ok: tap, tap plays the card');

    // 2. Drag the other money card (now last) onto the bank.
    await sleep(1200);
    const before = await handSize();
    const bank = await page.locator('[data-touch-drop="bank"]').first().boundingBox();
    assert.ok(bank, 'the bank is a drop zone');
    const from = await centreOf(before - 1);
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }],
      });
    await touch('touchStart', from.x, from.y);
    const to = { x: bank.x + bank.width / 2, y: bank.y + bank.height / 2 };
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
      await sleep(16);
    }
    await touch('touchEnd', to.x, to.y);
    await page.waitForFunction((n) => document.querySelectorAll('[draggable="false"]').length === n, before - 1, { timeout: 5000 });
    console.log('ok: dragging a card onto the bank plays it');
  } finally {
    await browser.close();
  }
}

withStack(main)
  .then(() => console.log('interaction-check passed'))
  .catch((err) => {
    console.error(`interaction-check FAILED: ${err.message}`);
    process.exitCode = 1;
  });
