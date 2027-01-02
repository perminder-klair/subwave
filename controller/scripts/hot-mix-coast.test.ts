// A DJ Hot Mix show's auto.m3u coast through the REAL writer, read back from
// the file it writes: refreshAutoPlaylist against a stubbed Navidrome and a
// fake mixer that built the Hot Mix safe transition. The coast is the last
// dead-air guard behind both pick paths, so it ignores the tempo window: every
// track it would write for any show is written, whatever its tempo. And since
// the controller plans no beat-matched seam out of a coast track, each one
// carries the safe transition's stamps, timed from the grid Hot Mix trusts.
// Run: npm test -- hot-mix-coast

import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-coast-'));
process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = 'http://hot-mix-coast.invalid';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
// A mixer with the Hot Mix blocks built: `true` to each capability probe (a
// mixer without them is liquidsoap-control.ts's own test, hotmix-capability).
const mixer = createServer(socket => socket.once('data', data => {
  socket.end(data.toString().trim().startsWith('hotmix_') ? 'true\nEND\n' : 'OK\nEND\n');
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
process.env.LIQUIDSOAP_PORT = String((mixer.address() as { port: number }).port);

const settings = await import('../src/settings.js');
const { updateWithHotMix } = await import('./test-utils/hot-mix-show.js');
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const { queue } = await import('../src/broadcast/queue.js');
const { refreshAutoPlaylist } = await import('../src/broadcast/scheduler.js');
const { clearPlaylistCache } = await import('../src/music/show-playlist.js');

type Song = { id: string; title: string; artist: string; duration: number; genre: string; genres: Array<{ name: string }>; bpm?: number };
let seq = 0;
const song = (id: string, bpm?: number): Song => ({
  id, title: id, artist: `Act ${++seq}`, duration: 300, genre: 'House', genres: [{ name: 'House' }],
  ...(bpm === undefined ? {} : { bpm }),
});
let random: Song[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  if (url.hostname === 'api.open-meteo.com') return Response.json({ current: { temperature_2m: 15, weather_code: 0, is_day: 1 } });
  assert.equal(url.hostname, 'hot-mix-coast.invalid', 'no live service calls');
  const endpoint = url.pathname.split('/').at(-1);
  const data = endpoint === 'getRandomSongs' ? { randomSongs: { song: random } }
    : endpoint === 'getSongsByGenre' ? { songsByGenre: { song: random } }
      : endpoint === 'getGenres' ? { genres: { genre: [{ value: 'House', songCount: 10 }] } }
        : endpoint === 'getAlbumList2' ? { albumList2: { album: [] } }
          : endpoint === 'getStarred2' ? { starred2: { song: [] } } : {};
  return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } });
}) as typeof fetch;

after(async () => {
  globalThis.fetch = realFetch;
  library.shutdown();
  await new Promise<void>(resolve => mixer.close(() => resolve()));
  await removeTempDir(root);
});

await settings.load();
await settings.update({ audio: { wholeTrackBeatGrids: true } } as never);
await library.load();

// A stored whole-track grid at `bpm` over 300 s, a downbeat every fourth beat.
function storedGrid(bpm: number) {
  const beatsMs: number[] = [];
  for (let t = 200; t < 299_999; t += 60_000 / bpm) beatsMs.push(Math.round(t));
  return {
    status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
    modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
    preprocessingVersion: 1, durationMs: 300_000, source: { sha256: 'd'.repeat(64), bytes: 123, complete: true },
    beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
  };
}
let revision = 0;
function measure(id: string, stored: number, grid?: number) {
  db.upsertTrackMeta(id, { title: id, artist: `Act ${id}`, album: 'Album', duration: 300, fileSize: 123 } as never);
  db.upsertTrackAnalysis(id, { bpm: stored, musicalKey: '8A', loudnessLufs: -9, source: 'full' } as never);
  if (grid != null) {
    db.requireDb().prepare('INSERT OR REPLACE INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)')
      .run(id, `r${++revision}`, JSON.stringify(storedGrid(grid)));
  }
}
measure('on-curve', 124, 124);
measure('far', 170, 170);
measure('estimate-only', 99.38);

const coastLines = () => readFileSync(join(root, 'auto.m3u'), 'utf8').split('\n').filter(line => line.includes('subsonic_id='));
const idOf = (line: string) => line.match(/subsonic_id="([^"]+)"/)![1];
const safeBarOf = (line: string) => Number(line.match(/liq_safe_out="([^"]+)"/)?.[1] ?? NaN);

async function onAir(show: Record<string, unknown>) {
  const now = Date.now();
  await updateWithHotMix({
    shows: [{ id: 's_mix', name: 'Night Mix', personaId: settings.get().personas[0].id, ...show }],
    scheduleOverride: { showId: 's_mix', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  } as never);
  clearPlaylistCache();
}

// The settings save behind onAir starts a refresh of its own, over whatever
// fixtures were set by then. Let it land, so the file read is this build's.
async function build() {
  await refreshAutoPlaylist();
  await refreshAutoPlaylist();
}

beforeEach(() => {
  random = [song('on-curve', 124), song('far', 170), song('estimate-only', 99.38), song('unknown')];
  queue.djLog = [];
  writeFileSync(join(root, 'auto.m3u'), '#EXTM3U');
});

const CURVED = { hotMix: { enabled: true, maxStepPct: 3, curve: [{ at: 0, bpm: 124 }] } };

test('the coast ignores the tempo window: every track is written, whatever its tempo', async () => {
  await onAir(CURVED);
  await build();
  assert.deepEqual(coastLines().map(idOf).sort(), ['estimate-only', 'far', 'on-curve', 'unknown']);
});

test('each coast track carries the safe transition, its bar from the grid Hot Mix trusts', async () => {
  await onAir(CURVED);
  await build();
  const lines = new Map(coastLines().map(l => [idOf(l), l]));
  // 124 BPM on a trusted grid: a bar of four beats.
  assert.ok(Math.abs(safeBarOf(lines.get('on-curve')!) - (4 * 60) / 124) < 0.01, lines.get('on-curve'));
  // Every entry is stamped, a track with no trusted grid included (its bar
  // from its own tempo, folded into one bar, or the fallback bar).
  for (const [id, line] of lines) assert.ok(safeBarOf(line) > 0, `${id}: ${line}`);
  for (const line of lines.values()) assert.match(line, /liq_safe_lead="/);
});

test('a coast track whose bar line is held is cut on its fitted line, one held tempo on none', async () => {
  const g = JSON.parse(readFileSync(new URL('./fixtures/held-bar-grids.json', import.meta.url), 'utf8')).held127;
  measure('held', g.headBpm);
  db.requireDb().prepare(`INSERT OR REPLACE INTO whole_track_beat_grids (track_id, revision, grid_json, grid_blob, encoding_version) VALUES ('held', 'held', '{}', ?, ?)`)
    .run(Buffer.from(g.blob, 'base64'), g.encoding);
  measure('fast', 115, 230);
  random = [song('held', g.headBpm), song('fast', 115)];
  await onAir(CURVED);
  await build();
  const lines = new Map(coastLines().map(l => [idOf(l), l]));
  const cueOut = (id: string) => Number(lines.get(id)!.match(/liq_cue_out="([^"]+)"/)?.[1] ?? NaN);
  const bar = 4 * 0.472435;
  const bars = (cueOut('held') - 1.904) / bar;
  assert.ok(Math.abs(bars - Math.round(bars)) < 1e-3, `${bars} bars from the fitted line: ${lines.get('held')}`);
  assert.ok(300 - cueOut('held') < bar, 'the last line that leaves a bar');
  assert.ok(Math.abs(safeBarOf(lines.get('fast')!) - 240 / 115) < 1e-3, 'a held tempo: the track\'s own');
});

test('a show without Hot Mix writes its coast with no safe stamps', async () => {
  await onAir({});
  await build();
  const lines = coastLines();
  assert.equal(lines.length, 4);
  assert.ok(lines.every(l => !l.includes('liq_safe_out')), lines.join('\n'));
});
