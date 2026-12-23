// `POST /library/beat-grids/backfill` with no `trackIds` is a bulk scan: the
// Library's "Prepare beat grids" button sends only `limit` and `refresh`. The
// route used to turn the missing list into `[]`, and `startBeatGridBackfill`
// reads any array as a selection, so the scan became a selected scan of
// nothing: with Stem Beats on it finished at once with zero tracks
// (`stem-beats-selection`, total 0), and with Stem Beats off it was refused
// with a 409 that said maintenance was already running. Pinned here at the
// route, because the worker's own tests call `startBeatGridBackfill` directly
// and cannot see what the route hands it.
//
// Run: npm test -- beat-grid-backfill-route

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, afterEach } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { failingMusicServer, listen } from './test-utils/http.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { encodeWholeBeatGrid } from '../src/music/beat-grid-codec.js';
import { beatThisModelSha256 } from '../src/schemas/beat-grid.js';

const root = createTempDir(join(tmpdir(), 'subwave-beat-grid-backfill-route-'));
process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
process.env.ADMIN_USER = 'test';
process.env.ADMIN_PASS = 'test';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';
// No analyzer: the scan's per-track work fails at once, never a real worker.
const analyzer = await listen((_req, res) => { res.writeHead(503); res.end(); });
analyzer.server.unref();
process.env.ANALYZE_URL = analyzer.url;
process.env.ANALYZE_PYTHON = '';

const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const settings = await import('../src/settings.js');
const { router: maintenanceRoutes } = await import('../src/routes/library/maintenance.js');

const app = express();
app.use(express.json());
app.use(maintenanceRoutes);
const http = await listen(app);

await settings.load();
await library.load();
await settings.update({ audio: { wholeTrackBeatGrids: true } });
db.upsertTrackMeta('one', { title: 'One', artist: 'A', album: 'X', genres: ['House'] });
db.upsertTrackMeta('two', { title: 'Two', artist: 'B', album: 'Y', genres: ['House'] });

const auth = { authorization: `Basic ${Buffer.from('test:test').toString('base64')}` };

async function post(path: string, body?: object) {
  const response = await fetch(`${http.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(10_000),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}

async function status() {
  const response = await fetch(`${http.url}/library/beat-grids`, { headers: auth, signal: AbortSignal.timeout(10_000) });
  return await response.json() as Record<string, any>;
}

// The scan has counted the library once `total` is set or the job has ended.
async function counted() {
  for (let i = 0; i < 200; i++) {
    const job = (await status()).job;
    if (job && (job.total > 0 || job.status !== 'running')) return job;
    await delay(25);
  }
  throw new Error('the scan never counted the library');
}

afterEach(async () => {
  await post('/library/beat-grids/cancel');
  for (let i = 0; i < 400; i++) {
    const job = (await status()).job;
    if (!job || (job.status !== 'running' && job.status !== 'cancelling')) return;
    await delay(25);
  }
  throw new Error('the scan did not stop');
});

after(async () => {
  db.close();
  http.server.closeAllConnections();
  await http.close();
  await removeTempDir(root);
});

async function newStyleStemBeats(on: boolean) {
  await settings.update({ transitions: { stemsEnabled: true, stemsStyle: 'new-style', newStyleStemBeats: on } });
}

test('with Stem Beats on, a bulk scan walks the library instead of an empty selection', async () => {
  await newStyleStemBeats(true);
  const started = await post('/library/beat-grids/backfill', { limit: 0, refresh: false });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.job.kind, 'beat-grid');
  const job = await counted();
  assert.equal(job.kind, 'beat-grid');
  assert.equal(job.total, 2, 'both library tracks are in the scan');
});

test('with Stem Beats off, a bulk scan starts instead of a misleading 409', async () => {
  await newStyleStemBeats(false);
  const started = await post('/library/beat-grids/backfill', { limit: 0, refresh: false });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.job.kind, 'beat-grid');
  assert.equal((await counted()).total, 2);
});

test('an explicit selection is still a selected scan', async () => {
  await newStyleStemBeats(true);
  const started = await post('/library/beat-grids/backfill', { limit: 0, refresh: false, trackIds: ['one'] });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.job.kind, 'stem-beats-selection');
  assert.equal((await counted()).total, 1);
});

test('the retagged refresh still refuses when nothing is due', async () => {
  const refused = await post('/library/beat-grids/backfill', { limit: 0, refresh: true, retaggedOnly: true, refreshCues: true });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /No retagged tracks/);
});

test('the bar-line run takes a list of tracks, and nothing else beside it', async () => {
  // Two grids that want their drop: downbeats split between beat 1 and beat 3.
  const beatsMs = Array.from({ length: 256 }, (_, i) => i * 500);
  const downbeatsMs = Array.from({ length: 64 }, (_, j) => (j * 4 + (j % 8 < 5 ? 0 : 2)) * 500);
  for (const id of ['one', 'two']) {
    db.requireDb().prepare('UPDATE tracks SET bpm = 120, file_size = 123 WHERE id = ?').run(id);
    const { blob, encoding } = encodeWholeBeatGrid({
      status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0', modelSha256: beatThisModelSha256.small0[0],
      preprocessingVersion: 1, durationMs: 128_000, beatsMs, downbeatsMs, source: { sha256: 'a'.repeat(64), bytes: 123, complete: true },
    });
    db.requireDb().prepare(`INSERT INTO whole_track_beat_grids
      (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes) VALUES (?, ?, '{}', ?, ?, 'ready', 123)`)
      .run(id, `rev-${id}`, blob, encoding);
  }
  const started = await post('/library/beat-grids/backfill', { halfBarDropsOnly: true, trackIds: ['one'] });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.job.kind, 'half-bar-drops');
  assert.equal((await counted()).total, 1, 'the listed track alone');
  const refused = await post('/library/beat-grids/backfill', { halfBarDropsOnly: true, trackIds: ['one'], refresh: true });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /only a limit or a list of tracks/);
});
