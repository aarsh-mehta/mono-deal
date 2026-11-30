'use strict';

// Phone emulation for the e2e scripts. There is no WebKit here, so iOS Safari
// is emulated in Chromium: a Playwright device descriptor's viewport, pixel
// ratio and touch flags, plus the safe-area insets a notched iPhone reports,
// and real touch events through CDP (Input.dispatchTouchEvent) so a script can
// start, move, cancel and end a touch the way a finger does. page.touchscreen
// only taps.
//
//   const { phone, openPhone, touchOf } = require('./mobile.cjs');
//   const page = await openPhone(browser, staged, 'iPhone 15');
//   const touch = await touchOf(page);
//   await touch.drag({ x: 100, y: 600 }, { x: 100, y: 300 });
//
// Verification tooling only; the app code never imports this.

const { openGame } = require('./harness.cjs');

/**
 * Safari's visible viewport per device (Playwright's own device table) plus the
 * insets in play with the toolbar showing: no top inset (the status bar is
 * outside the page), and the home-indicator strip at the bottom.
 */
const PHONES = {
  'iPhone 15': { safeArea: { top: 0, bottom: 34, left: 0, right: 0 } },
  'iPhone 16 Pro': { safeArea: { top: 0, bottom: 34, left: 0, right: 0 } },
  'iPhone SE': { safeArea: { top: 0, bottom: 0, left: 0, right: 0 } },
};

/** `{ viewport, contextOptions, safeArea }` for a named phone. */
function phone(name, overrides = {}) {
  const { devices } = require('playwright');
  const d = devices[name];
  if (!d) throw new Error(`unknown device ${name}`);
  const base = PHONES[name] || { safeArea: { top: 0, bottom: 0, left: 0, right: 0 } };
  return {
    name,
    viewport: overrides.viewport || d.viewport,
    contextOptions: {
      deviceScaleFactor: d.deviceScaleFactor,
      isMobile: d.isMobile,
      hasTouch: d.hasTouch,
    },
    safeArea: overrides.safeArea || base.safeArea,
  };
}

/** `openGame` on an emulated phone. */
function openPhone(browser, staged, name, overrides = {}) {
  const p = typeof name === 'string' ? phone(name, overrides) : name;
  return openGame(browser, staged, p.viewport, {
    contextOptions: p.contextOptions,
    safeArea: p.safeArea,
  });
}

const frame = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/**
 * Fingers. `start`/`move`/`end` take a finger id (default 1) so a script can
 * hold two at once; `cancel` is the system taking every touch away (a
 * notification, an edge swipe), which is a touchcancel, not a touchend. `tap`
 * and `drag` compose the phases for one finger. Every move is followed by a
 * frame so the page sees a separate touchmove, as from a real touchscreen.
 */
async function touchOf(page) {
  const cdp = await page.context().newCDPSession(page);
  const down = new Map(); // id -> { x, y }
  const points = () => [...down].map(([id, p]) => ({ x: p.x, y: p.y, id }));
  const send = (type, touchPoints) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const finger = {
    get ids() {
      return [...down.keys()];
    },
    at(id = 1) {
      return down.get(id) || null;
    },
    async start(x, y, id = 1) {
      down.set(id, { x, y });
      await send('touchStart', points());
    },
    async move(x, y, id = 1) {
      down.set(id, { x, y });
      await send('touchMove', points());
      await frame(page);
    },
    async end(id = 1) {
      down.delete(id);
      await send('touchEnd', points());
    },
    async cancel() {
      down.clear();
      await send('touchCancel', []);
    },
    /** A touch that moves from `from` to `to` in `steps` moves; leaves the finger down when `release` is false */
    async drag(from, to, { steps = 12, release = true, id = 1 } = {}) {
      await finger.start(from.x, from.y, id);
      for (let i = 1; i <= steps; i++) {
        await finger.move(
          from.x + ((to.x - from.x) * i) / steps,
          from.y + ((to.y - from.y) * i) / steps,
          id,
        );
      }
      if (release) await finger.end(id);
    },
    async tap(x, y, id = 1) {
      await finger.start(x, y, id);
      await finger.end(id);
    },
  };
  return finger;
}

module.exports = { phone, openPhone, touchOf, frame };
