'use strict';

// Hand check: does the phone's hand fan survive touch? Emulates an iPhone
// (touch events, safe-area insets) and, for hands of several sizes, runs
// scripted gestures and then a seeded fuzz of random multi-finger gestures
// over the hand. After each one it waits for the hand to settle and asserts on
// the cards' bounding boxes:
//   1. every card is within a push of where it sits at rest (a peeked card is
//      lifted a little and its neighbours slide aside; nothing else moves),
//      so no card is stranded where a finger left it;
//   2. every card is fully inside the viewport;
//   3. every card is opaque, takes taps (pointer-events), and some of it is
//      on top, where a finger lands on it and not on another card;
//   4. the hand's centre is where it is at rest;
//   5. the "+ NEW" drop slot a drag shows is gone (the drag was ended);
//   6. the fan fits the rail: no card past the rail's ends.
// Gestures stay below the bank and the sets and the clicks they end in are
// swallowed, so nothing is ever played and the hand stays the same.
//
//   node scripts/e2e/hand-check.cjs
//   node scripts/e2e/hand-check.cjs --fuzz 40 --seed 7 --hands 3,12
//   node scripts/e2e/hand-check.cjs --phone "iPhone 16 Pro"
//   node scripts/e2e/hand-check.cjs --no-stack   # reuse a running server (:3000) and Vite (:5173)
//   E2E_OUT_DIR=/some/dir node scripts/e2e/hand-check.cjs
//
// Exits 1 if any case fails. A failing fuzz case prints its seed and ops.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { withStack, stageGame } = require('./harness.cjs');
const { phone, openPhone, touchOf } = require('./mobile.cjs');

const OUT_DIR = process.env.E2E_OUT_DIR || path.join(os.tmpdir(), 'e2e');
const CARD = '[draggable="false"]';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const o = { fuzz: 25, seed: 1, hands: [3, 7, 12], phones: ['iPhone 15', 'iPhone 16 Pro'], stack: true };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === '--fuzz') o.fuzz = Number(value());
    else if (flag === '--seed') o.seed = Number(value());
    else if (flag === '--hands') o.hands = value().split(',').map(Number);
    else if (flag === '--phone') o.phones = [value()];
    else if (flag === '--no-stack') o.stack = false; // use a server and Vite that are already running
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  return o;
}

// ---------------------------------------------------------------------------
// Staging: a hand of exactly `size` cards, nothing played.
// ---------------------------------------------------------------------------

async function stageHand(size) {
  return stageGame({
    bots: 3,
    // The host plays on its own turn only; money for the opponents' tables is
    // not needed here.
    settings: { movesPerTurn: 5, maxHandSize: 999 },
    devSetup: async (send, getState) => {
      const me = () => getState().players.find((p) => p.name === 'Tester');
      // Bank down to `size`, or inject money up to it. Banking uses plays, so
      // a bigger target than the deal is reached by injecting instead.
      while (me().hand.length > size) {
        const c = me().hand[0];
        if (c.type === 'property' || c.type === 'propertyWildcard') {
          await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: c.id, asColor: c.colors[0] } });
        } else {
          await send({ type: 'PLAY_CARD_TO_BANK', payload: { cardId: c.id } });
        }
      }
      while (me().hand.length < size) {
        await send({ type: 'DEV_INJECT_CARD', payload: { cardType: 'passGo' } });
      }
    },
  });
}

// ---------------------------------------------------------------------------
// In-page measurements (serialised into the browser: no closures)
// ---------------------------------------------------------------------------

function inspectHand() {
  const cards = [...document.querySelectorAll('[draggable="false"]')];
  const rail = document.querySelector('[data-peek-hand]') || cards[0]?.parentElement?.parentElement;
  const zoom = document.querySelector('[data-zoom-scale]');
  const rr = rail ? rail.getBoundingClientRect() : null;
  const out = cards.map((c) => {
    const r = c.getBoundingClientRect();
    const cs = getComputedStyle(c);
    return {
      l: r.left, t: r.top, r: r.right, b: r.bottom,
      opacity: Number(cs.opacity),
      pe: cs.pointerEvents,
      inlineTransition: c.style.transition,
    };
  });
  return {
    vw: innerWidth,
    vh: innerHeight,
    scale: zoom ? Number(zoom.getAttribute('data-zoom-scale')) : 1,
    rail: rr && { l: rr.left, t: rr.top, r: rr.right, b: rr.bottom },
    cards: out,
    newSlot: !!document.querySelector('[data-touch-drop="new-set"]'),
    // The lowest edge of any drop zone, so gestures can stay under it.
    zonesBottom: Math.max(
      0,
      ...[...document.querySelectorAll('[data-touch-drop]')].map((z) => z.getBoundingClientRect().bottom),
    ),
  };
}

/**
 * How much of each card (screen px, along its middle) is exposed: the width of
 * the stretch where it, and no other card, is on top. A card with none cannot
 * be touched.
 */
function exposedWidths() {
  const cards = [...document.querySelectorAll('[draggable="false"]')];
  return cards.map((card, i) => {
    const r = card.getBoundingClientRect();
    const y = (r.top + r.bottom) / 2;
    let hits = 0;
    for (let x = Math.max(0, r.left + 1); x < Math.min(innerWidth, r.right - 1); x += 2) {
      const el = document.elementFromPoint(x, y);
      if (el && el.closest('[draggable="false"]') === card) hits += 1;
    }
    return hits * 2;
  });
}

// ---------------------------------------------------------------------------
// Invariants
// ---------------------------------------------------------------------------

/**
 * `rest` and `now` are inspectHand() results for the same hand, before any
 * touch and after the gesture. Returns a list of problems (empty = fine).
 */
async function problems(page, rest, now) {
  const bad = [];
  const s = now.scale;
  const n = now.cards.length;
  if (n !== rest.cards.length) return [`hand has ${n} cards, was ${rest.cards.length}`];

  // A peek lifts one card by at most the lift (12 layout px) and slides the
  // others aside by at most the push (43.2); tilts change a box by a few px.
  const tolX = 46 * s + 3;
  const tolUp = 14 * s + 3;
  const tolDown = 3 * s + 2;
  now.cards.forEach((c, i) => {
    const r = rest.cards[i];
    const dx = (c.l + c.r) / 2 - (r.l + r.r) / 2;
    const dy = (c.t + c.b) / 2 - (r.t + r.b) / 2;
    if (Math.abs(dx) > tolX) bad.push(`card ${i} is ${dx.toFixed(0)}px sideways of its slot`);
    if (dy < -tolUp || dy > tolDown) bad.push(`card ${i} is ${dy.toFixed(0)}px off its slot vertically`);
    if (c.opacity < 1) bad.push(`card ${i} is faded (${c.opacity})`);
    if (c.pe === 'none') bad.push(`card ${i} ignores taps (pointer-events: none)`);
    if (c.inlineTransition === 'none') bad.push(`card ${i} is still in lift mode (transition: none)`);
    if (c.l < -1 || c.r > now.vw + 1 || c.t < -1 || c.b > now.vh + 1) {
      bad.push(`card ${i} is outside the viewport (${c.l.toFixed(0)},${c.t.toFixed(0)} to ${c.r.toFixed(0)},${c.b.toFixed(0)})`);
    }
    if (now.rail && (c.l < now.rail.l - 2 || c.r > now.rail.r + 2)) {
      bad.push(`card ${i} is past the end of the rail`);
    }
  });

  // The fan's middle is where it is at rest.
  const mid = (cs) => (Math.min(...cs.map((c) => c.l)) + Math.max(...cs.map((c) => c.r))) / 2;
  const dm = mid(now.cards) - mid(rest.cards);
  if (Math.abs(dm) > 30 * s + 3) bad.push(`the fan is ${dm.toFixed(0)}px off centre`);

  if (now.newSlot) bad.push('the "+ NEW" drop slot is still showing (a drag was never ended)');

  // Each card can be reached: some of it (at least a fingertip's 8px of its
  // middle, a bit less than a fifth of the card) is on top.
  const exposed = await page.evaluate(exposedWidths);
  exposed.forEach((w, i) => {
    if (w < 8) bad.push(`card ${i} cannot be touched (${w}px of it is exposed)`);
  });
  return bad;
}

// ---------------------------------------------------------------------------
// Gesture scenarios
// ---------------------------------------------------------------------------

/** A point on card `i`'s left strip at its middle height, from `rest` boxes. */
const grab = (m, i) => {
  const c = m.cards[i];
  const next = m.cards[i + 1];
  const w = next ? Math.max(4, next.l - c.l) : c.r - c.l;
  return { x: c.l + Math.min(w * 0.5, (c.r - c.l) * 0.4), y: (c.t + c.b) / 2 };
};

const SCENARIOS = {
  'tap each card': async ({ touch, rest }) => {
    // (The click itself is swallowed, see main(); this checks the touch
    // handlers leave the hand alone.)
    for (let i = 0; i < rest.cards.length; i++) {
      const p = grab(rest, i);
      await touch.tap(p.x, p.y);
      await sleep(60);
    }
  },
  'scrub across the hand': async ({ touch, rest }) => {
    const a = grab(rest, 0);
    const b = grab(rest, rest.cards.length - 1);
    await touch.drag(a, { x: b.x, y: a.y + 2 }, { steps: 16 });
  },
  'lift and let go in the open': async ({ touch, rest, s }) => {
    for (const i of [0, Math.floor(rest.cards.length / 2), rest.cards.length - 1]) {
      const p = grab(rest, i);
      await touch.start(p.x, p.y);
      for (let k = 1; k <= 4; k++) await touch.move(p.x, p.y - 5 * s * k);
      for (let k = 1; k <= 8; k++) await touch.move(p.x + 12 * s * k, p.y - 20 * s + 3 * s * k);
      await touch.end();
      await sleep(300);
    }
  },
  'lift then the system cancels the touch': async ({ touch, rest, s }) => {
    const p = grab(rest, rest.cards.length - 1);
    await touch.start(p.x, p.y);
    for (let k = 1; k <= 4; k++) await touch.move(p.x, p.y - 5 * s * k);
    for (let k = 1; k <= 6; k++) await touch.move(p.x + 14 * s * k, p.y - 20 * s);
    await touch.cancel();
  },
  'second finger lands on the lifted card': async ({ touch, rest, s }) => {
    const i = rest.cards.length - 1;
    const p = grab(rest, i);
    await touch.start(p.x, p.y, 1);
    for (let k = 1; k <= 4; k++) await touch.move(p.x, p.y - 5 * s * k, 1);
    for (let k = 1; k <= 4; k++) await touch.move(p.x + 10 * s * k, p.y - 20 * s, 1);
    await touch.start(p.x + 6, p.y, 2); // a thumb on the same card
    await touch.end(2);
    for (let k = 1; k <= 4; k++) await touch.move(p.x + 40 * s + 8 * s * k, p.y - 20 * s, 1);
    await touch.end(1);
  },
  'second finger lands on another card': async ({ touch, rest, s }) => {
    const n = rest.cards.length;
    const a = grab(rest, n - 1);
    const b = grab(rest, 0);
    await touch.start(a.x, a.y, 1);
    for (let k = 1; k <= 4; k++) await touch.move(a.x, a.y - 5 * s * k, 1);
    for (let k = 1; k <= 4; k++) await touch.move(a.x + 10 * s * k, a.y - 20 * s, 1);
    await touch.start(b.x, b.y, 2);
    for (let k = 1; k <= 4; k++) await touch.move(a.x + 40 * s + 6 * s * k, a.y - 20 * s, 1);
    await touch.end(2);
    await touch.end(1);
  },
  'two lifts, released in order': async ({ touch, rest, s }) => {
    const n = rest.cards.length;
    const a = grab(rest, 0);
    const b = grab(rest, n - 1);
    await touch.start(a.x, a.y, 1);
    for (let k = 1; k <= 4; k++) await touch.move(a.x, a.y - 5 * s * k, 1);
    await touch.start(b.x, b.y, 2);
    for (let k = 1; k <= 4; k++) await touch.move(b.x, b.y - 5 * s * k, 2);
    for (let k = 1; k <= 5; k++) {
      await touch.move(a.x - 6 * s * k, a.y - 20 * s + 4 * s * k, 1);
      await touch.move(b.x + 9 * s * k, b.y - 20 * s + 2 * s * k, 2);
    }
    await touch.end(1);
    await touch.end(2);
  },
  'two lifts, released in reverse': async ({ touch, rest, s }) => {
    const n = rest.cards.length;
    const a = grab(rest, 0);
    const b = grab(rest, n - 1);
    await touch.start(a.x, a.y, 1);
    for (let k = 1; k <= 4; k++) await touch.move(a.x, a.y - 5 * s * k, 1);
    await touch.start(b.x, b.y, 2);
    for (let k = 1; k <= 4; k++) await touch.move(b.x, b.y - 5 * s * k, 2);
    for (let k = 1; k <= 5; k++) {
      await touch.move(a.x + 7 * s * k, a.y - 20 * s + 4 * s * k, 1);
      await touch.move(b.x - 9 * s * k, b.y - 20 * s + 2 * s * k, 2);
    }
    await touch.end(2);
    await touch.end(1);
  },
  'rotate while a card is lifted': async ({ page, touch, rest, s, viewport }) => {
    const p = grab(rest, Math.floor(rest.cards.length / 2));
    await touch.start(p.x, p.y);
    for (let k = 1; k <= 4; k++) await touch.move(p.x, p.y - 5 * s * k);
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    await sleep(300);
    await page.setViewportSize(viewport);
    await sleep(300);
    await touch.end();
  },
  'toolbar and keyboard resize the viewport': async ({ page, viewport }) => {
    for (const dh of [-90, -200, 60, -40, 0]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height + dh });
      await sleep(350);
    }
  },
};

// ---------------------------------------------------------------------------
// Fuzz
// ---------------------------------------------------------------------------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random run of one- and two-finger gestures over the hand; resolves to its log. */
async function fuzzOnce({ page, touch, rest, s }, seed, ops = 28) {
  const rand = rng(seed);
  const log = [];
  const pick = (n) => Math.floor(rand() * n);
  const m = await page.evaluate(inspectHand);
  const top = Math.max(m.zonesBottom + 6, m.rail ? m.rail.t - 2 : 0);
  const area = { l: 4, r: m.vw - 4, t: top, b: m.rail ? m.rail.b : m.vh - 4 };
  const clamp = (p) => ({
    x: Math.min(area.r, Math.max(area.l, p.x)),
    y: Math.min(area.b, Math.max(area.t, p.y)),
  });
  for (let k = 0; k < ops; k++) {
    const live = touch.ids;
    const roll = rand();
    if (live.length === 0 || (live.length === 1 && roll < 0.22)) {
      const id = live.includes(1) ? 2 : 1;
      const c = rest.cards[pick(rest.cards.length)];
      const p = clamp({ x: c.l + 4 + rand() * (c.r - c.l - 8), y: c.t + 4 + rand() * (c.b - c.t - 8) });
      log.push(`start#${id}(${p.x.toFixed(0)},${p.y.toFixed(0)})`);
      await touch.start(p.x, p.y, id);
    } else if (roll < 0.72) {
      const id = live[pick(live.length)];
      const cur = touch.at(id);
      // Up first so a lift is reachable, then anywhere.
      const up = rand() < 0.45;
      const p = clamp({
        x: cur.x + (rand() - 0.5) * 70 * s,
        y: cur.y + (up ? -(4 + rand() * 18) * s : (rand() - 0.5) * 40 * s),
      });
      log.push(`move#${id}(${p.x.toFixed(0)},${p.y.toFixed(0)})`);
      await touch.move(p.x, p.y, id);
    } else if (roll < 0.9 || live.length === 0) {
      const id = live[pick(live.length)];
      log.push(`end#${id}`);
      await touch.end(id);
    } else if (roll < 0.96) {
      log.push('cancel');
      await touch.cancel();
    } else {
      log.push('wait');
      await sleep(120);
    }
  }
  for (const id of [...touch.ids]) {
    if (rand() < 0.2) {
      log.push('cancel');
      await touch.cancel();
      break;
    }
    log.push(`end#${id}`);
    await touch.end(id);
  }
  return log;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

async function reload(page) {
  await page.reload();
  await page.waitForFunction(
    (sel) => {
      const cards = [...document.querySelectorAll(sel)];
      return cards.length > 0 && cards.every((c) => getComputedStyle(c).opacity === '1');
    },
    CARD,
    { timeout: 20_000 },
  );
  await sleep(600);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const rows = [];
  const record = (name, bad) => {
    rows.push({ name, bad });
    console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name}${bad.length ? `\n       - ${bad.slice(0, 4).join('\n       - ')}` : ''}`);
  };

  const inStack = opts.stack ? withStack : (fn) => fn();
  await inStack(async () => {
    const browser = await chromium.launch();
    try {
      for (const phoneName of opts.phones) {
        const dev = phone(phoneName);
        for (const size of opts.hands) {
          const staged = await stageHand(size);
          const page = await openPhone(browser, staged, dev);
          try {
            const touch = await touchOf(page);
            // A tap on a card plays it (or opens its dialog), and a fuzz is
            // full of accidental taps. Swallow the clicks before React sees
            // them so the hand under test never changes; the touch handlers
            // under test are unaffected. Taps are covered by bank-drag-check.
            await page.addInitScript(() => {
              document.addEventListener(
                'click',
                (e) => {
                  if (e.target.closest && e.target.closest('[draggable="false"]')) e.stopPropagation();
                },
                true,
              );
            });
            await sleep(600);
            const prefix = `${phoneName} ${dev.viewport.width}x${dev.viewport.height}, ${size} cards:`;

            for (const [name, run] of Object.entries(SCENARIOS)) {
              await reload(page);
              const rest = await page.evaluate(inspectHand);
              if (rest.cards.length !== size) {
                record(`${prefix} ${name}`, [`expected ${size} hand cards, found ${rest.cards.length}`]);
                continue;
              }
              const preBad = await problems(page, rest, rest);
              if (preBad.length) {
                record(`${prefix} ${name} (at rest)`, preBad);
                continue;
              }
              await run({ page, touch, rest, s: rest.scale, viewport: dev.viewport });
              // Past the 2 s a dropped card waits before coming back, and
              // the card transition.
              await sleep(2400);
              const now = await page.evaluate(inspectHand);
              // A viewport that was resized and put back has the same rest.
              const bad = await problems(page, rest, now);
              if (bad.length) {
                await page.screenshot({
                  path: path.join(OUT_DIR, `hand-${phoneName.replace(/ /g, '')}-${size}-${name.replace(/\W+/g, '_')}.png`),
                });
              }
              record(`${prefix} ${name}`, bad);
            }

            for (let k = 0; k < opts.fuzz; k++) {
              const seed = opts.seed * 1000 + k;
              await reload(page);
              const rest = await page.evaluate(inspectHand);
              const log = await fuzzOnce({ page, touch, rest, s: rest.scale }, seed);
              await sleep(2400);
              const now = await page.evaluate(inspectHand);
              const bad = await problems(page, rest, now);
              if (bad.length) {
                await page.screenshot({
                  path: path.join(OUT_DIR, `hand-${phoneName.replace(/ /g, '')}-${size}-fuzz${seed}.png`),
                });
                bad.push(`ops: ${log.join(' ')}`);
              }
              record(`${prefix} fuzz seed ${seed}`, bad);
            }
          } finally {
            await page.context().close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  });

  const failed = rows.filter((r) => r.bad.length);
  console.log(`\n${rows.length - failed.length}/${rows.length} cases pass. Screenshots of failures in ${OUT_DIR}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
