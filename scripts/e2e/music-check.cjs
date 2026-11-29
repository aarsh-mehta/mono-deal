'use strict';

// Music check: the background music is off until the player turns it on, and
// stays wherever they leave it.
//
//   - a first visit never plays, whatever it does (create, add a bot, start)
//   - Play turns it on and the choice survives a reload: it resumes with the
//     first tap (browsers allow no sound before one)
//   - Pause turns it off and it stays off through a reload, creating another
//     game, adding a bot and starting it
//
// Runs against the production build (vite build + preview), at an iPhone
// viewport. Chromium plays no sound here, but an <audio> element that is
// playing shows it: not paused, currentTime moving.
//
//   node scripts/e2e/music-check.cjs
//
// Exits 1 if any step fails.

const assert = require('node:assert');
const { chromium, devices } = require('playwright');
const { withStack } = require('./harness.cjs');

const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT || 5173);
const BASE = `http://localhost:${CLIENT_PORT}`;
const PHONE = devices['iPhone 16 Pro'];
const STORAGE_KEY = 'coopoly-music';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Record every <audio>/<video> that play() was called on, and every mp3 fetch. */
function trackMedia() {
  window.__media = new Set();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    window.__media.add(this);
    return play.call(this);
  };
}

const isPlaying = (page) =>
  page.evaluate(() =>
    [...window.__media].some((m) => !m.paused && !m.ended && m.currentTime > 0 && m.src.startsWith('blob:')),
  );

const storedChoice = (page) =>
  page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw).state.enabled : null;
  }, STORAGE_KEY);

async function untilPlaying(page, what) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await isPlaying(page)) return;
    await sleep(200);
  }
  throw new Error(`music never started: ${what}`);
}

/** Nothing plays, and no mp3 is fetched, for `ms`. */
async function staysSilent(page, mp3Requests, ms, what) {
  await sleep(ms);
  assert.strictEqual(await isPlaying(page), false, `music is playing: ${what}`);
  assert.strictEqual(mp3Requests.length, 0, `an mp3 was requested: ${what}`);
}

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    userAgent: PHONE.userAgent,
    viewport: { width: 402, height: 874 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  await context.addInitScript(trackMedia);
  const page = await context.newPage();
  page.on('pageerror', (err) => console.warn(`[music-check] page error: ${err.message}`));
  const mp3Requests = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/assets/mp3/')) mp3Requests.push(req.url());
  });

  const musicButton = (name) => page.getByTitle(name).first();
  const step = (msg) => console.log(`ok: ${msg}`);

  try {
    // 1. First visit: off by default, and creating a game does not start it.
    await page.goto(BASE);
    await page.getByPlaceholder('Enter your name').fill('Tester');
    assert.strictEqual(await storedChoice(page), null, 'nothing stored on a first visit');
    await musicButton('Play music').waitFor();
    await page.getByRole('button', { name: /create game/i }).tap();
    await page.waitForURL(/\/room\//);
    await staysSilent(page, mp3Requests, 2500, 'after Create Game on a first visit');
    await musicButton('Play music').waitFor();
    step('a first visit does not play, and Create Game does not start it');

    // 2. Add a bot and start: still silent.
    await page.getByRole('button', { name: /add bot/i }).tap();
    await page.getByRole('button', { name: /start game/i }).tap();
    await page.waitForURL(/\/game\//, { timeout: 20_000 });
    await staysSilent(page, mp3Requests, 2000, 'after Start Game on a first visit');
    step('Start Game does not start it either');

    // 3. Play turns it on, and that is remembered.
    await page.goto(BASE); // the lobby has the music buttons; the table keeps them in settings
    await page.getByPlaceholder('Enter your name').waitFor();
    await musicButton('Play music').tap();
    await untilPlaying(page, 'after pressing Play');
    assert.strictEqual(await storedChoice(page), true, 'Play is stored');
    await musicButton('Pause music').waitFor();
    step('Play starts it and stores the choice');

    // 4. Reload: on is remembered, and the first tap starts it again.
    mp3Requests.length = 0;
    await page.goto(BASE);
    await page.getByPlaceholder('Enter your name').waitFor();
    assert.strictEqual(await storedChoice(page), true, 'the choice survives a reload');
    assert.strictEqual(await isPlaying(page), false, 'no sound before a tap');
    await page.getByPlaceholder('Enter your name').tap();
    await untilPlaying(page, 'after the first tap following a reload');
    step('a reload keeps it on; the first tap starts it');

    // 5. Pause turns it off for good.
    await musicButton('Pause music').tap();
    await page.waitForFunction(() => [...window.__media].every((m) => m.paused));
    assert.strictEqual(await storedChoice(page), false, 'Pause is stored');
    await musicButton('Play music').waitFor();
    step('Pause stops it and stores the choice');

    // 6. Off stays off: taps, a reload, another game, a bot, a start.
    mp3Requests.length = 0;
    await page.getByPlaceholder('Enter your name').tap();
    await staysSilent(page, mp3Requests, 1500, 'after tapping the lobby');
    await page.goto(BASE);
    await page.getByPlaceholder('Enter your name').waitFor();
    await page.getByPlaceholder('Enter your name').fill('Tester');
    await page.getByPlaceholder('Enter your name').tap();
    await staysSilent(page, mp3Requests, 1500, 'after a reload');
    await page.getByRole('button', { name: /create game/i }).tap();
    await page.waitForURL(/\/room\//);
    await staysSilent(page, mp3Requests, 2000, 'after creating another game');
    await page.getByRole('button', { name: /add bot/i }).tap();
    await page.getByRole('button', { name: /start game/i }).tap();
    await page.waitForURL(/\/game\//, { timeout: 20_000 });
    await staysSilent(page, mp3Requests, 2000, 'after starting it');
    // Away and back: a hidden tab that returns must not restart it.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await staysSilent(page, mp3Requests, 1500, 'after leaving the tab and coming back');
    // A reload in the middle of the game (it rejoins from storage).
    await page.reload();
    await page.waitForURL(/\/game\//);
    await page.waitForFunction(() => document.querySelectorAll('[draggable="false"]').length > 0, null, { timeout: 20_000 });
    await page.mouse.click(5, 5);
    await staysSilent(page, mp3Requests, 2000, 'after reloading mid-game');
    assert.strictEqual(await storedChoice(page), false, 'still stored off');
    step('off stays off through taps, reloads, create, bot, start, tab switches');
  } finally {
    await browser.close();
  }
}

withStack(main, { prod: true })
  .then(() => console.log('music-check passed'))
  .catch((err) => {
    console.error(`music-check FAILED: ${err.message}`);
    process.exitCode = 1;
  });
