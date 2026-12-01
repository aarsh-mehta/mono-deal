'use strict';

// Check that a deployed address really works, end to end:
//   1. /health answers {"status":"ok"} (waits up to 90 s: a sleeping free host takes a minute to wake)
//   2. /version.json, if the address serves one, names a build
//   3. a room can be created over /api
//   4. over the WebSocket: join, add a bot, start, end the turn, and the bot takes its turn
//
//   node scripts/check-live.cjs https://example.com
//   NODE_USE_ENV_PROXY=1 node scripts/check-live.cjs https://example.com   # behind a proxy
//
// Exits 1 with the failing step named.

const base = (process.argv[2] || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(base)) {
  console.error('usage: node scripts/check-live.cjs <https://address>');
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HEALTH_WAIT_MS = Number(process.env.CHECK_LIVE_HEALTH_WAIT_MS || 90000);
const BOT_WAIT_MS = 15000;

async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` (${note})` : ''}`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

async function waitForHealth() {
  const end = Date.now() + HEALTH_WAIT_MS;
  let last = 'no answer';
  while (Date.now() < end) {
    try {
      const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(8000) });
      const body = await res.json().catch(() => null);
      if (res.ok && body && body.status === 'ok') return `${body.rooms} room(s)`;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err && err.cause && err.cause.code ? err.cause.code : String(err.message || err);
    }
    await sleep(3000);
  }
  throw new Error(`/health did not answer ok within ${HEALTH_WAIT_MS / 1000} s (${last})`);
}

async function checkVersion() {
  const res = await fetch(`${base}/version.json?t=${Date.now()}`).catch(() => null);
  if (!res || !res.ok) return 'none served';
  const body = await res.json().catch(() => null);
  const build = body && body.build;
  if (typeof build !== 'string' || !build) throw new Error('/version.json has no build id');
  return `build ${build}`;
}

async function createRoom() {
  const res = await fetch(`${base}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ settings: { turnTimer: 0 } }),
  });
  if (!res.ok) throw new Error(`POST /api/rooms answered HTTP ${res.status}`);
  const { roomCode } = await res.json();
  if (!roomCode) throw new Error('no room code came back');
  return roomCode;
}

/** Join, add a bot, start, end my turn, and wait for the bot to take one. */
function playBot(roomCode) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`);
    let me = null;
    let started = false;
    let ended = false;
    let botMoved = false;
    const finish = (fn, value) => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already closed
      }
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`the bot did not take its turn within ${BOT_WAIT_MS / 1000} s of the game starting`)),
      BOT_WAIT_MS + 8000,
    );
    const send = (type, payload) => ws.send(JSON.stringify({ type, payload }));

    ws.onerror = () => finish(reject, new Error('the WebSocket could not connect'));
    ws.onclose = () => {
      if (!botMoved) finish(reject, new Error('the WebSocket closed before the bot played'));
    };
    ws.onopen = () => {
      send('JOIN_ROOM', { roomCode, playerName: 'Check' });
      setTimeout(() => send('ADD_BOT'), 700);
      setTimeout(() => send('START_GAME'), 1500);
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'ROOM_JOINED') me = msg.payload.playerId;
      if (msg.type !== 'GAME_STATE_UPDATE' && msg.type !== 'ROOM_JOINED') return;
      const state = msg.payload.state;
      if (state.phase !== 'playing' || !state.turn) return;
      started = true;
      const mine = state.turn.playerId === me;
      if (mine && !ended) {
        ended = true;
        send('END_TURN');
      } else if (!mine && ended && (state.turn.cardsPlayed || 0) >= 1) {
        botMoved = true;
        finish(resolve, 'the bot played');
      } else if (mine && ended && started) {
        // The turn came back to me: the bot has played and passed.
        botMoved = true;
        finish(resolve, 'the bot played and passed the turn back');
      }
    };
  });
}

(async () => {
  await step('health', waitForHealth);
  await step('version', checkVersion);
  const roomCode = await (async () => {
    let code;
    await step('create a room', async () => {
      code = await createRoom();
      return `room ${code}`;
    });
    return code;
  })();
  await step('play a game against a bot over the WebSocket', () => playBot(roomCode));
  console.log('check-live: all steps passed');
})();
