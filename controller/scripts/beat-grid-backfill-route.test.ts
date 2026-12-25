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

// Stem mixes hold Stem Beats out for now (settings/stem-mixes.ts); its cue
// preparation is still here, so the tests set its own switches.
async function stemMixes(on: boolean) {
  const { updateReplacedStems } = await import('./test-utils/legacy-stems.js');
  await updateReplacedStems({ transitions: { stemsStyle: 'new-style', newStyleStemBlends: on, newStyleStemBeats: on } });
}

test('with Stem Beats on, a bulk scan walks the library instead of an empty selection', async () => {
  await stemMixes(true);
  const started = await post('/library/beat-grids/backfill', { limit: 0, refresh: false });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.job.kind, 'beat-grid');
  const job = await counted();
  assert.equal(job.kind, 'beat-grid');
  assert.equal(job.total, 2, 'both library tracks are in the scan');
});

test('with Stem Beats off, a bulk scan starts instead of a misleading 409', async () => {
  await stemMixes(false);
  const started = await post('/library/beat-grids/backfill', { limit: 0, refresh: false });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.job.kind, 'beat-grid');
  assert.equal((await counted()).total, 2);
});

test('an explicit selection is still a selected scan', async () => {
  await stemMixes(true);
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
