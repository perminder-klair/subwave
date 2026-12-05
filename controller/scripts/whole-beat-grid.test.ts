import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, unlink } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { downbeatCrossSeconds, gridChopTiming, gridEarlyExitSec, gridLoopTiming, gridWashoutTiming } from '../src/music/mix.js';
import type { QueueItem } from '../src/broadcast/queue.js';

const state = createTempDir(join(tmpdir(), 'subwave-beat-grid-'));
process.env.STATE_DIR = state;
process.env.NAVIDROME_URL = 'http://127.0.0.1:1';
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';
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
const { cachedWholeBeatGrid, prepareWholeBeatGrid } = await import('../src/music/whole-beat-grid.js');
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

const beatsMs = Array.from({ length: 242 }, (_, i) => 250 + i * 500);
const playbackGrid = {
  status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
  modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
  preprocessingVersion: 1, durationMs: 120850, source: fingerprint('d'),
  beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
};

test('the pair alignment uses source time across trims and keeps the existing bounds', () => {
  const opts = { crossSec: 9, maxSec: 10, nextIntroMs: 9500 };
  assert.equal(downbeatCrossSeconds(playbackGrid, opts), 8.6);
  assert.equal(downbeatCrossSeconds(playbackGrid, { ...opts, cueInSec: 4, cueOutSec: 118.85 }), 8.6);
  assert.equal(downbeatCrossSeconds(playbackGrid, { ...opts, nextIntroMs: 8500 }), null);
  assert.equal(downbeatCrossSeconds(playbackGrid, { ...opts, maxSec: 8.5 }), null);
  assert.equal(downbeatCrossSeconds(playbackGrid, { ...opts, crossSec: 6.1, cueOutSec: 120.15 }), null);
  assert.equal(downbeatCrossSeconds(playbackGrid, { ...opts, cueOutSec: 121 }), null);
  assert.equal(downbeatCrossSeconds(playbackGrid, { ...opts, cueInSec: 112 }), null);
  const irregular = { ...playbackGrid, beatsMs: beatsMs.filter(ms => ms !== 112750) };
  assert.equal(downbeatCrossSeconds(irregular, opts), null);
  assert.equal(downbeatCrossSeconds({ ...playbackGrid, downbeatsMs: [110250] }, opts), null);
});

test('a measured loop captures one bar and a chop keeps the outgoing phase across trims', () => {
  const trimmed = { crossSec: 9, cueInSec: 4, cueOutSec: 118.85, maxSec: 10 };
  assert.deepEqual(gridLoopTiming(playbackGrid, trimmed), { seconds: 8.6, barSec: 2 });
  assert.equal(gridLoopTiming(playbackGrid, { ...trimmed, crossSec: 8 }), null);
  assert.equal(gridLoopTiming(playbackGrid, { ...trimmed, maxSec: 8 }), null);
  assert.deepEqual(gridChopTiming(playbackGrid, trimmed), { seconds: 9, periodSec: 0.5, beatBeforeEndSec: 8.6 });
  assert.deepEqual(gridWashoutTiming(playbackGrid, trimmed), { seconds: 9, delaySec: 0.375 });
  const gap = { ...playbackGrid, beatsMs: beatsMs.filter(ms => ms !== 112750) };
  assert.equal(gridChopTiming(gap, trimmed), null);
  assert.equal(gridWashoutTiming(gap, trimmed), null);
  assert.equal(gridChopTiming(playbackGrid, { ...trimmed, cueOutSec: 121 }), null);
});

test('early exits only move earlier within source coverage and the playable floor', () => {
  assert.equal(gridEarlyExitSec(playbackGrid, 112.7, 4, 90), 112.25);
  assert.equal(gridEarlyExitSec(playbackGrid, 112.25, 4, 90), null);
  assert.equal(gridEarlyExitSec(playbackGrid, 112.7, 25, 90), null);
  assert.equal(gridEarlyExitSec(playbackGrid, 112.8, 4, 90), null);
  assert.equal(gridEarlyExitSec(playbackGrid, 121, 4, 90), null);
});

test('a normal queue handoff sends a conditional grid proposal with the legacy duration intact', async () => {
  const settings = await import('../src/settings.js');
  const { config } = await import('../src/config.js');
  const { queue } = await import('../src/broadcast/queue.js');
  await settings.load();
  await settings.update({
    personas: settings.get().personas.map((person, i) => i ? person : { ...person, djMode: true }),
    crossfadeDuration: 9,
    transitions: { pairDrain: true, effects: { loop: true, chop: true, washout: true } },
  });
  const id = 'grid-playback';
  db.upsertTrackMeta(id, { ...file, filePath: 'Fixture/Fixture/Fixture.flac' });
  db.requireDb().prepare('INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)')
    .run(id, 'fixture', JSON.stringify(playbackGrid));
  const pick = (track: QueueItem['track']): QueueItem => ({ track, queuedAt: new Date().toISOString(), sent: false });
  queue.current = { ...pick({ id: 'on-air', duration: 300 }), startedAt: new Date().toISOString(), sent: true };
  const handoff = async (entry: Partial<QueueItem['track']> = {}, expectedCross = 9, exit: Partial<QueueItem['track']> = {}) => {
    queue.upcoming = [
      pick({ id, title: 'Outgoing', artist: 'Fixture', bpm: 120, musicalKey: '8A', duration: 121, replayGain: { trackGain: 0 }, ...exit }),
      pick({ id: 'successor', title: 'Incoming', artist: 'Other', bpm: 86, musicalKey: '2B', duration: 200, ...entry }),
    ];
    await queue.drainToLiquidsoap();
    const uri = await readFile(config.liquidsoap.queueFile, 'utf8');
    await unlink(config.liquidsoap.queueFile);
    assert.ok(uri.includes(`liq_cross_duration="${expectedCross}"`));
    return uri;
  };
  try {
    process.env.ANALYZE_DOWNBEATS = 'beat-this';
    assert.deepEqual(cachedWholeBeatGrid(id), playbackGrid);
    const verified = await handoff();
    const probe = verified.match(/subwave_grid_probe="([a-f0-9]{16})"/)?.[1];
    assert.ok(probe);
    assert.ok(verified.endsWith(`#subwave_probe=${probe}&subwave_grid=${'d'.repeat(64)}:123:8.600`));
    assert.match(await handoff({ chop: true }), /:9\.000:chop:0\.500000:8\.600$/);
    assert.match(await handoff({}, 9, { loop: true }), /:8\.600:loop:2\.000$/);
    assert.match(await handoff({}, 9, { washout: true }), /:9\.000:washout:0\.375000$/);
    assert.doesNotMatch(await handoff({ introMs: 8500 }, 8.5), /subwave_grid/);
    const shiftedBeats = playbackGrid.beatsMs.slice(0, -1).map(ms => ms + 500);
    db.requireDb().prepare('UPDATE whole_track_beat_grids SET grid_json = ? WHERE track_id = ?').run(
      JSON.stringify({ ...playbackGrid, beatsMs: shiftedBeats, downbeatsMs: shiftedBeats.filter((_, i) => i % 4 === 0) }), id);
    await settings.update({ maxTrackSeconds: 113, maxTrackLengthMode: 'cut' });
    const capped = await handoff();
    assert.match(capped, /liq_washout="true"/);
    assert.match(capped, /liq_cue_out="113"/);
    assert.match(capped, /:112\.750:exit:113$/);
    assert.equal(queue.upcoming[0].cueOutSec, 112.75);
    assert.equal(queue.upcoming[0].gridExitBaselineSec, 113);
    await settings.update({ maxTrackSeconds: 0 });
    const resolveBoundaryCut = queue.resolveBoundaryCut;
    queue.resolveBoundaryCut = () => ({ cueOutSec: 113, overshootSec: 8 });
    try {
      const boundary = await handoff({}, 9, { loop: true });
      assert.match(boundary, /liq_show_fade="true"/);
      assert.doesNotMatch(boundary, /liq_loop|liq_washout/);
      assert.match(boundary, /liq_cue_out="113"/);
      assert.match(boundary, /:112\.750:exit:113$/);
    } finally {
      queue.resolveBoundaryCut = resolveBoundaryCut;
    }
    delete process.env.ANALYZE_DOWNBEATS;
    assert.equal(cachedWholeBeatGrid(id), null);
    assert.doesNotMatch(await handoff(), /subwave_grid/);
    process.env.ANALYZE_DOWNBEATS = 'beat-this';
    db.clearTrackAudio(id);
    assert.equal(cachedWholeBeatGrid(id), null);
    assert.doesNotMatch(await handoff(), /subwave_grid/);
  } finally {
    queue.current = null;
    queue.upcoming = [];
    if (queue._persistTimer) clearTimeout(queue._persistTimer);
    if (queue._recentPlaysTimer) clearTimeout(queue._recentPlaysTimer);
  }
});
