import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-beat-grid-'));
process.env.STATE_DIR = state;
process.env.NAVIDROME_URL = 'http://127.0.0.1:1';
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';
delete process.env.ANALYZE_DOWNBEATS;

const fingerprint = (hex: string) => ({ sha256: hex.repeat(64), bytes: 123, complete: true });
let current = fingerprint('a');
let changedDuringMeasurement = false;
let malformed = false;
let sparse = false;
let missingModel = false;
let measured = 0;
const sidecar = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const send = (value: object) => res.end(JSON.stringify(value));
  if (req.url === '/health') return send({ ok: true, engines: ['analyze'] });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  const facet = payload.facets[0];
  const answer = (data: object) => send({ ok: true, facets: { [facet]: { status: 'ok', data } } });
  if (facet === 'beat_grid_source' || payload.beat_grid_source?.sha256 === current.sha256) {
    return answer({ beat_grid_source: current });
  }
  if (missingModel) return send({ ok: true, facets: { [facet]: { status: 'unavailable', reason: 'Beat This small0 model unavailable' } } });
  measured++;
  const source = current;
  if (changedDuringMeasurement) current = fingerprint('c');
  return answer({ whole_beat_grid: {
    status: sparse ? 'sparse' : 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
    modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
    preprocessingVersion: 1, durationMs: 2000, source,
    beatsMs: sparse ? [0] : [0, 500, 1000, 1500], downbeatsMs: sparse ? [] : malformed ? [0, 1001] : [0, 1000],
  } });
});
await new Promise<void>(resolve => sidecar.listen(0, '127.0.0.1', resolve));
process.env.ANALYZE_URL = `http://127.0.0.1:${(sidecar.address() as AddressInfo).port}`;

const db = await import('../src/music/library-db.js');
const { canonicalId } = await import('../src/music/id-canonical.js');
const { prepareWholeBeatGrid } = await import('../src/music/whole-beat-grid.js');
await db.open({ embeddingDim: 8 });
const file = { title: 'Fixture', artist: 'Fixture', fileSize: 123 };
const legacy = '1'.repeat(32);
db.upsertTrackMeta(legacy, file);

test.after(async () => {
  db.close();
  sidecar.closeAllConnections();
  await new Promise<void>(resolve => sidecar.close(() => resolve()));
  await removeTempDir(state);
});

test('whole-track preparation respects the opt-in and persists only verified recordings', async () => {
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'unavailable');
  assert.equal(measured, 0);
  process.env.ANALYZE_DOWNBEATS = 'beat-this';

  const first = await prepareWholeBeatGrid(legacy);
  assert.equal(first.outcome, 'measured');
  delete process.env.ANALYZE_DOWNBEATS;
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'unavailable');
  db.close();
  await db.open({ embeddingDim: 8 });
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  assert.deepEqual(await prepareWholeBeatGrid(legacy), { ...first, outcome: 'reused' });
  assert.equal(measured, 1);

  current = fingerprint('b'); // Different bytes at the same size and track ID.
  changedDuringMeasurement = true;
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'conflict');
  changedDuringMeasurement = false;
  malformed = true;
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'failed');
  malformed = false;
  assert.match(String(db.requireDb().prepare('SELECT grid_json FROM whole_track_beat_grids').pluck().get()), /a{64}/);

  missingModel = true;
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'unavailable');
  missingModel = false;
  sparse = true;
  const result = await prepareWholeBeatGrid(legacy);
  assert.equal(result.outcome, 'measured');
  assert.ok('grid' in result);
  assert.equal(result.grid.status, 'sparse');
  const canonical = canonicalId(legacy);
  db.upsertTrackMeta(canonical, file);
  assert.equal(db.adoptRotatedIds(new Set([canonical])).map.get(legacy), canonical);
  assert.deepEqual(await prepareWholeBeatGrid(canonical), { ...result, outcome: 'reused' });
  db.clearTrackAudio(canonical);
  assert.equal(db.requireDb().prepare('SELECT count(*) FROM whole_track_beat_grids').pluck().get(), 0);
});
