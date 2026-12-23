// An upstream that answers its headers and then never sends the body. A
// deadline that stops at the headers leaves the caller on undici's ~300s body
// timeout, and several of these callers are shared: the weather fetch behind
// every /now-playing poll, the four cover slots, the single-flight listener
// poll. Each must fail inside its own deadline.
//
// Also pins that an expired forecast is handed out at once while one refresh
// runs behind it, and only for a short grace.
//
// Run: npm test -- stalled-upstream-body

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const dir = createTempDir(join(tmpdir(), 'subwave-stalled-body-'));
process.env.STATE_DIR = dir;

const stalled = await listen((req, res) => {
  res.writeHead(200, { 'content-type': req.url?.includes('getCoverArt') ? 'image/jpeg' : 'application/json' });
  res.write(' ');
});
process.env.ICECAST_STATUS_URL = `${stalled.url}/status-json.xsl`;
process.env.KOKORO_URL = stalled.url;
process.env.KOKORO_REQUEST_TIMEOUT_MS = '400';

const { config } = await import('../src/config.js');
config.navidrome.url = stalled.url;
const settings = await import('../src/settings.js');
await settings.load();
const { getWeather, invalidateWeatherCache } = await import('../src/context.js');
const listeners = await import('../src/broadcast/listeners.js');
const { fetchCover } = await import('../src/music/cover-art.js');
const { coverLimiter, COVER_MAX_IN_FLIGHT } = await import('../src/music/cover-limiter.js');
const kokoro = await import('../src/audio/kokoro.js');

after(async () => {
  stalled.server.closeAllConnections();
  await stalled.close();
  await removeTempDir(dir);
});

const realFetch = globalThis.fetch;

// Referenced, so an unref'd deadline still gets to fire.
async function settlesWithin<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer!: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms);
  });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

test('every shared caller gives up on a stalled body inside its own deadline', { timeout: 30_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) =>
    realFetch(String(input).includes('open-meteo.com') ? `${stalled.url}/weather` : input, init));
  invalidateWeatherCache();

  await Promise.all([
    settlesWithin(12_000, getWeather()).then(w => assert.equal(w.condition, 'unknown', 'weather: 10 s')),
    settlesWithin(5_000, listeners.refresh()).then(() => assert.equal(listeners.getListenerCount(), null, 'listener poll: 3 s')),
    ...Array.from({ length: COVER_MAX_IN_FLIGHT }, (_, i) =>
      assert.rejects(settlesWithin(7_000, fetchCover(`al${i}`, 300)), { name: 'AbortError' }, 'cover: 5 s')),
    assert.rejects(settlesWithin(3_000, kokoro.speak('hello')), { name: 'AbortError' }, 'kokoro render'),
  ]);
  assert.equal(await settlesWithin(500, coverLimiter.run(async () => 'free')), 'free', 'the stalled covers gave their slots back');
});

test('an expired forecast is served while one refresh runs behind it, for a short grace', async (t) => {
  invalidateWeatherCache();
  let fetches = 0;
  let temp = 12;
  let held: Promise<void> | null = null;
  t.mock.method(globalThis, 'fetch', async () => {
    fetches++;
    const answer = temp;
    await held;
    return new Response(JSON.stringify({ current: { temperature_2m: answer, weather_code: 0, is_day: 1 } }));
  });
  const start = Date.now();
  const clock = t.mock.method(Date, 'now', () => start);
  assert.equal((await getWeather()).temp, 12);

  let release!: () => void;
  held = new Promise<void>(resolve => { release = resolve; });
  temp = 15;
  clock.mock.mockImplementation(() => start + 31 * 60_000);
  const polls = await settlesWithin(1_000, Promise.all([getWeather(), getWeather(), getWeather()]));
  assert.ok(polls.every(w => w.temp === 12), 'nobody waits on the refresh');
  assert.equal(fetches, 2, 'and the polls share one');
  release();
  held = null;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await getWeather()).temp, 15, 'the next poll reads what it brought back');

  // A refresh overtaken by an invalidation doesn't write its answer back.
  held = new Promise<void>(resolve => { release = resolve; });
  clock.mock.mockImplementation(() => start + 62 * 60_000);
  assert.equal((await getWeather()).temp, 15);
  invalidateWeatherCache();
  release();
  held = null;
  await new Promise(resolve => setImmediate(resolve));
  temp = 17;
  assert.equal((await getWeather()).temp, 17, 'asked again, not handed the overtaken answer');

  temp = 20;
  clock.mock.mockImplementation(() => start + 62 * 60_000 + 41 * 60_000);
  assert.equal((await getWeather()).temp, 20, 'past the grace a caller waits for a fresh reading');
});
