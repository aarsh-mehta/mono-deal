'use strict';

// Bank drag check: on an emulated iPhone, can a finger drag a card from the
// hand onto the bank (the money pile), and do taps still play? Stages a table
// like a real one (four sets, so the bank sits at the far left of the platter
// and the hand's right-hand cards are a long diagonal away from it) and checks
//   1. reach: from every card position, a straight drag to the bank
//      highlights the bank (nothing is played; the finger lets go elsewhere);
//   2. play: for every card the server lets you bank (money, Pass Go and every
//      other action and rent card, House, Hotel, wildcard), dragging it from
//      the end of the hand onto the bank puts it there;
//   3. other drops: a property card dragged to "+ NEW" starts a set;
//   4. taps: with "Tap again to play" off one tap plays a money card, and with
//      it on the first tap only picks the card and the second plays it;
//   5. a card let go over nothing returns to its slot.
//
//   node scripts/e2e/bank-drag-check.cjs
//   node scripts/e2e/bank-drag-check.cjs --phone "iPhone 16 Pro"
//   node scripts/e2e/bank-drag-check.cjs --no-stack   # reuse :3000 and :5173
//
// Exits 1 if any case fails.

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
  const o = { phones: ['iPhone 15', 'iPhone 16 Pro'], stack: true };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === '--phone') o.phones = [value()];
    else if (flag === '--no-stack') o.stack = false;
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  return o;
}

// What the server lets a player bank, with the value the dev tools give each.
const BANKABLE = [
  ['money', 1],
  ['passGo', 1],
  ['slyDeal', 3],
  ['forceDeal', 3],
  ['dealBreaker', 5],
  ['debtCollector', 3],
  ['birthday', 2],
  ['justSayNo', 4],
  ['doubleTheRent', 1],
  ['house', 3],
  ['hotel', 4],
  ['rentDual', 1],
  ['rentWild', 3],
  ['propertyWildcard', 3],
];

/**
 * Four complete sets (no plays used; the win is moved out of reach), then the
 * cards to inject at the end of the hand.
 */
function stage(inject) {
  return stageGame({
    bots: 3,
    settings: { movesPerTurn: 5, setsToWin: 5, maxHandSize: 999 },
    devSetup: async (send) => {
      for (const color of ['brown', 'lightBlue', 'pink', 'orange']) {
        await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color } });
      }
      for (const spec of inject) {
        const [cardType, colors] = Array.isArray(spec) ? spec : [spec];
        await send({ type: 'DEV_INJECT_CARD', payload: { cardType, colors } });
      }
    },
  });
}

// ---------------------------------------------------------------------------
// In-page helpers
// ---------------------------------------------------------------------------

function snapshot() {
  const cards = [...document.querySelectorAll('[draggable="false"]')].map((c) => {
    const r = c.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom };
  });
  const bank = document.querySelector('[data-touch-drop="bank"]');
  const br = bank && bank.getBoundingClientRect();
  const money = bank ? /\$(\d+)M/.exec(bank.textContent) : null;
  return {
    cards,
    bank: br && { x: (br.left + br.right) / 2, y: (br.top + br.bottom) / 2, l: br.left, r: br.right, t: br.top, b: br.bottom },
    bankTotal: money ? Number(money[1]) : 0,
    dialog: !!document.querySelector('[role="dialog"]'),
    activeZone: (() => {
      const a = document.querySelector('[data-touch-drop-active="true"]');
      return a ? a.getAttribute('data-touch-drop') : null;
    })(),
    setCells: [...document.querySelectorAll('[data-touch-drop^="set:"]')].length,
    vw: innerWidth,
    vh: innerHeight,
  };
}

/** Where a finger can grab card `i`: the middle of its exposed left strip. */
const grabPoint = (snap, i) => {
  const c = snap.cards[i];
  const next = snap.cards[i + 1];
  const w = next ? Math.max(6, next.l - c.l) : c.r - c.l;
  return { x: c.l + Math.min(w * 0.5, (c.r - c.l) * 0.4), y: (c.t + c.b) / 2 };
};

async function ready(page) {
  await page.waitForFunction(
    (sel) => {
      const cards = [...document.querySelectorAll(sel)];
      return cards.length > 0 && cards.every((c) => getComputedStyle(c).opacity === '1');
    },
    CARD,
    { timeout: 20_000 },
  );
  await sleep(500);
}

async function reload(page) {
  await page.reload();
  await ready(page);
}

/** A straight finger drag from `from` to `to`, finger left down. */
async function pull(touch, from, to, steps = 14) {
  await touch.start(from.x, from.y);
  for (let k = 1; k <= steps; k++) {
    await touch.move(from.x + ((to.x - from.x) * k) / steps, from.y + ((to.y - from.y) * k) / steps);
  }
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

async function reachCase(browser, dev) {
  // A long hand so there are positions all along the rail.
  const staged = await stage(Array(4).fill('passGo'));
  const page = await openPhone(browser, staged, dev);
  const bad = [];
  try {
    const touch = await touchOf(page);
    await sleep(500);
    const n = (await page.evaluate(snapshot)).cards.length;
    for (let i = 0; i < n; i++) {
      await reload(page);
      const snap = await page.evaluate(snapshot);
      const from = grabPoint(snap, i);
      await pull(touch, from, snap.bank);
      const over = await page.evaluate(snapshot);
      if (over.activeZone !== 'bank') {
        const angle = Math.round((Math.atan2(from.y - snap.bank.y, Math.abs(snap.bank.x - from.x)) * 180) / Math.PI);
        bad.push(`card ${i}/${n - 1} (${Math.round(snap.bank.x - from.x)},${Math.round(snap.bank.y - from.y)}; ${angle} deg above level): bank not reached, zone = ${over.activeZone}`);
      }
      // Let go well away from every zone: nothing is played.
      await touch.move(from.x, snap.cards[0].b - 4);
      await touch.end();
      await sleep(150);
    }
    const after = await page.evaluate(snapshot);
    if (after.cards.length !== n) bad.push(`the hand changed: ${after.cards.length} cards, was ${n}`);
  } finally {
    await page.context().close();
  }
  return bad;
}

async function playCase(browser, dev, type, value, colors) {
  const staged = await stage([colors ? [type, colors] : type]);
  const page = await openPhone(browser, staged, dev);
  const bad = [];
  try {
    const touch = await touchOf(page);
    await sleep(500);
    const before = await page.evaluate(snapshot);
    const last = before.cards.length - 1;
    await pull(touch, grabPoint(before, last), before.bank);
    const over = await page.evaluate(snapshot);
    if (over.activeZone !== 'bank') bad.push(`the bank is not highlighted under the finger (${over.activeZone})`);
    await touch.end();
    await sleep(1500);
    const after = await page.evaluate(snapshot);
    if (after.cards.length !== before.cards.length - 1) {
      bad.push(`hand went ${before.cards.length} -> ${after.cards.length}, expected one card less`);
    }
    if (after.bankTotal !== before.bankTotal + value) {
      bad.push(`bank went $${before.bankTotal}M -> $${after.bankTotal}M, expected +${value}`);
    }
    if (after.dialog) bad.push('a dialog opened');
    if (bad.length) {
      await page.screenshot({ path: path.join(OUT_DIR, `bank-${type}.png`) });
    }
  } finally {
    await page.context().close();
  }
  return bad;
}

async function newSetCase(browser, dev) {
  const staged = await stage([['property', ['green']]]);
  const page = await openPhone(browser, staged, dev);
  const bad = [];
  try {
    const touch = await touchOf(page);
    await sleep(500);
    const before = await page.evaluate(snapshot);
    const last = before.cards.length - 1;
    const from = grabPoint(before, last);
    await touch.start(from.x, from.y);
    for (let k = 1; k <= 4; k++) await touch.move(from.x, from.y - 6 * k);
    // "+ NEW" appears once the drag starts.
    await sleep(300);
    const target = await page.evaluate(() => {
      const el = document.querySelector('[data-touch-drop="new-set"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    });
    if (!target) {
      bad.push('no "+ NEW" slot while dragging a property');
    } else {
      const cur = touch.at(1);
      for (let k = 1; k <= 14; k++) {
        await touch.move(cur.x + ((target.x - cur.x) * k) / 14, cur.y + ((target.y - cur.y) * k) / 14);
      }
      await touch.end();
      await sleep(1500);
      const after = await page.evaluate(snapshot);
      if (after.setCells !== before.setCells + 1) bad.push(`sets went ${before.setCells} -> ${after.setCells}, expected one more`);
      if (after.cards.length !== before.cards.length - 1) bad.push('the property card is still in the hand');
    }
  } finally {
    await page.context().close();
  }
  return bad;
}

async function letGoCase(browser, dev) {
  const staged = await stage(['passGo']);
  const page = await openPhone(browser, staged, dev);
  const bad = [];
  try {
    const touch = await touchOf(page);
    await sleep(500);
    const before = await page.evaluate(snapshot);
    const last = before.cards.length - 1;
    const from = grabPoint(before, last);
    // Up a little, then sideways, and let go over the empty felt between the
    // hand and the sets.
    await touch.start(from.x, from.y);
    for (let k = 1; k <= 5; k++) await touch.move(from.x, from.y - 7 * k);
    for (let k = 1; k <= 6; k++) await touch.move(from.x - 12 * k, from.y - 35);
    await touch.end();
    await sleep(2500);
    const after = await page.evaluate(snapshot);
    const a = before.cards[last];
    const b = after.cards[last];
    if (after.cards.length !== before.cards.length) bad.push('the card was played');
    else if (Math.abs(a.l - b.l) > 12 || Math.abs(a.t - b.t) > 18) {
      bad.push(`the card did not return to its slot (${a.l.toFixed(0)},${a.t.toFixed(0)} -> ${b.l.toFixed(0)},${b.t.toFixed(0)})`);
    }
    if (after.bankTotal !== before.bankTotal) bad.push('the bank changed');
  } finally {
    await page.context().close();
  }
  return bad;
}

async function tapCase(browser, dev, confirm) {
  const staged = await stage(['money']);
  const page = await openPhone(browser, staged, dev);
  const bad = [];
  try {
    const touch = await touchOf(page);
    if (confirm) {
      await page.evaluate(() => {
        const key = 'coopoly-settings';
        const saved = JSON.parse(localStorage.getItem(key));
        saved.state.tapToConfirm = true;
        localStorage.setItem(key, JSON.stringify(saved));
      });
      await reload(page);
    }
    await sleep(400);
    const s0 = await page.evaluate(snapshot);
    const last = s0.cards.length - 1;
    const p = grabPoint(s0, last);
    await touch.tap(p.x, p.y);
    await sleep(900);
    const s1 = await page.evaluate(snapshot);
    if (confirm) {
      if (s1.cards.length !== s0.cards.length || s1.bankTotal !== s0.bankTotal) {
        bad.push('the first tap played the card; it should only pick it');
      }
      const q = grabPoint(s1, s1.cards.length - 1);
      await touch.tap(q.x, q.y);
      await sleep(1200);
      const s2 = await page.evaluate(snapshot);
      if (s2.cards.length !== s0.cards.length - 1 || s2.bankTotal !== s0.bankTotal + 1) {
        bad.push(`the second tap did not play it (hand ${s0.cards.length} -> ${s2.cards.length}, bank $${s0.bankTotal}M -> $${s2.bankTotal}M)`);
      }
    } else if (s1.cards.length !== s0.cards.length - 1 || s1.bankTotal !== s0.bankTotal + 1) {
      bad.push(`one tap did not play the money card (hand ${s0.cards.length} -> ${s1.cards.length}, bank $${s0.bankTotal}M -> $${s1.bankTotal}M)`);
    }
  } finally {
    await page.context().close();
  }
  return bad;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const rows = [];
  const record = (name, bad) => {
    rows.push({ name, bad });
    console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name}${bad.length ? `\n       - ${bad.slice(0, 6).join('\n       - ')}` : ''}`);
  };
  const attempt = async (name, fn) => {
    try {
      record(name, await fn());
    } catch (err) {
      record(name, [`error: ${err.message}`]);
    }
  };

  const inStack = opts.stack ? withStack : (fn) => fn();
  await inStack(async () => {
    const browser = await chromium.launch();
    try {
      for (const phoneName of opts.phones) {
        const dev = phone(phoneName);
        const tag = `${phoneName} ${dev.viewport.width}x${dev.viewport.height}:`;
        await attempt(`${tag} straight drag to the bank from every hand position`, () => reachCase(browser, dev));
        for (const [type, value] of BANKABLE) {
          const colors =
            type === 'rentDual' ? ['pink', 'orange'] : type === 'propertyWildcard' ? ['red', 'yellow'] : undefined;
          await attempt(`${tag} drag ${type} onto the bank`, () => playCase(browser, dev, type, value, colors));
        }
        await attempt(`${tag} drag a property to "+ NEW"`, () => newSetCase(browser, dev));
        await attempt(`${tag} a card let go over the felt returns to the hand`, () => letGoCase(browser, dev));
        await attempt(`${tag} tap plays a money card (Tap again to play off)`, () => tapCase(browser, dev, false));
        await attempt(`${tag} tap-again-to-play: first tap picks, second plays`, () => tapCase(browser, dev, true));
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
