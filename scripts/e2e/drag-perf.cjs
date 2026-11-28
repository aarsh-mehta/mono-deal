'use strict';

// Drag perf: how smooth is dragging a wildcard from one property set to
// another? Stages a game whose table holds a Pink/Orange wildcard in a Pink
// set next to an Orange property, installs a requestAnimationFrame sampler,
// presses on the wildcard, drags it over the bank and on to the Orange set in
// 60 mouse steps, releases, and reports
//   - frame time (ms between animation frames) during the drag: p50, p95, max,
//     plus how many frames missed their 60 Hz slot (> 20 ms) and the total
//     time those frames overran it ("lost"), which the percentiles hide when
//     only the few frames at drag start are slow
//   - release -> DOM: ms from the mouse-up until the Orange set shows the
//     wildcard (server round trip + render)
// Each case runs RUNS times in fresh pages; the table prints the medians.
//
//   node scripts/e2e/drag-perf.cjs
//   node scripts/e2e/drag-perf.cjs --viewport 1280x800 --runs 5 --label after
//   node scripts/e2e/drag-perf.cjs --throttle 4   # CPU 4x slower, like a modest phone
//   E2E_OUT_DIR=/some/dir node scripts/e2e/drag-perf.cjs
//
// Headless Chromium here paints in software, so absolute numbers are higher
// than on a real GPU: compare before/after runs on the same machine by ratio.
// Exits 1 if a drag does not end with the wildcard on the Orange set.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { withStack, stageGame, openGame } = require('./harness.cjs');

const OUT_DIR = process.env.E2E_OUT_DIR || path.join(os.tmpdir(), 'e2e');

const DEFAULT_VIEWPORTS = ['1920x1080', '1280x800']; // zoom scale 1 and about 0.9
const DEFAULT_RUNS = 3;
const BOTS = 4;
const STEPS = 60; // mouse moves per drag, split over the two legs, one per frame
const FRAME_MS = 1000 / 60;
const SLOW_FRAME_MS = 20; // a frame longer than this missed its 60 Hz slot

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const opts = { viewports: [], runs: DEFAULT_RUNS, label: '', throttle: 1 };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === '--viewport') opts.viewports.push(value());
    else if (flag === '--runs') opts.runs = Number(value());
    else if (flag === '--label') opts.label = value();
    else if (flag === '--throttle') opts.throttle = Number(value());
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  if (opts.viewports.length === 0) opts.viewports = DEFAULT_VIEWPORTS;
  if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error('--runs needs an integer >= 1');
  if (!(opts.throttle >= 1)) throw new Error('--throttle needs a number >= 1');
  for (const v of opts.viewports) {
    if (!/^\d+x\d+$/.test(v)) throw new Error(`--viewport expects WxH, got ${v}`);
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Staging
// ---------------------------------------------------------------------------

/**
 * Pink set holding the wildcard, an Orange set with one property, two
 * complete sets of our own (so the board is not bare) and complete sets for
 * every bot. Uses 2 of the host's 3 plays; two complete sets stay under the
 * three-set win.
 */
async function stageTable(send, getState) {
  const me = () => getState().players.find((p) => p.name === 'Tester');
  const injected = async (cardType, colors, what) => {
    await send({ type: 'DEV_INJECT_CARD', payload: { cardType, colors } });
    const card = me().hand.filter((c) => c.type === cardType && String(c.id).startsWith('dev-card')).pop();
    if (!card) throw new Error(`staging: ${what} did not reach the hand`);
    return card;
  };

  await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color: 'brown' } });
  await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color: 'lightBlue' } });
  for (const bot of getState().players.filter((p) => p.name !== 'Tester')) {
    for (const color of ['green', 'railroad']) {
      await send({ type: 'DEV_GIVE_COMPLETE_SET', payload: { color, targetPlayerId: bot.id } });
    }
  }

  const wildcard = await injected('propertyWildcard', ['pink', 'orange'], 'the wildcard');
  await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: wildcard.id, asColor: 'pink' } });
  const orange = await injected('property', ['orange'], 'the orange property');
  await send({ type: 'PLAY_CARD_TO_PROPERTY', payload: { cardId: orange.id, asColor: 'orange' } });

  const sets = me().properties.map((s) => `${s.color}:${s.cards.length}`).join(' ');
  if (!/pink:1/.test(sets) || !/orange:1/.test(sets)) throw new Error(`staging: unexpected sets ${sets}`);
}

// ---------------------------------------------------------------------------
// In-page helpers (serialized into the browser, so no closures)
// ---------------------------------------------------------------------------

/** Start sampling animation frame deltas into window.__frames. */
function startSampler() {
  const frames = [];
  const sampler = { frames, stopped: false, last: null };
  const tick = (now) => {
    if (sampler.last !== null) frames.push(now - sampler.last);
    sampler.last = now;
    if (!sampler.stopped) requestAnimationFrame(tick);
  };
  window.__sampler = sampler;
  requestAnimationFrame(tick);
}

/**
 * Arm a timer that starts at the next pointerup and resolves with the ms until
 * the Orange set holds two cards (checked every frame).
 */
function armReleaseTimer() {
  // Cards in the set whose drop zone is `set:<color>` on our table.
  const cardsIn = (color) => {
    const cell = document.querySelector(`[data-touch-drop="set:${color}"]`);
    const zone = cell && cell.querySelector('[data-property-drop-zone]');
    return zone && zone.lastElementChild ? zone.lastElementChild.children.length : 0;
  };
  window.__release = new Promise((resolve) => {
    window.addEventListener(
      'pointerup',
      () => {
        const t0 = performance.now();
        const poll = () => {
          if (cardsIn('orange') >= 2) resolve(performance.now() - t0);
          else if (performance.now() - t0 > 5000) resolve(null);
          else requestAnimationFrame(poll);
        };
        poll();
      },
      { capture: true, once: true },
    );
  });
}

// ---------------------------------------------------------------------------
// One drag
// ---------------------------------------------------------------------------

function percentile(sorted, p) {
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function centerOf(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('drop zone has no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Move the mouse from `from` to `to` in `steps` moves, one per animation
 * frame: what a real mouse delivers, since the browser hands pointermove to
 * the page once per frame however fast the hardware reports.
 */
async function glide(page, from, to, steps) {
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
  }
}

async function dragOnce(browser, viewport, throttle, shotPath) {
  const staged = await stageGame({ bots: BOTS, devSetup: stageTable });
  const page = await openGame(browser, staged, viewport);
  try {
    if (throttle > 1) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    }
    await sleep(1000); // let the staged table settle and the JIT warm up
    const wildcard = page
      .locator('[data-touch-drop="set:pink"] [data-property-drop-zone]')
      .locator(':scope > div')
      .last()
      .locator(':scope > div')
      .first();
    const start = await centerOf(wildcard);
    const bank = await centerOf(page.locator('[data-touch-drop="bank"]'));

    await page.evaluate(armReleaseTimer);
    await page.mouse.move(start.x, start.y);
    await page.evaluate(startSampler);
    await page.mouse.down();
    // Leg 1: over the bank and the sets on the way. Starting the drag adds the
    // "+ NEW" cell, so the Orange zone is measured only afterwards.
    await glide(page, start, bank, STEPS / 2);
    const orange = await centerOf(page.locator('[data-touch-drop="set:orange"]'));
    if (shotPath) await page.screenshot({ path: shotPath });
    await glide(page, bank, orange, STEPS / 2);
    await page.mouse.up();

    const releaseMs = await page.evaluate(() => window.__release);
    await page.evaluate(() => {
      window.__sampler.stopped = true;
    });
    if (releaseMs === null) {
      throw new Error(`the wildcard never reached the Orange set (${viewport.width}x${viewport.height})`);
    }
    const frames = await page.evaluate(() => window.__sampler.frames);
    const sorted = [...frames].sort((a, b) => a - b);
    return {
      frames: frames.length,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      max: sorted[sorted.length - 1],
      slow: frames.filter((f) => f > SLOW_FRAME_MS).length,
      lost: frames.filter((f) => f > SLOW_FRAME_MS).reduce((sum, f) => sum + f - FRAME_MS, 0),
      releaseMs,
    };
  } finally {
    await page.context().close();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const f1 = (n) => n.toFixed(1);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tag = opts.label ? `${opts.label}-` : '';
  const results = [];

  await withStack(async () => {
    const browser = await chromium.launch();
    try {
      for (const spec of opts.viewports) {
        const [width, height] = spec.split('x').map(Number);
        const runs = [];
        for (let i = 0; i < opts.runs; i++) {
          const shot = i === 0 ? path.join(OUT_DIR, `${tag}drag-perf-${spec}.png`) : null;
          const run = await dragOnce(browser, { width, height }, opts.throttle, shot);
          runs.push(run);
          console.log(
            `  ${spec} run ${i + 1}: ${run.frames} frames, p50 ${f1(run.p50)} p95 ${f1(run.p95)} ` +
              `max ${f1(run.max)} ms, ${run.slow} slow (${f1(run.lost)} ms lost), ` +
              `release->DOM ${f1(run.releaseMs)} ms`,
          );
        }
        const med = (key) => median(runs.map((r) => r[key]));
        results.push({
          viewport: spec,
          runs,
          median: {
            p50: med('p50'),
            p95: med('p95'),
            max: med('max'),
            slow: med('slow'),
            lost: med('lost'),
            releaseMs: med('releaseMs'),
          },
        });
      }
    } finally {
      await browser.close();
    }
  });

  console.log(`\nMedians of ${opts.runs} run(s), CPU throttle ${opts.throttle}x (ms)`);
  console.log(`viewport    p50     p95     max    slow(>${SLOW_FRAME_MS})  lost  release->DOM`);
  for (const { viewport, median: m } of results) {
    console.log(
      `${viewport.padEnd(10)}  ${f1(m.p50).padStart(5)}   ${f1(m.p95).padStart(5)}   ` +
        `${f1(m.max).padStart(5)}   ${String(m.slow).padStart(6)}  ${f1(m.lost).padStart(5)}  ${f1(m.releaseMs).padStart(8)}`,
    );
  }
  const json = path.join(OUT_DIR, `${tag}drag-perf.json`);
  fs.writeFileSync(json, JSON.stringify({ throttle: opts.throttle, results }, null, 2));
  console.log(`\nsaved ${json}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
