'use strict';

// Update check: a page that has been open a long time notices the server has a
// newer build and reloads onto it.
//
//   - same build on the server: coming back to the page does nothing
//   - newer build on the server: coming back drops the service worker and its
//     caches and reloads, exactly once (a server that keeps handing out the old
//     page cannot make it loop)
//
// Needs the production build with a known id (it serves client/dist itself):
//
//   BUILD_ID=build-a npm --prefix client run build
//   node scripts/e2e/update-check.cjs
//
// Exits 1 if any step fails.

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const DIST = path.resolve(__dirname, '../../client/dist');
const PORT = Number(process.env.E2E_UPDATE_PORT || 4179);
const BASE = `http://127.0.0.1:${PORT}`;
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function serveDist(state) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, BASE);
    if (url.pathname === '/version.json') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' });
      res.end(JSON.stringify({ build: state.remoteBuild }));
      return;
    }
    let file = path.join(DIST, decodeURIComponent(url.pathname));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(DIST, 'index.html');
    }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
}

async function main() {
  const localBuild = JSON.parse(fs.readFileSync(path.join(DIST, 'version.json'), 'utf8')).build;
  assert.ok(localBuild, 'dist/version.json has no build id; build the client first');

  const state = { remoteBuild: localBuild };
  const server = serveDist(state);
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    const page = await context.newPage();
    let loads = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) loads += 1;
    });

    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await sleep(500);
    const baseline = loads;
    await page.evaluate(() => {
      window.__stillHere = true;
    });
    const cachesBefore = await page.evaluate(async () => (await caches.keys()).length);
    assert.ok(cachesBefore > 0, 'the service worker should have cached the app');
    console.log(`ok   page up on ${localBuild}, ${cachesBefore} cache(s)`);

    const comeBack = () =>
      page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    await comeBack();
    await sleep(800);
    assert.strictEqual(loads, baseline, 'same build must not reload');
    assert.strictEqual(await page.evaluate(() => window.__stillHere), true);
    console.log('ok   same build on the server: no reload');

    state.remoteBuild = 'a-newer-build';
    await comeBack();
    await page.waitForFunction(() => window.__stillHere !== true, null, { timeout: 5000 });
    await page.waitForLoadState('load');
    await sleep(800);
    assert.strictEqual(loads, baseline + 1, `expected one reload, saw ${loads - baseline}`);
    const mark = await page.evaluate(() => sessionStorage.getItem('coopoly-update-target'));
    assert.strictEqual(mark, 'a-newer-build');
    console.log('ok   newer build on the server: reloaded once');

    // The server still serves the old page (stale edge cache). Coming back again
    // must not reload again.
    await comeBack();
    await sleep(1200);
    assert.strictEqual(loads, baseline + 1, 'the same target must not reload twice');
    console.log('ok   still the old page: no second reload, no loop');
  } finally {
    await browser.close();
    server.close();
  }
}

main().then(
  () => console.log('update check passed'),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
