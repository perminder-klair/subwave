// The coast's show-genre source, through the REAL auto.m3u writer (the
// explicit-coast harness: refreshAutoPlaylist against a stubbed Navidrome and a
// fake mixer). A show that pins several genres fetches each one separately, and
// a fetch that fails loses only what it would have brought, as the pool
// picker's twin does (music/picker.ts): one bad genre used to empty the whole
// source, which is the coast's only in-genre contributor. The refresh still
// says so, once.
// Run: `npm test -- coast-genre-fetch`.

import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-coast-genre-'));
process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = 'http://coast-genre.invalid';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
const mixer = createServer(socket => socket.once('data', () => socket.end('OK\nEND\n')));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
process.env.LIQUIDSOAP_PORT = String((mixer.address() as { port: number }).port);

const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const { queue } = await import('../src/broadcast/queue.js');
const { refreshAutoPlaylist } = await import('../src/broadcast/scheduler.js');

type Song = { id: string; title: string; artist: string; duration: number; genre: string; genres: Array<{ name: string }> };
let seq = 0;
const track = (id: string, genre: string): Song => ({
  id, title: id, artist: `Act ${++seq}`, duration: 240, genre, genres: [{ name: genre }],
});
const SOUL_RANDOM = [track('soul-r1', 'Soul'), track('soul-r2', 'Soul')];
const SOUL_SET = [track('soul-s1', 'Soul'), track('soul-s2', 'Soul')];
const JAZZ_RANDOM = [track('jazz-r1', 'Jazz')];
const JAZZ_SET = [track('jazz-s1', 'Jazz')];

// Genres whose fetches fail, as a Navidrome answering with an error does.
let failing = new Set<string>();

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  if (url.hostname === 'api.open-meteo.com') return Response.json({ current: { temperature_2m: 15, weather_code: 0, is_day: 1 } });
  assert.equal(url.hostname, 'coast-genre.invalid', 'no live service calls');
  const endpoint = url.pathname.split('/').at(-1);
  const genre = url.searchParams.get('genre');
  if (genre && failing.has(genre) && (endpoint === 'getRandomSongs' || endpoint === 'getSongsByGenre')) {
    return Response.json({ 'subsonic-response': { status: 'failed', version: '1.16.1', error: { code: 0, message: `${genre} index busy` } } });
  }
  const data = endpoint === 'getRandomSongs'
    ? { randomSongs: { song: genre === 'Soul' ? SOUL_RANDOM : genre === 'Jazz' ? JAZZ_RANDOM : [] } }
    : endpoint === 'getSongsByGenre' ? { songsByGenre: { song: genre === 'Soul' ? SOUL_SET : genre === 'Jazz' ? JAZZ_SET : [] } }
      : endpoint === 'getGenres' ? { genres: { genre: [{ value: 'Soul', songCount: 2 }, { value: 'Jazz', songCount: 1 }] } }
        : endpoint === 'getAlbumList2' ? { albumList2: { album: [] } }
          : endpoint === 'getStarred2' ? { starred2: { song: [] } }
            : endpoint === 'getPlaylists' ? { playlists: { playlist: [] } } : {};
  return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } });
}) as typeof fetch;

after(async () => {
  globalThis.fetch = realFetch;
  library.shutdown();
  await new Promise<void>(resolve => mixer.close(() => resolve()));
  await removeTempDir(root);
});

await settings.load();
await library.load();

const coastIds = () => readFileSync(join(root, 'auto.m3u'), 'utf8').split('\n')
  .filter(line => line.includes('subsonic_id='))
  .map(line => line.match(/subsonic_id="([^"]+)"/)![1]);
const failureLines = () => queue.djLog
  .map((e: { message: string }) => e.message)
  .filter(l => /Show-genre fetch failed/.test(l));

// The settings save starts a refresh of its own; let it land first, so the
// lines read are this build's.
async function build() {
  await refreshAutoPlaylist();
  queue.djLog = [];
  await refreshAutoPlaylist();
}

beforeEach(async () => {
  failing = new Set();
  queue.djLog = [];
  writeFileSync(join(root, 'auto.m3u'), '#EXTM3U');
  const now = Date.now();
  await settings.update({
    shows: [{ id: 's_two', name: 'Soul and Jazz', personaId: settings.get().personas[0].id, genres: ['Soul', 'Jazz'] }],
    scheduleOverride: { showId: 's_two', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  } as never);
});

test('with every fetch answering, the coast holds both genres and says nothing failed', async () => {
  await build();
  assert.deepEqual(coastIds().sort(), ['jazz-r1', 'jazz-s1', 'soul-r1', 'soul-r2', 'soul-s1', 'soul-s2']);
  assert.deepEqual(failureLines(), []);
});

test('a genre whose fetches fail loses only its own tracks, and the refresh says so once', async () => {
  failing = new Set(['Jazz']);
  await build();
  assert.deepEqual(coastIds().sort(), ['soul-r1', 'soul-r2', 'soul-s1', 'soul-s2']);
  const lines = failureLines();
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.match(lines[0], /Jazz index busy/);
});
