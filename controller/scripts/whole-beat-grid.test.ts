import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { failingMusicServer } from './test-utils/http.js';
import { decodeWholeBeatGrid } from '../src/music/beat-grid-codec.js';
import { downbeatCrossSeconds, gridChopTiming, gridEarlyExitSec, gridLoopTiming, gridWashoutTiming } from '../src/music/mix.js';
import { beatThisModelSha256, wholeTrackBeatGridSchema } from '../src/schemas/beat-grid.js';
import type { QueueItem } from '../src/broadcast/queue.js';

// Imported late: settings binds its paths to STATE_DIR when it loads.
const updateSettings: typeof import('../src/settings.js').update =
  async patch => (await import('../src/settings.js')).update(patch);

const state = createTempDir(join(tmpdir(), 'subwave-beat-grid-'));
process.env.STATE_DIR = state;
// It answers every call with an error at once (test-utils/http.ts).
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';
delete process.env.ANALYZE_DOWNBEATS;

// Whole-track grids are the audio.wholeTrackBeatGrids setting alone.
async function wholeTrack(on: boolean) {
  await updateSettings({ audio: { wholeTrackBeatGrids: on } });
}

const fingerprint = (hex: string) => ({ sha256: hex.repeat(64), bytes: 123, complete: true });
let current = fingerprint('a');
let changedDuringMeasurement = false;
let malformed = false;
let sparse = false;
let missingModel = false;
let workerFailed = false;
let cueRequests = 0;
let cueFixture: object | undefined;
let enrichmentCalls = 0;
let enrichmentHandler: (() => Promise<object>) | undefined;
let enrichmentFailure: object | undefined;
let cueStatus: 'unknown' | 'running' | 'completed' = 'unknown';
let cueStatusCalls = 0;
let sourceHandler: (() => Promise<void>) | undefined;
let replaceWhileFittingCues = false;
let measured = 0;
let facetRequests = 0;
let tailRequests: Array<{ tail_vocals?: boolean; tail_window?: { end_ms: number } }> = [];
let tailAnswer: (() => object) | undefined;
let lastGridDevice: string | undefined;
let lastGridOptIn: boolean | undefined;
let lastGridPath: string | undefined;
let lastGridComplete: boolean | undefined;
let measureFixture: (() => Promise<typeof playbackGrid>) | undefined;
const sidecar = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  let receipt: object = {};
  const send = (value: object) => res.end(JSON.stringify({ ...value, ...receipt }));
  if (req.url === '/health') return send({ ok: true, engines: ['analyze'], analyze_stem_beats_enrichment_capable: true,
    cue_enrichment_session: 'a'.repeat(32) });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  if (req.url === '/cue-enrichment/status') {
    cueStatusCalls++;
    return send({ session: payload.session, request: payload.request, state: cueStatus });
  }
  if (payload.cue_session && payload.cue_request) receipt = {
    cue_receipt: { session: payload.cue_session, request: payload.cue_request, state: 'completed' },
  };
  facetRequests++;
  const facet = payload.facets[0];
  if (facet === 'beat_grid') {
    lastGridDevice = payload.beat_grid_device;
    lastGridPath = payload.path;
    lastGridComplete = payload.complete;
  }
  if (facet === 'beat_grid') lastGridOptIn = payload.whole_beat_grid_opt_in;
  const answer = (data: object) => send({ ok: true, facets: { [facet]: { status: 'ok', data } } });
  if (facet === 'stem_beats_cue_enrichment') {
    enrichmentCalls++;
    assert.equal(payload.whole_beat_grid_opt_in, true);
    assert.equal(payload.stem_beats_grid.source.sha256, current.sha256);
    if (enrichmentFailure) {
      if (enrichmentHandler) await enrichmentHandler();
      return send({ ok: true, facets: { [facet]: enrichmentFailure } });
    }
    return enrichmentHandler ? answer({ stem_beats_cues: await enrichmentHandler() })
      : send({ ok: true, facets: { [facet]: { status: 'unavailable' } } });
  }
  if (facet === 'tail') {
    tailRequests.push(payload);
    return tailAnswer ? answer(tailAnswer()) : send({ ok: true, facets: { tail: { status: 'failed', reason: 'fixture' } } });
  }
  if (facet === 'stem_beats_window') {
    const { destination, ...window } = payload.stem_beats_window;
    for (const name of ['drums', 'bass', 'other', 'vocals']) {
      await writeFile(join(destination, `${window.side}-${name}.flac`), 'fixture');
    }
    if (window.originalEdgeSamples) await writeFile(join(destination, 'original-edge.flac'), 'fixture');
    return answer({ stem_beats_window: { ...window, sampleRate: 44100, model: 'htdemucs' } });
  }
  if (facet === 'stem_beats_cues') {
    cueRequests++;
    assert.equal(payload.stem_beats_grid.source.sha256, current.sha256);
    if (replaceWhileFittingCues) current = fingerprint('f');
    if (cueFixture) return answer({ stem_beats_cues: cueFixture });
    return answer({ stem_beats_cues: {
      incoming: [{ sourceSeconds: 0.5, bpm: 120, strength: 1, reason: 'opening', timingSource: 'fitted-grid' }],
      outgoing: [],
    } });
  }
  if (facet === 'beat_grid_source' || payload.beat_grid_source?.sha256 === current.sha256) {
    if (sourceHandler) await sourceHandler();
    return answer({ beat_grid_source: current });
  }
  if (workerFailed) return send({ ok: true, facets: { [facet]: { status: 'failed', reason: 'Beat This downbeats are not a subset of beats' } } });
  if (missingModel) return send({ ok: true, facets: { [facet]: { status: 'unavailable', reason: 'Beat This small0 model unavailable' } } });
  measured++;
  if (measureFixture) return answer({ whole_beat_grid: await measureFixture() });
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
const { cachedWholeBeatGrid, prepareQueuedWholeBeatGrid, prepareStemBeatsCues, prepareWholeBeatGrid } = await import('../src/music/whole-beat-grid.js');
const { compactLegacyWholeBeatGridRows, refreshBeatGridCoverage } = await import('../src/music/beat-grid-coverage.js');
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

test('whole-track grids accept registered final0 exports and reject mismatched pins', () => {
  const grid = {
    status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'final0',
    modelSha256: beatThisModelSha256.final0[0], preprocessingVersion: 1,
    durationMs: 2000, beatsMs: [0, 500, 1000, 1500], downbeatsMs: [0, 1000],
    source: { sha256: 'a'.repeat(64), bytes: 123, complete: true },
  };
  assert.equal(wholeTrackBeatGridSchema.safeParse(grid).success, true);
  // The published release asset is a second final0 file of the same checkpoint.
  assert.equal(beatThisModelSha256.final0.length, 2);
  assert.equal(wholeTrackBeatGridSchema.safeParse({ ...grid, modelSha256: beatThisModelSha256.final0[1] }).success, true);
  assert.equal(wholeTrackBeatGridSchema.safeParse({ ...grid, modelSha256: beatThisModelSha256.small0[0] }).success, false);
  assert.equal(wholeTrackBeatGridSchema.safeParse({ ...grid, modelSha256: 'f'.repeat(64) }).success, false);
});

test('whole-track preparation respects the opt-in and persists only verified recordings', async () => {
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'unavailable');
  await prepareQueuedWholeBeatGrid([{ id: legacy, duration: 120 }]);
  assert.equal(facetRequests, 0);
  // The analyzer's window-grid switch does not turn whole-track grids on.
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'unavailable');
  assert.equal(facetRequests, 0);
  await wholeTrack(true);

  const slot = await import('../src/music/analyzer-job-slot.js');
  assert.equal(slot.claimAnalyzerJob('pick-time-stems'), true);
  try {
    const beforeBusyRequest = facetRequests;
    assert.partialDeepStrictEqual(await prepareWholeBeatGrid(legacy), { outcome: 'conflict', code: 'stems-busy' });
    assert.equal(facetRequests, beforeBusyRequest);
    // The queue asks on every tick. While a mix holds the analyzer it waits
    // without a word, and keeps the next turn for the grid.
    const said: string[] = [];
    await prepareQueuedWholeBeatGrid([{ id: legacy, duration: 120 }], (_, line) => said.push(line));
    assert.deepEqual(said, []);
    assert.equal(facetRequests, beforeBusyRequest);
    assert.equal(slot.analyzerJobWaiting('pick-time-grid'), true);
    slot.cancelAnalyzerJobWait('pick-time-grid');
  } finally {
    slot.releaseAnalyzerJob('pick-time-stems');
  }
  const mount = join(state, 'library-mount');
  await mkdir(mount, { recursive: true });
  await writeFile(join(mount, 'Fixture.flac'), Buffer.alloc(123));
  // The analyzer reads in the controller's container: no mixer proof needed.
  process.env.MUSIC_LIBRARY_PATH = mount;
  db.upsertTrackMeta(legacy, { ...file, filePath: 'Fixture.flac' });
  const beforeMeasurement = facetRequests;
  const first = await prepareWholeBeatGrid(legacy, 'gpu');
  assert.equal(first.outcome, 'measured');
  assert.equal(lastGridDevice, 'gpu');
  assert.equal(lastGridPath, join(mount, 'Fixture.flac'));
  assert.equal(lastGridComplete, true);
  assert.equal(facetRequests, beforeMeasurement + 1);
  delete process.env.MUSIC_LIBRARY_PATH;
  await wholeTrack(false);
  assert.equal((await prepareWholeBeatGrid(legacy)).outcome, 'unavailable');
  db.close();
  await db.open({ embeddingDim: 8 });
  await wholeTrack(true);
  assert.deepEqual(await prepareWholeBeatGrid(legacy), { ...first, outcome: 'reused' });
  assert.equal(measured, 1);
  const record = db.requireDb().prepare(`SELECT grid_json, grid_blob, encoding_version, status, source_bytes,
      model, model_sha256, measured_at FROM whole_track_beat_grids WHERE track_id = ?`).get(legacy) as {
        grid_json: string; grid_blob: Buffer; encoding_version: number; status: string; source_bytes: number;
        model: string; model_sha256: string; measured_at: string;
      };
  assert.equal(record.grid_json, '{}');
  assert.equal(record.encoding_version, 2, 'a new grid is stored in format 2 (beat-grid-codec.ts)');
  assert.equal(record.status, 'ready');
  assert.equal(record.source_bytes, 123);
  assert.equal(record.model, 'small0');
  assert.match(record.model_sha256, /^[a-f0-9]{64}$/);
  assert.ok(record.measured_at);
  assert.equal((decodeWholeBeatGrid(null, record.grid_blob, 2) as { source: { sha256: string } }).source.sha256, 'a'.repeat(64));

  // A legacy row remains readable, then compacts without changing its grid.
  const rowId = db.requireDb().prepare('SELECT rowid FROM tracks WHERE id = ?').pluck().get(legacy) as number;
  db.requireDb().prepare(`UPDATE whole_track_beat_grids SET grid_json = ?, grid_blob = NULL, encoding_version = 0
    WHERE track_id = ?`).run(JSON.stringify(first.grid), legacy);
  assert.deepEqual(cachedWholeBeatGrid(legacy), first.grid);
  compactLegacyWholeBeatGridRows(rowId - 1, rowId);
  const compacted = db.requireDb().prepare('SELECT grid_json, encoding_version FROM whole_track_beat_grids WHERE track_id = ?').get(legacy) as {
    grid_json: string; encoding_version: number;
  };
  assert.deepEqual(compacted, { grid_json: '{}', encoding_version: 2 });
  assert.deepEqual(cachedWholeBeatGrid(legacy), first.grid);

  current = fingerprint('b'); // Different bytes at the same size and track ID.
  changedDuringMeasurement = true;
  const measuredBeforeReplacement = await prepareWholeBeatGrid(legacy);
  assert.equal(measuredBeforeReplacement.outcome, 'measured');
  assert.ok('grid' in measuredBeforeReplacement && measuredBeforeReplacement.grid.source.sha256 === 'b'.repeat(64));
  changedDuringMeasurement = false;
  const measuredAfterReplacement = await prepareWholeBeatGrid(legacy);
  assert.equal(measuredAfterReplacement.outcome, 'measured');
  assert.ok('grid' in measuredAfterReplacement && measuredAfterReplacement.grid.source.sha256 === 'c'.repeat(64));
  malformed = true;
  assert.equal((await prepareWholeBeatGrid(legacy, 'auto', true)).outcome, 'failed');
  malformed = false;
  assert.equal(db.requireDb().prepare('SELECT grid_json FROM whole_track_beat_grids WHERE track_id = ?').pluck().get(legacy), '{}');

  missingModel = true;
  assert.equal((await prepareWholeBeatGrid(legacy, 'auto', true)).outcome, 'unavailable');
  missingModel = false;
  workerFailed = true;
  try {
    assert.deepEqual(await prepareWholeBeatGrid(legacy, 'auto', true), {
      outcome: 'failed',
      reason: 'The analyzer could not measure a whole-track beat grid (Beat This downbeats are not a subset of beats).',
    }, 'the worker\'s own reason says why');
  } finally {
    workerFailed = false;
  }
  sparse = true;
  const result = await prepareWholeBeatGrid(legacy, 'auto', true);
  assert.equal(result.outcome, 'measured');
  assert.ok('grid' in result);
  assert.equal(result.grid.status, 'sparse');
  const canonical = canonicalId(legacy);
  db.upsertTrackMeta(canonical, file);
  assert.equal(db.adoptRotatedIds(new Set([canonical])).map.get(legacy), canonical);
  assert.deepEqual(await prepareWholeBeatGrid(canonical), { ...result, outcome: 'reused' });
  const before = facetRequests;
  await prepareQueuedWholeBeatGrid([{ id: canonical, duration: 120 }]);
  assert.equal(facetRequests, before);
  db.clearTrackAudio(canonical);
  assert.equal(db.requireDb().prepare('SELECT count(*) FROM whole_track_beat_grids').pluck().get(), 0);
  sparse = false;
});

test('background retry cooldown is scoped to the track and its library record', async () => {
  const failed = { id: 'retry-failed', duration: 120 };
  const healthy = { id: 'retry-healthy', duration: 120 };
  db.upsertTrackMeta(failed.id, file);
  db.upsertTrackMeta(healthy.id, file);
  missingModel = true;
  try {
    await prepareQueuedWholeBeatGrid([failed, healthy]);
    const requests = facetRequests;
    await prepareQueuedWholeBeatGrid([failed]);
    assert.equal(facetRequests, requests);
    assert.equal((await prepareWholeBeatGrid(failed.id)).outcome, 'unavailable');
    assert.equal(facetRequests, requests + 1);
  } finally {
    missingModel = false;
  }
  await prepareQueuedWholeBeatGrid([failed, healthy]);
  assert.ok(cachedWholeBeatGrid(healthy.id));
  assert.equal(cachedWholeBeatGrid(failed.id), null);
  db.requireDb().prepare('UPDATE tracks SET file_path = ? WHERE id = ?').run('updated.flac', failed.id);
  await prepareQueuedWholeBeatGrid([failed, healthy]);
  assert.ok(cachedWholeBeatGrid(failed.id));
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

test('queued tracks get a whole beat grid with Stems off and Beat Grids on', async () => {
  const settings = await import('../src/settings.js');
  const { queue } = await import('../src/broadcast/queue.js');
  const id = 'grid-without-stems';
  const previous = queue.upcoming;
  const { audio, transitions } = settings.get();
  db.upsertTrackMeta(id, { ...file, duration: 120, filePath: 'Fixture/Grid.flac' });
  try {
    await settings.update({ transitions: { stemMixes: false }, audio: { wholeTrackBeatGrids: true } });
    queue.upcoming = [{ track: { id, duration: 120 }, queuedAt: new Date().toISOString(), sent: false }];
    const before = measured;
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(measured, before + 1);
    assert.ok(cachedWholeBeatGrid(id));
  } finally {
    queue.upcoming = previous;
    await settings.update({ transitions: { stemMixes: transitions.stemMixes },
      audio: { wholeTrackBeatGrids: audio.wholeTrackBeatGrids } });
    db.requireDb().prepare('DELETE FROM whole_track_beat_grids WHERE track_id=?').run(id);
    db.requireDb().prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('queue handoff runs during grid preparation and reuses the verified grid on a later pick', async () => {
  const settings = await import('../src/settings.js');
  const { config } = await import('../src/config.js');
  const { queue } = await import('../src/broadcast/queue.js');
  const { tagger } = await import('../src/broadcast/tagger.js');
  await settings.load();
  await updateSettings({
    personas: settings.get().personas.map((person, i) => i ? person : { ...person, djMode: true }),
    crossfadeDuration: 9,
    transitions: { pairDrain: true, effects: { loop: true, chop: true, washout: true } },
  });
  const id = 'grid-playback';
  db.upsertTrackMeta(id, { ...file, filePath: 'Fixture/Fixture/Fixture.flac' });
  const pick = (track: QueueItem['track']): QueueItem => ({ track, queuedAt: new Date().toISOString(), sent: false });
  queue.current = { ...pick({ id: 'on-air', duration: 300 }), startedAt: new Date().toISOString(), sent: true };
  const setPair = (entry: Partial<QueueItem['track']> = {}, exit: Partial<QueueItem['track']> = {}) => {
    queue.upcoming = [
      // 80 BPM: a 3 s bar, so the 9 s station crossfade is itself on the half-bar
      // grid (mix.ts snapWithin) and every stamp below is the ceiling, as the
      // grid arithmetic here assumes. The measured grid is separate: it is the
      // fixture's own 120 BPM pulse.
      pick({ id, title: 'Outgoing', artist: 'Fixture', bpm: 80, musicalKey: '8A', duration: 121, replayGain: { trackGain: 0 }, ...exit }),
      pick({ id: 'successor', title: 'Incoming', artist: 'Other', bpm: 86, musicalKey: '2B', duration: 200, ...entry }),
    ];
  };
  const handoff = async (entry: Partial<QueueItem['track']> = {}, expectedCross = 9, exit: Partial<QueueItem['track']> = {}) => {
    setPair(entry, exit);
    await queue.drainToLiquidsoap();
    const uri = await readFile(config.liquidsoap.queueFile, 'utf8');
    await unlink(config.liquidsoap.queueFile);
    assert.ok(uri.includes(`liq_cross_duration="${expectedCross}"`));
    return uri;
  };
  try {
    await wholeTrack(true);
    const before = measured;
    setPair({}, { duration: 901 });
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(measured, before);
    setPair();
    tagger.running = true;
    try {
      await queue.maybePrepareQueuedBeatGrid();
      assert.equal(measured, before);
    } finally {
      tagger.running = false;
    }
    // Quiet-only analysis keeps the analyzer from speculative grid work
    // (beat-grid-background-policy.ts).
    await updateSettings({ audio: { analyzeQuietOnly: true } });
    try {
      await queue.maybePrepareQueuedBeatGrid();
      assert.equal(measured, before);
    } finally {
      await updateSettings({ audio: { analyzeQuietOnly: false } });
    }
    current = playbackGrid.source;
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    measureFixture = async () => {
      markStarted();
      await blocked;
      return playbackGrid;
    };
    const pending = queue.maybePrepareQueuedBeatGrid();
    try {
      await Promise.race([started, pending.then(() => assert.fail('Grid job ended before inference'))]);
      assert.equal(lastGridDevice, 'cpu');
      await queue.maybePrepareQueuedBeatGrid();
      assert.partialDeepStrictEqual(await prepareWholeBeatGrid(id), { outcome: 'conflict', code: 'grid-busy' });
      assert.equal(measured, before + 1);
      assert.doesNotMatch(await handoff(), /subwave_grid=/);
      assert.equal(cachedWholeBeatGrid(id), null);
    } finally {
      release();
      await pending;
      measureFixture = undefined;
    }
    assert.deepEqual(cachedWholeBeatGrid(id), playbackGrid);
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(measured, before + 1);
    const verified = await handoff();
    const probe = verified.match(/subwave_grid_probe="([a-f0-9]{16})"/)?.[1];
    assert.ok(probe);
    assert.ok(verified.endsWith(`#subwave_probe=${probe}&subwave_grid=${'d'.repeat(64)}:123:8.600`));
    // The cross proposal is what the seam forecast reads (queue/pure.ts).
    assert.equal(queue.upcoming[0].gridCrossSec, 8.6);
    // A pair with no BPM analysis gets no pair-blend stamp, but the mixer still
    // crossfades on the station's 9 s, and the grid needs no analysis: it is
    // judged on the stamp the annotation writes.
    const unanalysed = await handoff({ bpm: null, musicalKey: null }, 9, { bpm: null, musicalKey: null });
    assert.equal(queue.upcoming[0].track.crossSec, undefined, 'no pair-blend stamp');
    assert.ok(unanalysed.endsWith(`subwave_grid=${'d'.repeat(64)}:123:8.600`), unanalysed);
    assert.equal(queue.upcoming[0].gridCrossSec, 8.6);
    assert.match(await handoff({ chop: true }), /:9\.000:chop:0\.500000:8\.600$/);
    assert.match(await handoff({}, 9, { loop: true }), /:8\.600:loop:2\.000$/);
    assert.match(await handoff({}, 9, { washout: true }), /:9\.000:washout:0\.375000$/);
    assert.equal(queue.upcoming[0].gridCrossSec, undefined, 'a washout keeps its full overlap');
    // An 8.5 s intro caps the blend's range at 8.5: the pair stamp is the half
    // bar under it, 7.5 s, and the grid proposes nothing over that window.
    assert.doesNotMatch(await handoff({ introMs: 8500 }, 7.5), /subwave_grid/);
    const shiftedBeats = playbackGrid.beatsMs.slice(0, -1).map(ms => ms + 500);
    db.requireDb().prepare(`UPDATE whole_track_beat_grids SET grid_json = ?, grid_blob = NULL, encoding_version = 0
      WHERE track_id = ?`).run(
      JSON.stringify({ ...playbackGrid, beatsMs: shiftedBeats, downbeatsMs: shiftedBeats.filter((_, i) => i % 4 === 0) }), id);
    await updateSettings({ maxTrackSeconds: 113, maxTrackLengthMode: 'cut' });
    const capped = await handoff();
    assert.match(capped, /liq_washout="true"/);
    assert.match(capped, /liq_cue_out="113"/);
    assert.match(capped, /:112\.750:exit:113$/);
    assert.equal(queue.upcoming[0].cueOutSec, 112.75);
    assert.equal(queue.upcoming[0].gridExitBaselineSec, 113);
    await updateSettings({ maxTrackSeconds: 0 });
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
    // Off, a saved grid is kept and nothing airs on it, whatever the
    // analyzer's own window-grid switch says.
    await wholeTrack(false);
    assert.equal(cachedWholeBeatGrid(id), null);
    assert.doesNotMatch(await handoff(), /subwave_grid/);
    await wholeTrack(true);
    db.clearTrackAudio(id);
    assert.equal(cachedWholeBeatGrid(id), null);
    assert.doesNotMatch(await handoff(), /subwave_grid/);
    const logs = join(state, 'logs');
    const days = (await readdir(logs)).filter(name => name.startsWith('events-'));
    const events = (await Promise.all(days.map(name => readFile(join(logs, name), 'utf8'))))
      .flatMap(lines => lines.trim().split('\n').map(line => JSON.parse(line)))
      .filter(event => event.trackId === id && event.type.startsWith('beatGrid.background'));
    assert.equal(events.length, 2);
    const start = events.find(event => event.type === 'beatGrid.backgroundStarted');
    const finish = events.find(event => event.type === 'beatGrid.backgroundFinished');
    assert.ok(start && finish);
    assert.equal(finish.startedAt, start.startedAt);
    assert.equal(finish.outcome, 'measured');
    assert.equal(finish.gridStatus, 'ready');
    assert.ok(Number.isInteger(finish.elapsedMs) && finish.elapsedMs > 0);
  } finally {
    queue.current = null;
    queue.upcoming = [];
    if (queue._persistTimer) clearTimeout(queue._persistTimer);
    if (queue._recentPlaysTimer) clearTimeout(queue._recentPlaysTimer);
  }
});

test('backfill pauses between tracks, keeps completed grids and resumes gaps', async (t) => {
  const {
    beatGridStatus, pauseBeatGridBackfill, startBeatGridBackfill, stopBeatGridBackfill, _setBackfillPacingForTests,
  } = await import('../src/music/beat-grid-backfill.js');
  // The run's 1.5 s waits and 1.6 s per-track yield, at 20 ms: the order of
  // events is the same, and the polls below already step at 20 ms.
  _setBackfillPacingForTests({ waitMs: 20, yieldMs: 20 });
  t.after(() => _setBackfillPacingForTests(null));
  await updateSettings({ audio: { beatGridBackgroundPaused: true } });
  const sql = db.requireDb();
  sql.prepare('DELETE FROM tracks').run();
  for (const id of ['backfill-first', 'backfill-second']) db.upsertTrackMeta(id, file);
  sql.prepare('UPDATE tracks SET bars_json = ? WHERE id = ?').run('[200]', 'backfill-first');
  sql.prepare('UPDATE tracks SET outro_json = ? WHERE id = ?').run('{"bars":[300]}', 'backfill-first');
  // The status read serves the stored figure and never counts: rows written
  // since the last count stay out of it until a background refresh.
  await refreshBeatGridCoverage();
  sql.prepare('UPDATE tracks SET bars_json = ? WHERE id = ?').run('[250]', 'backfill-second');
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(beatGridStatus().counts, { total: 2, whole: 0, legacy: 1, blendOutgoing: 0 });
    await delay(20);
  }
  sql.prepare('UPDATE tracks SET bars_json = NULL WHERE id = ?').run('backfill-second');
  assert.equal(beatGridStatus().paused, true);
  let started!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  measureFixture = async () => {
    started();
    await blocked;
    return playbackGrid;
  };
  try {
    assert.equal(startBeatGridBackfill(0, false, () => false), true);
    await entered;
    assert.equal(lastGridDevice, 'gpu');
    assert.equal(startBeatGridBackfill(0, false, () => false), false);
    assert.equal(pauseBeatGridBackfill(true), true);
  } finally {
    release();
    measureFixture = undefined;
  }
  for (let i = 0; i < 150 && !beatGridStatus().job?.waiting; i++) await delay(20);
  assert.equal(beatGridStatus().job?.waiting, true);
  assert.equal(beatGridStatus().job?.ready, 1);
  assert.equal(cachedWholeBeatGrid('backfill-second'), null);
  assert.equal(stopBeatGridBackfill(), true);
  for (let i = 0; i < 100 && beatGridStatus().job?.status === 'cancelling'; i++) await delay(20);
  assert.equal(beatGridStatus().job?.status, 'cancelled');
  assert.equal(beatGridStatus().job?.ready, 1);
  // The backfill's end asks for a count at once.
  for (let i = 0; i < 50 && beatGridStatus().counts?.whole !== 1; i++) await delay(20);
  assert.deepEqual(beatGridStatus().counts, { total: 2, whole: 1, legacy: 1, blendOutgoing: 0 });
  assert.equal(startBeatGridBackfill(0, false, () => false), true);
  assert.equal(pauseBeatGridBackfill(true), true);
  for (let i = 0; i < 25 && !beatGridStatus().job?.waiting; i++) await delay(20);
  assert.equal(beatGridStatus().job?.waiting, true);
  assert.equal(pauseBeatGridBackfill(false), true);
  for (let i = 0; i < 200 && beatGridStatus().job?.status === 'running'; i++) await delay(20);
  assert.equal(beatGridStatus().job?.status, 'complete');
  assert.equal(beatGridStatus().job?.total, 1);
  for (let i = 0; i < 50 && beatGridStatus().counts?.whole !== 2; i++) await delay(20);
  assert.equal(beatGridStatus().counts?.whole, 2);
  const before = measured;
  assert.equal(startBeatGridBackfill(1, true, () => false), true);
  for (let i = 0; i < 120 && beatGridStatus().job?.status === 'running'; i++) await delay(20);
  assert.equal(beatGridStatus().job?.status, 'complete');
  assert.equal(measured, before + 1);
});

// A stored grid row as coverage and the Backfill see it: the indexed columns,
// with a grid of the given model file behind them.
function putModelGrid(id: string, sha256: string | null) {
  db.requireDb().prepare(`INSERT INTO whole_track_beat_grids
    (track_id, revision, grid_json, status, source_bytes, model, model_sha256) VALUES (?, ?, ?, 'ready', 123, 'small0', ?)`)
    .run(id, `rev-${id}`, JSON.stringify({ ...playbackGrid, durationMs: 2000, beatsMs: [0, 500, 1000, 1500],
      downbeatsMs: [0, 1000], modelSha256: sha256 ?? playbackGrid.modelSha256, source: current }), sha256);
}

test('coverage and a normal Backfill count a grid from an unregistered model file as missing', async (t) => {
  const { beatGridStatus, startBeatGridBackfill, _setBackfillPacingForTests } = await import('../src/music/beat-grid-backfill.js');
  _setBackfillPacingForTests({ waitMs: 20, yieldMs: 20 });
  t.after(() => _setBackfillPacingForTests(null));
  await updateSettings({ audio: { beatGridBackgroundPaused: true } });
  const sql = db.requireDb();
  sql.prepare('DELETE FROM tracks').run();
  sql.prepare('DELETE FROM whole_track_beat_grids').run();
  for (const id of ['model-registered', 'model-unregistered', 'model-unrecorded', 'model-no-grid']) db.upsertTrackMeta(id, file);
  putModelGrid('model-registered', playbackGrid.modelSha256);
  putModelGrid('model-unregistered', 'f'.repeat(64));
  // No model_sha256 on the row: the size rule alone, as before the register.
  putModelGrid('model-unrecorded', null);
  await refreshBeatGridCoverage();
  assert.equal(beatGridStatus().counts?.whole, 2, 'a grid no reader accepts counted as covered');

  const before = measured;
  assert.equal(startBeatGridBackfill(0, false, () => false), true);
  for (let i = 0; i < 200 && beatGridStatus().job?.status === 'running'; i++) await delay(20);
  assert.equal(beatGridStatus().job?.status, 'complete');
  assert.equal(beatGridStatus().job?.total, 2, 'the unregistered grid and the missing one');
  assert.equal(measured, before + 2);
  assert.equal(sql.prepare('SELECT model_sha256 FROM whole_track_beat_grids WHERE track_id = ?').pluck()
    .get('model-unregistered'), playbackGrid.modelSha256);
  for (let i = 0; i < 50 && beatGridStatus().counts?.whole !== 4; i++) await delay(20);
  assert.equal(beatGridStatus().counts?.whole, 4);
});

test('coverage reads an older model file\'s grids as done and a revoked one\'s as missing', async () => {
  const { BEAT_THIS_MODEL_REGISTER } = await import('../src/schemas/beat-grid.js');
  const { GRID_LIBRARY_ROWS_SQL, currentGridSqlFor } = await import('../src/music/beat-grid-coverage.js');
  const [small0, final0First, final0Release] = BEAT_THIS_MODEL_REGISTER;
  const upgraded = [{ ...small0, state: 'older' as const }, { ...final0First, state: 'revoked' as const }, final0Release];
  const sql = db.requireDb();
  sql.prepare('DELETE FROM tracks').run();
  sql.prepare('DELETE FROM whole_track_beat_grids').run();
  const rows: Array<[string, string | null]> = [
    ['grid-older', small0.sha256], ['grid-revoked', final0First.sha256], ['grid-current', final0Release.sha256],
    ['grid-unregistered', 'f'.repeat(64)], ['grid-unrecorded', null],
  ];
  for (const [id, sha] of rows) {
    db.upsertTrackMeta(id, file);
    putModelGrid(id, sha);
  }
  const done = (models?: typeof upgraded) => sql.prepare(`SELECT t.id ${GRID_LIBRARY_ROWS_SQL}
    WHERE ${currentGridSqlFor(models)} ORDER BY t.id`).pluck().all();
  assert.deepEqual(done(upgraded), ['grid-current', 'grid-older', 'grid-unrecorded']);
  assert.deepEqual(done(), ['grid-current', 'grid-older', 'grid-revoked', 'grid-unrecorded'], 'the shipped register');
});

test('retagged transition refresh re-measures the grid and clears its due marker', async (t) => {
  const id = 'retagged-refresh-target';
  const settings = await import('../src/settings.js');
  const beforeSettings = settings.get();
  const previousSource = current;
  const previousMount = process.env.MUSIC_LIBRARY_PATH;
  const mount = join(state, 'retagged-refresh-mount');
  await mkdir(mount, { recursive: true });
  await writeFile(join(mount, 'Fixture.flac'), Buffer.alloc(122));
  process.env.MUSIC_LIBRARY_PATH = mount;
  current = { ...fingerprint('f'), bytes: 122 };
  measureFixture = async () => ({ ...playbackGrid, source: current });
  db.upsertTrackMeta(id, { ...file, fileSize: 122, filePath: 'Fixture.flac' });
  await updateSettings({
    audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: false },
    transitions: { stemMixes: true },
  });
  const { beatGridStatus, startBeatGridBackfill, _setBackfillPacingForTests } = await import('../src/music/beat-grid-backfill.js');
  _setBackfillPacingForTests({ waitMs: 10, yieldMs: 10 });
  t.after(() => _setBackfillPacingForTests(null));
  try {
    assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
    const original = current;
    const outro = { startMs: 100000, ending: 'cold', gridProvenance: {
      version: 1, backend: 'beat-this-onnx', model: 'small0', modelSha256: playbackGrid.modelSha256,
      preprocessingVersion: 1, windowStartMs: 90000, windowEndMs: 120000,
      evidence: { medianBpm: 120, intervalSupport: 1, librosaBeatSupport: 1 }, source: original,
    } };
    db.requireDb().prepare('UPDATE tracks SET outro_json = ? WHERE id = ?').run(JSON.stringify(outro), id);
    current = fingerprint('e');
    await writeFile(join(mount, 'Fixture.flac'), Buffer.alloc(123));
    db.acceptReplacedFiles(new Map([[id, current.bytes]]));
    assert.equal(db.getTrack(id)?.outro?.blendRetag, undefined);
    assert.equal(beatGridStatus().retaggedCount, 1);
    const before = measured;
    assert.equal(startBeatGridBackfill(0, true, () => false, [id], true, undefined, false, true), true);
    for (let i = 0; i < 150 && beatGridStatus().job?.status === 'running'; i++) await delay(20);
    assert.equal(beatGridStatus().job?.status, 'complete');
    assert.equal(beatGridStatus().job?.kind, 'retagged-refresh');
    assert.equal(measured, before + 1);
    assert.equal(beatGridStatus().retaggedCount, 0);
    const accepted = { from: original, to: current };
    assert.deepEqual(db.getTrack(id)?.outro?.gridProvenance?.source, original);
    assert.deepEqual(db.getTrack(id)?.outro?.blendRetag, accepted);

    // A migration can set this bit too. Another file of identical size
    // must never inherit the earlier acceptance.
    current = fingerprint('b');
    db.requireDb().prepare('UPDATE tracks SET transition_refresh_due = 1 WHERE id = ?').run(id);
    assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
    assert.deepEqual(db.getTrack(id)?.outro?.blendRetag, accepted);
    db.clearTransitionRefreshDue(id);
  } finally {
    measureFixture = undefined;
    current = previousSource;
    if (previousMount === undefined) delete process.env.MUSIC_LIBRARY_PATH;
    else process.env.MUSIC_LIBRARY_PATH = previousMount;
    await updateSettings({
      audio: { beatGridBackgroundPaused: beforeSettings.audio.beatGridBackgroundPaused },
      transitions: { stemMixes: beforeSettings.transitions.stemMixes },
    });
  }
});

test('Stem Beats reuses verified cues and rejects results from a replaced recording', async () => {
  const id = 'stem-beats-cue-test';
  const previousSource = current;
  const settings = await import('../src/settings.js');
  const old = settings.get().transitions;
  await updateSettings({ transitions: { stemMixes: true } });
  current = fingerprint('d');
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  db.upsertTrackMeta(id, file);
  try {
    assert.equal((await prepareStemBeatsCues(id)).outcome, 'conflict');
    assert.equal((await prepareWholeBeatGrid(id)).outcome, 'measured');
    const short = await prepareStemBeatsCues(id);
    assert.equal(short.outcome, 'conflict');
    assert.equal(short.code, 'coverage');
    assert.equal(cueRequests, 0);
    measureFixture = async () => ({ ...playbackGrid, source: current });
    assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
    const first = await prepareStemBeatsCues(id);
    assert.ok(first.outcome === 'measured');
    const reused = await prepareStemBeatsCues(id);
    assert.ok(reused.outcome === 'reused');
    assert.deepEqual(reused.cues.incoming, first.cues.incoming);
    assert.deepEqual(reused.cues.outgoing, first.cues.outgoing);
    assert.equal(cueRequests, 1);

    assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
    replaceWhileFittingCues = true;
    assert.equal((await prepareStemBeatsCues(id)).outcome, 'conflict');
    assert.equal(cueRequests, 2);
    assert.equal(db.requireDb().prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id = ?').pluck().get(id), undefined);
  } finally {
    measureFixture = undefined;
    replaceWhileFittingCues = false;
    current = previousSource;
    await updateSettings({ transitions: { stemMixes: old.stemMixes } });
  }
});

test('the selected pair fills missing grids and cues in one encounter and reuses them on retry', async (t) => {
  const tracks = ['stem-beats-cold-out', 'stem-beats-cold-in'].map(id => ({ id, duration: 120 }));
  const previousSource = current;
  const settings = await import('../src/settings.js');
  const { prepareStemPairEvidence } = await import('../src/music/whole-beat-grid.js');
  const originalTransitions = settings.get().transitions;
  const paused = settings.get().audio.beatGridBackgroundPaused;
  const downbeats = process.env.ANALYZE_DOWNBEATS;
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  current = fingerprint('e');
  // The second is no dance track and reads outside 90 to 180 BPM: only the
  // library pass asks about either, never a song on its way to air.
  for (const [{ id }, genre, bpm] of [[tracks[0], 'House', 120], [tracks[1], 'Hip-Hop', 89.1]] as const) {
    db.upsertTrackMeta(id, { ...file, genres: [genre] });
    db.requireDb().prepare('UPDATE tracks SET bpm = ? WHERE id = ?').run(bpm, id);
  }
  measureFixture = async () => ({ ...playbackGrid, source: current });
  try {
    await updateSettings({
      audio: { beatGridBackgroundPaused: false },
      transitions: { stemMixes: true },
    });
    const beforeCues = cueRequests;
    const beforeGrids = measured;
    await prepareStemPairEvidence(tracks, Date.now() - 1, () => true);
    await prepareStemPairEvidence(tracks, Date.now() + 5000, () => false);
    assert.equal(measured, beforeGrids);
    await updateSettings({ audio: { analyzeQuietOnly: true, beatGridPickTimeDevice: 'gpu' } });
    try {
      await prepareStemPairEvidence(tracks, Date.now() + 5000, () => true);
      assert.equal(cueRequests, beforeCues);
      assert.equal(measured, beforeGrids);
    } finally {
      await updateSettings({ audio: { analyzeQuietOnly: false } });
    }
    const measuredWhenAsked: number[] = [];
    await prepareStemPairEvidence(tracks, Date.now() + 5000, () => true, undefined,
      () => { measuredWhenAsked.push(measured - beforeGrids); return false; });
    assert.deepEqual(measuredWhenAsked, [2], 'asked once, with both grids in');
    assert.equal(cueRequests, beforeCues, 'a pair Stem Blend can mix needs no cues');
    await prepareStemPairEvidence(tracks, Date.now() + 5000, () => true);
    assert.equal(measured, beforeGrids + 2);
    assert.equal(cueRequests, beforeCues + 2);
    for (const { id } of tracks) assert.ok(cachedWholeBeatGrid(id));
    const beforeRetry = facetRequests;
    await prepareStemPairEvidence(tracks, Date.now() + 5000, () => true);
    assert.equal(facetRequests, beforeRetry);

    const { cachedStemBeatsCues, listStemBeatsCandidates } = await import('../src/music/whole-beat-grid.js');
    const { id } = tracks[0];
    const candidate = () => listStemBeatsCandidates().find(track => track.id === id);
    const sql = db.requireDb();
    const saved = sql.prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id = ?').pluck().get(id) as string;
    const replace = sql.prepare('UPDATE stem_beats_cues SET cues_json = ? WHERE track_id = ?');
    assert.equal(candidate()?.incomingReady, true);
    for (const stale of [JSON.stringify({ ...JSON.parse(saved), cuePolicy: 2 }), '{']) {
      replace.run(stale, id);
      assert.equal(candidate()?.scanned, false);
      assert.equal(cachedStemBeatsCues(id), null);
      await prepareQueuedWholeBeatGrid(tracks);
      assert.equal(candidate()?.incomingReady, true);
      assert.deepEqual(cachedStemBeatsCues(id)?.cues, JSON.parse(saved));
    }
    const { startBeatGridBackfill, beatGridStatus, _setBackfillPacingForTests } = await import('../src/music/beat-grid-backfill.js');
    _setBackfillPacingForTests({ waitMs: 10, yieldMs: 10 });
    t.after(() => _setBackfillPacingForTests(null));
    for (const selected of [true, false]) {
      replace.run(JSON.stringify({ ...JSON.parse(saved), cuePolicy: 2 }), id);
      assert.equal(startBeatGridBackfill(1, false, () => false, selected ? [id, id] : undefined, false, undefined, !selected), true);
      assert.equal(startBeatGridBackfill(1, false, () => false), false);
      for (let i = 0; i < 150 && beatGridStatus().job?.status === 'running'; i++) await delay(20);
      const job = beatGridStatus().job;
      assert.equal(job?.status, 'complete');
      assert.equal(job.total, 1);
      assert.equal(job.cuesPrepared, 1);
      assert.equal(job.cueFailed, 0);
      assert.deepEqual(cachedStemBeatsCues(id)?.cues, JSON.parse(saved));
      await delay(10);
      assert.equal(beatGridStatus().job?.elapsedMs, job.elapsedMs);
    }
    assert.equal((await prepareStemBeatsCues(id, true)).outcome, 'measured');
    assert.deepEqual(cachedStemBeatsCues(id)?.cues, JSON.parse(saved));
    assert.equal(cueRequests, beforeCues + 7);
    assert.equal(measured, beforeGrids + 2);
  } finally {
    measureFixture = undefined;
    current = previousSource;
    if (downbeats === undefined) delete process.env.ANALYZE_DOWNBEATS;
    else process.env.ANALYZE_DOWNBEATS = downbeats;
    await updateSettings({ audio: { beatGridBackgroundPaused: paused }, transitions: { stemMixes: originalTransitions.stemMixes } });
  }
});

test('Stem Beats pair planning chooses source-matched cues and bounded split-tempo windows', async () => {
  const { planStemBeatsPair } = await import('../src/music/stem-beats-pair.js');
  const outId = 'plan-stem-out', inId = 'plan-stem-in';
  const sql = db.requireDb();
  const putGrid = sql.prepare('INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)');
  const putCues = sql.prepare('INSERT OR REPLACE INTO stem_beats_cues (track_id, grid_revision, cues_json) VALUES (?, ?, ?)');
  const cue = { strength: 1, timingSource: 'fitted-grid', timingValidated: true };
  const downbeats = process.env.ANALYZE_DOWNBEATS;
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  try {
    for (const id of [outId, inId]) {
      db.upsertTrackMeta(id, file);
      putGrid.run(id, 'current', JSON.stringify(playbackGrid));
    }
    putCues.run(outId, 'current', JSON.stringify({ cuePolicy: 3,
      outgoing: [{ ...cue, sourceSeconds: 90, phraseEndSeconds: playbackGrid.durationMs / 1000, bpm: 120, reason: 'ending' }],
      incoming: [],
    }));
    const incoming = (bpm: number, sourceSeconds: number) => JSON.stringify({ cuePolicy: 3,
      incoming: [{ ...cue, sourceSeconds, bpm, reason: 'opening' }], outgoing: [],
    });
    putCues.run(inId, 'stale', incoming(128, 24));
    assert.equal(planStemBeatsPair(outId, inId).outcome, 'missing-cues');
    putCues.run(inId, 'current', incoming(150, 24));
    assert.equal(planStemBeatsPair(outId, inId).outcome, 'tempo-rejected');
    putCues.run(inId, 'current', incoming(128, 0.5));
    assert.equal(planStemBeatsPair(outId, inId).outcome, 'window-unavailable');
    putCues.run(inId, 'current', incoming(128, 24));
    const proposal = planStemBeatsPair(outId, inId);
    assert.equal(proposal.outcome, 'ready');
    if (proposal.outcome !== 'ready') throw new Error('missing Stem Beats proposal');
    assert.equal(proposal.tempo.mode, 'split');
    assert.equal(proposal.incoming.revision, 'current');
    assert.deepEqual(proposal.outgoing.source, playbackGrid.source);
    assert.ok(proposal.timing.clipFrames <= 120 * 44100);
    const { withStemBeatsWindows } = await import('../src/music/stem-beats-extraction.js');
    const directory = await withStemBeatsWindows(proposal, Date.now() + 5000, async ({ outgoing, incoming }) => {
      assert.equal(outgoing.startSample, proposal.timing.outgoingStartSample);
      assert.ok(outgoing.endSample / 44.1 < playbackGrid.durationMs);
      assert.equal(incoming.endSample, proposal.timing.incomingResumeSample);
      await access(join(incoming.directory, 'head-vocals.flac'));
      return incoming.directory;
    });
    await assert.rejects(access(directory), { code: 'ENOENT' });
    sql.prepare("UPDATE whole_track_beat_grids SET revision = 'changed' WHERE track_id = ?").run(inId);
    await assert.rejects(withStemBeatsWindows(proposal, Date.now() + 5000, async () => {}), /plan is stale/);

  } finally {
    if (downbeats === undefined) delete process.env.ANALYZE_DOWNBEATS;
    else process.env.ANALYZE_DOWNBEATS = downbeats;
  }
});

test('station defaults to Legacy and persists an explicit Whole-track choice', async () => {
  const settings = await import('../src/settings.js');
  const { wholeBeatGridEnabled } = await import('../src/music/whole-beat-grid.js');
  const { DEFAULTS } = await import('../src/settings/defaults.js');
  assert.equal(DEFAULTS.audio.wholeTrackBeatGrids, false);
  await updateSettings({ audio: { wholeTrackBeatGrids: true } });
  await settings.load();
  assert.equal(wholeBeatGridEnabled(), true);
  db.upsertTrackMeta('opt-in-test', file);
  assert.equal((await prepareWholeBeatGrid('opt-in-test')).outcome, 'measured');
  assert.equal(lastGridOptIn, true);
  await updateSettings({ audio: { beatGridPickTimeDevice: 'gpu' } });
  await settings.load();
  db.upsertTrackMeta('opt-in-pick', file);
  await prepareQueuedWholeBeatGrid([{ id: 'opt-in-pick', duration: 120 }]);
  assert.equal(lastGridDevice, 'gpu');
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  await updateSettings({ audio: { wholeTrackBeatGrids: false } });
  assert.equal(wholeBeatGridEnabled(), false);
  assert.equal(cachedWholeBeatGrid('opt-in-test'), null);
  assert.equal(db.requireDb().prepare('SELECT count(*) FROM whole_track_beat_grids WHERE track_id = ?').pluck().get('opt-in-test'), 1);
});

test('an open removes orphan grid rows without claiming a migration number', async () => {
  const sql = db.requireDb();
  const version = sql.pragma('user_version', { simple: true });
  sql.pragma('foreign_keys = OFF');
  sql.prepare(`INSERT INTO whole_track_beat_grids (track_id, revision, grid_json)
    VALUES ('orphan-grid-row', 'legacy', '{}')`).run();
  sql.pragma('foreign_keys = ON');
  db.close();
  await db.open({ embeddingDim: 8 });
  assert.equal(db.requireDb().prepare('SELECT count(*) FROM whole_track_beat_grids WHERE track_id = ?').pluck().get('orphan-grid-row'), 0);
  assert.equal(db.requireDb().pragma('user_version', { simple: true }), version);
});

test('an open with no grid work to do takes no write lock', async () => {
  const path = db.requireDb().name;
  db.close();
  const { default: Database } = await import('better-sqlite3');
  const rival = new Database(path, { timeout: 0 });
  rival.exec('BEGIN IMMEDIATE');
  try {
    await db.open({ embeddingDim: 8 });
  } finally {
    rival.exec('ROLLBACK');
    rival.close();
  }
  assert.ok(db.requireDb().prepare(`SELECT 1 FROM sqlite_master WHERE name = 'idx_whole_track_beat_grids_status'`).get());
});

test('pair preparation retakes an outgoing tail that describes another file than its grid', async () => {
  const { prepareStemPairEvidence } = await import('../src/music/whole-beat-grid.js');
  const settings = await import('../src/settings.js');
  const slot = await import('../src/music/analyzer-job-slot.js');
  const paused = settings.get().audio.beatGridBackgroundPaused;
  const stemMixes = settings.get().transitions.stemMixes;
  const previousSource = current;
  current = fingerprint('d');
  measureFixture = async () => ({ ...playbackGrid, source: current });
  const durationMs = playbackGrid.durationMs;
  const provenance = (source: object) => ({
    version: 1, backend: 'beat-this-onnx', model: 'small0', modelSha256: beatThisModelSha256.small0[0], preprocessingVersion: 1,
    windowStartMs: 0, windowEndMs: durationMs, evidence: { medianBpm: 120, intervalSupport: 1, librosaBeatSupport: 1 }, source,
  });
  const outro = (startMs: number, bpm: number, source: object) =>
    ({ startMs, ending: 'cold' as const, lufs: null, bpm, beats: null, bars: null, gridProvenance: provenance(source) });
  const old = fingerprint('e');
  const pair = (name: string) => ['out', 'in'].map(side => {
    const id = canonicalId(`${name}-${side}`);
    db.upsertTrackMeta(id, { title: id, artist: 'Fixture', duration: durationMs / 1000, fileSize: 123 });
    db.writeFacetResults(id, { source: 'url', edges: { leadMs: 0, tailMs: 1000, durationMs } });
    db.writeFacetResults(id, { source: 'url', tail: { version: 2, tailSilenceMs: 1000, tailStartMs: durationMs - 1000,
      outro: outro(5000, 123, old) as never } });
    db.requireDb().prepare('UPDATE tracks SET tail_bpm = 125 WHERE id = ?').run(id);
    return { id, duration: durationMs / 1000 };
  });
  const answers = (source: object) => () => ({ tail_window: 'edges', tail_silence_ms: 1000, tail_start_ms: durationMs - 1000,
    outro: outro(6000, 130, source) });
  const stored = (id: string) => db.getTrack(id)?.outro;
  const prepare = (tracks: ReturnType<typeof pair>, adjacent = () => true) =>
    prepareStemPairEvidence(tracks, Date.now() + 5000, adjacent, undefined, () => false);
  try {
    await updateSettings({ audio: { beatGridBackgroundPaused: false }, transitions: { stemMixes: true } });

    // The same recording as the grid: the new tail is stored, both tempos kept.
    const good = pair('tail-good');
    tailAnswer = answers(current);
    await prepare(good);
    assert.equal(tailRequests.length, 1, 'only the outgoing tail is asked for');
    assert.equal(tailRequests[0]!.tail_window?.end_ms, durationMs - 1000);
    assert.ok(!tailRequests[0]!.tail_vocals, 'no vocal separation this close to air');
    assert.deepEqual(stored(good[0]!.id)?.gridProvenance?.source, current);
    assert.equal(stored(good[0]!.id)?.startMs, 6000);
    assert.equal(db.getTrack(good[0]!.id)?.tailBpm, 125);
    assert.equal(db.requireDb().prepare("SELECT json_extract(outro_json, '$.bpm') FROM tracks WHERE id = ?").pluck().get(good[0]!.id), 123);
    assert.deepEqual(stored(good[1]!.id)?.gridProvenance?.source, old, 'the incoming tail is not this pair\'s');
    await prepare(good);
    assert.equal(tailRequests.length, 1, 'a tail that matches is not asked for again');

    // Another recording: nothing is written, and it is not asked again at once.
    const other = pair('tail-other');
    tailAnswer = answers(fingerprint('f'));
    await prepare(other);
    await prepare(other);
    assert.equal(tailRequests.length, 2);
    assert.deepEqual(stored(other[0]!.id)?.gridProvenance?.source, old);
    assert.equal(stored(other[0]!.id)?.startMs, 5000);

    // The pair came apart while the analyzer worked: nothing is written.
    const parted = pair('tail-parted');
    let adjacent = true;
    tailAnswer = () => { adjacent = false; return answers(current)(); };
    await prepare(parted, () => adjacent);
    assert.equal(tailRequests.length, 3);
    assert.deepEqual(stored(parted[0]!.id)?.gridProvenance?.source, old);

    // An analyzer that fails costs the pair nothing but the ask.
    const failing = pair('tail-failing');
    tailAnswer = undefined;
    await prepare(failing);
    assert.equal(tailRequests.length, 4);
    assert.deepEqual(stored(failing[0]!.id)?.gridProvenance?.source, old);
    assert.equal(slot.analyzerJobActive('pick-time-grid'), false, 'the analyzer is let go every time');
  } finally {
    measureFixture = undefined;
    tailAnswer = undefined;
    tailRequests = [];
    current = previousSource;
    await updateSettings({ audio: { beatGridBackgroundPaused: paused }, transitions: { stemMixes } });
  }
});

test('Stem Beats persists optional evidence without refitting a valid hit', async () => {
  const id = 'stem-beats-evidence-roundtrip';
  const previous = current;
  const settings = await import('../src/settings.js');
  const old = settings.get().transitions;
  const downbeats = process.env.ANALYZE_DOWNBEATS;
  const fixture = JSON.parse(await readFile(new URL('./fixtures/stem-beats-evidence.json', import.meta.url), 'utf8'));
  await updateSettings({ transitions: { stemMixes: true } });
  current = fingerprint('a');
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  const gridBeats = Array.from({ length: 80 }, (_, i) => i * 500);
  measureFixture = async () => ({
    ...playbackGrid, durationMs: 40000, source: current, beatsMs: gridBeats,
    downbeatsMs: gridBeats.filter((_, i) => i % 4 === 0),
  });
  cueFixture = fixture.data.stem_beats_cues;
  db.upsertTrackMeta(id, { ...file, genres: ['House'] });
  db.requireDb().prepare('UPDATE tracks SET bpm = 120 WHERE id = ?').run(id);
  try {
    const { cachedStemBeatsCues, listStemBeatsCandidates } = await import('../src/music/whole-beat-grid.js');
    assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
    const before = cueRequests;
    assert.equal((await prepareStemBeatsCues(id)).outcome, 'measured');
    const cached = cachedStemBeatsCues(id);
    assert.ok(cached?.cues.outgoingEvidence);
    assert.equal(cached.cues.outgoingEvidence.entries[0].F, 37.5);
    assert.equal((await prepareStemBeatsCues(id)).outcome, 'reused');
    assert.equal(cueRequests, before + 1);
    const sql = db.requireDb();
    const saved = JSON.parse(sql.prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id = ?').pluck().get(id) as string);
    saved.outgoingEvidence.version = 999;
    sql.prepare('UPDATE stem_beats_cues SET cues_json = ? WHERE track_id = ?').run(JSON.stringify(saved), id);
    assert.equal(cachedStemBeatsCues(id)?.cues.outgoingEvidence, undefined);
    assert.ok(listStemBeatsCandidates().some(c => c.id === id && c.outgoingReady));
    assert.equal((await prepareStemBeatsCues(id)).outcome, 'reused');
    assert.equal(cueRequests, before + 1);
  } finally {
    cueFixture = undefined;
    measureFixture = undefined;
    current = previous;
    if (downbeats === undefined) delete process.env.ANALYZE_DOWNBEATS;
    else process.env.ANALYZE_DOWNBEATS = downbeats;
    await updateSettings({ transitions: { stemMixes: old.stemMixes } });
  }
});

test('Stem Beats queued enrichment preserves playable timing and reuses completed evidence', async t => {
  const settings = await import('../src/settings.js');
  const { queue } = await import('../src/broadcast/queue.js');
  const { cachedStemBeatsCues } = await import('../src/music/whole-beat-grid.js');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/stem-beats-enrichment.json', import.meta.url), 'utf8'));
  const ids = ['enrich-next', 'enrich-current', 'enrich-unpicked'];
  const previous = { current: queue.current, upcoming: queue.upcoming, source: current };
  const old = settings.get();
  const sql = db.requireDb();
  const raw = { cuePolicy: 3, incoming: [{ sourceSeconds: 1, bpm: 120, strength: 1,
    reason: 'opening', timingSource: 'fitted-grid' }], outgoing: fixture.natural.outgoing,
    extra: { keep: true } };
  current = fingerprint('a');
  const beats = Array.from({ length: 80 }, (_, i) => i * 500);
  measureFixture = async () => ({ ...playbackGrid, durationMs: 40000, source: current,
    beatsMs: beats, downbeatsMs: beats.filter((_, i) => i % 4 === 0) });
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  try {
    await settings.update({ audio: { wholeTrackBeatGrids: true, pickTimeHybrid: false,
      beatGridBackgroundPaused: false, analyzeQuietOnly: false }, transitions: { stemMixes: true } });
    for (const id of ids) {
      db.upsertTrackMeta(id, { ...file, duration: 200, filePath: 'Fixture/Fixture.flac' });
      assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
      const revision = sql.prepare('SELECT revision FROM whole_track_beat_grids WHERE track_id=?').pluck().get(id);
      sql.prepare('INSERT INTO stem_beats_cues VALUES (?,?,?)').run(id, revision, JSON.stringify(raw));
    }
    const at = new Date().toISOString();
    const item = (id: string) => ({ track: { id, duration: 200 }, queuedAt: at, startedAt: at, sent: true });
    queue.current = item(ids[1]);
    queue.upcoming = [item(ids[0])];
    let remaining: number | null = 150;
    t.mock.method(queue, 'remainingSecOnAir', () => remaining);
    let start!: () => void;
    let finish!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    enrichmentHandler = async () => { start(); await blocked; return fixture.natural; };
    const before = enrichmentCalls;
    remaining = null;
    await queue.maybePrepareQueuedBeatGrid();
    remaining = 89;
    await queue.maybePrepareQueuedBeatGrid();
    remaining = 90;
    await settings.update({ audio: { beatGridBackgroundPaused: true } });
    await queue.maybePrepareQueuedBeatGrid();
    await settings.update({ audio: { beatGridBackgroundPaused: false, analyzeQuietOnly: true } });
    await queue.maybePrepareQueuedBeatGrid();
    await settings.update({ audio: { analyzeQuietOnly: false } });
    const { tagger } = await import('../src/broadcast/tagger.js');
    tagger.running = true;
    try { await queue.maybePrepareQueuedBeatGrid(); } finally { tagger.running = false; }
    assert.equal(enrichmentCalls, before);
    remaining = 150;
    const pending = queue.maybePrepareQueuedBeatGrid();
    await Promise.race([started, pending.then(() => assert.fail('enrichment did not start'))]);
    // Reads and repeated ticks stay nonblocking while the response is held.
    assert.deepEqual(cachedStemBeatsCues(ids[0])?.cues.outgoing, raw.outgoing);
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(enrichmentCalls, before + 1);
    const originalNext = queue.upcoming[0];
    queue.upcoming = [item('different-occurrence')];
    finish();
    await pending;
    assert.equal(cachedStemBeatsCues(ids[0])?.cues.outgoingEvidence, undefined, 'changed queue discards result');
    queue.upcoming = [originalNext];
    enrichmentHandler = async () => fixture.natural;
    await queue.maybePrepareQueuedBeatGrid();
    assert.ok(cachedStemBeatsCues(ids[0])?.cues.outgoingEvidence);
    const read = (id: string) => JSON.parse(sql.prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id=?').pluck().get(id) as string);
    const updated = read(ids[0]);
    delete updated.outgoingEvidence;
    assert.deepEqual(updated, raw);
    enrichmentHandler = async () => fixture.natural;
    await queue.maybePrepareQueuedBeatGrid();
    assert.ok(cachedStemBeatsCues(ids[1])?.cues.outgoingEvidence, 'current is not starved by covered next');
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(enrichmentCalls, before + 3);
    await settings.update({ audio: { pickTimeHybrid: true } });
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(enrichmentCalls, before + 3);
    assert.deepEqual(read(ids[2]), raw, 'unpicked rows are untouched');
  } finally {
    enrichmentHandler = undefined;
    measureFixture = undefined;
    current = previous.source;
    queue.current = previous.current;
    queue.upcoming = previous.upcoming;
    await settings.update({ audio: { wholeTrackBeatGrids: old.audio.wholeTrackBeatGrids,
      pickTimeHybrid: old.audio.pickTimeHybrid, beatGridBackgroundPaused: old.audio.beatGridBackgroundPaused,
      analyzeQuietOnly: old.audio.analyzeQuietOnly }, transitions: { stemMixes: old.transitions.stemMixes } });
    for (const id of ids) {
      sql.prepare('DELETE FROM stem_beats_cues WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM whole_track_beat_grids WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
    }
  }
});

test('Stem Beats enrichment rejects stale, conflicting and unsupported writes', async () => {
  const settings = await import('../src/settings.js');
  const { prepareQueuedCueEnrichment } = await import('../src/music/whole-beat-grid.js');
  const slot = await import('../src/music/analyzer-job-slot.js');
  const handle = await import('../src/music/library-db/handle.js');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/stem-beats-enrichment.json', import.meta.url), 'utf8'));
  const cases = ['ordinary', 'reordered', 'duplicate', 'filtered', 'old', 'partial', 'newer', 'source',
    'revision', 'raw', 'owner', 'deadline', 'claim', 'claim-next', 'nonce', 'capability', 'rollback', 'timeout'];
  const ids = cases.map(c => 'enrich-case-' + c);
  const sql = db.requireDb();
  const old = settings.get();
  const previous = current;
  current = fingerprint('a');
  const beats = Array.from({ length: 80 }, (_, i) => i * 500);
  measureFixture = async () => ({ ...playbackGrid, durationMs: 40000, source: current,
    beatsMs: beats, downbeatsMs: beats.filter((_, i) => i % 4 === 0) });
  const raw = { cuePolicy: 3, incoming: [], outgoing: fixture.natural.outgoing, extra: 'keep' };
  const getRaw = (id: string) => sql.prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id=?').pluck().get(id) as string;
  try {
    await settings.update({ audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: false,
      analyzeQuietOnly: false }, transitions: { stemMixes: true } });
    for (const id of ids) {
      db.upsertTrackMeta(id, { ...file, duration: 200, filePath: 'Fixture/Fixture.flac' });
      assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
      const rev = sql.prepare('SELECT revision FROM whole_track_beat_grids WHERE track_id=?').pluck().get(id);
      const row = structuredClone(raw);
      if (id.endsWith('ordinary')) row.outgoing = fixture.ordinary.outgoing;
      if (id.endsWith('filtered')) row.outgoing[0].timingValidated = false;
      sql.prepare('INSERT INTO stem_beats_cues VALUES (?,?,?)').run(id, rev, JSON.stringify(row));
    }
    const run = async (kind: string) => {
      const id = 'enrich-case-' + kind;
      let clock = Date.now();
      let capability = 'test-' + kind;
      const nonce = handle.getDbNonce();
      const io = {
        capability: () => capability,
        now: () => clock,
        fit: async () => {
          const payload = structuredClone(fixture.natural);
          if (kind === 'ordinary') return { status: 'ok', data: { stem_beats_cues: fixture.ordinary } };
          if (kind === 'reordered') payload.outgoing.reverse();
          if (kind === 'duplicate') payload.outgoing[1] = payload.outgoing[0];
          if (kind === 'filtered') {
            payload.outgoing[0].timingValidated = false;
            payload.outgoingEvidence.entries[0].timing.timingValidated = false;
          }
          if (kind === 'old') delete payload.operation;
          if (kind === 'partial') payload.outgoingEvidence.entries[0].levels.E = { reason: 'unavailable' };
          if (kind === 'raw') {
            const row = JSON.parse(getRaw(id)); row.extra = 'concurrent';
            sql.prepare('UPDATE stem_beats_cues SET cues_json=? WHERE track_id=?').run(JSON.stringify(row), id);
          }
          if (kind === 'revision') sql.prepare('UPDATE whole_track_beat_grids SET revision=? WHERE track_id=?').run('changed', id);
          if (kind === 'owner') sql.prepare('UPDATE stem_beats_enrichment_claims SET owner=? WHERE track_id=?').run('other', id);
          if (kind === 'deadline') clock += 10_001;
          if (kind === 'nonce') handle.setHandle({ nonce: 'changed' });
          if (kind === 'capability') capability = 'changed';
          if (kind === 'timeout') throw new Error('transport abandoned');
          return { status: 'ok', data: { stem_beats_cues: payload } };
        },
        source: async () => ({ status: 'ok', data: { beat_grid_source: kind === 'source' ? fingerprint('b') : current } }),
      };
      try { return await prepareQueuedCueEnrichment([{ id, duration: 200 }], () => true, io); }
      finally { if (kind === 'nonce') handle.setHandle({ nonce }); }
    };
    assert.equal(await run('ordinary'), 'completed');
    assert.equal(JSON.parse(getRaw(ids[0])).outgoingEvidence.entries[0].origin, 'ordinary');
    assert.equal(sql.prepare('SELECT count(*) FROM stem_beats_enrichment_claims').pluck().get(), 0);
    assert.equal(await run('filtered'), 'completed');
    const { cachedStemBeatsCues } = await import('../src/music/whole-beat-grid.js');
    assert.deepEqual(cachedStemBeatsCues('enrich-case-filtered')?.cues.outgoingEvidence?.entries.map(e => e.index), [0, 1]);
    const newer = JSON.parse(getRaw('enrich-case-newer')); newer.outgoingEvidence = { version: 99 };
    sql.prepare('UPDATE stem_beats_cues SET cues_json=? WHERE track_id=?').run(JSON.stringify(newer), 'enrich-case-newer');
    assert.equal(await run('newer'), 'idle');
    for (const kind of ['reordered', 'duplicate', 'old', 'partial', 'source', 'revision', 'raw', 'owner', 'deadline', 'nonce', 'capability']) {
      assert.notEqual(await run(kind), 'completed', kind);
      assert.equal(JSON.parse(getRaw('enrich-case-' + kind)).outgoingEvidence, undefined, kind);
    }
    // A second SQLite connection holds a claim. The upcoming claim must not starve current.
    const { default: Database } = await import('better-sqlite3');
    const other = new Database(sql.name);
    try {
      other.prepare('INSERT INTO stem_beats_enrichment_claims VALUES (?,?,?,?)')
        .run('enrich-case-claim', 'other', 'snapshot', Date.now() + 60_000);
      assert.equal(await run('claim'), 'idle');
      const io = {
        capability: () => 'shared-test', now: Date.now,
        fit: async () => ({ status: 'ok', data: { stem_beats_cues: fixture.natural } }),
        source: async () => ({ status: 'ok', data: { beat_grid_source: current } }),
      };
      assert.equal(await prepareQueuedCueEnrichment(
        ['enrich-case-claim', 'enrich-case-claim-next'].map(id => ({ id, duration: 200 })), () => true, io,
      ), 'completed');
      other.prepare('DELETE FROM stem_beats_enrichment_claims WHERE owner=?').run('other');
    } finally { other.close(); }
    assert.equal(slot.claimAnalyzerJob('pick-time-stems'), true);
    try { assert.equal(await run('rollback'), 'deferred'); } finally { slot.releaseAnalyzerJob('pick-time-stems'); }
    slot.prioritizeAnalyzerJob('pick-time-grid');
    try { assert.equal(slot.tryClaimCueEnrichment(), false); } finally { slot.cancelAnalyzerJobWait('pick-time-grid'); }
    assert.equal(slot.tryClaimCueEnrichment(), true);
    assert.equal(slot.claimAnalyzerJob('pick-time-grid'), false, 'surprise required work cannot preempt');
    slot.releaseAnalyzerJob('stem-cue-enrichment');
    assert.equal(slot.claimAnalyzerJob('pick-time-grid'), true);
    slot.releaseAnalyzerJob('pick-time-grid');
    sql.exec(`CREATE TRIGGER reject_enrichment BEFORE UPDATE ON stem_beats_cues
      WHEN NEW.track_id='enrich-case-rollback' BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
    try { assert.equal(await run('rollback'), 'failed'); } finally { sql.exec('DROP TRIGGER reject_enrichment'); }
    assert.equal(JSON.parse(getRaw('enrich-case-rollback')).outgoingEvidence, undefined);
    assert.equal(await run('timeout'), 'failed');
    assert.equal(await run('timeout'), 'deferred', 'unknown remote release blocks optional redispatch');
    assert.equal(slot.anyAnalyzerJobActive(), false, 'required slot is released');
    assert.equal(slot.claimAnalyzerJob('pick-time-grid'), true);
    slot.releaseAnalyzerJob('pick-time-grid');
  } finally {
    measureFixture = undefined;
    current = previous;
    await settings.update({ audio: { wholeTrackBeatGrids: old.audio.wholeTrackBeatGrids,
      beatGridBackgroundPaused: old.audio.beatGridBackgroundPaused, analyzeQuietOnly: old.audio.analyzeQuietOnly },
      transitions: { stemMixes: old.transitions.stemMixes } });
    for (const id of ids) {
      sql.prepare('DELETE FROM stem_beats_enrichment_claims WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM stem_beats_cues WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM whole_track_beat_grids WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
    }
  }
});

test('Stem Beats confirmed decode failure cools down only its snapshot; timeout remains uncertain', async () => {
  const settings = await import('../src/settings.js');
  const { prepareQueuedCueEnrichment, cachedStemBeatsCues } = await import('../src/music/whole-beat-grid.js');
  const { cueEnrichmentCapability, requestCueEnrichment, requestCueSource } = await import('../src/music/analyzer.js');
  const slot = await import('../src/music/analyzer-job-slot.js');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/stem-beats-enrichment.json', import.meta.url), 'utf8'));
  const ids = ['decode-failed', 'decode-other', 'decode-timeout', 'source-timeout', 'recovered'];
  const sql = db.requireDb();
  const old = settings.get();
  const previous = current;
  current = fingerprint('a');
  const beats = Array.from({ length: 80 }, (_, i) => i * 500);
  measureFixture = async () => ({ ...playbackGrid, durationMs: 40000, source: current,
    beatsMs: beats, downbeatsMs: beats.filter((_, i) => i % 4 === 0) });
  let clock = Date.now();
  let allowed = true;
  let sourceChecks = 0;
  const io = {
    capability: cueEnrichmentCapability, now: () => clock,
    fit: (id: string, grid: Parameters<typeof requestCueEnrichment>[1]) => requestCueEnrichment(id, grid, Date.now() + 10_000),
    source: (...args: Parameters<typeof requestCueSource>) => { sourceChecks++; return requestCueSource(...args); },
  };
  const run = (id: string) => prepareQueuedCueEnrichment([{ id, duration: 200 }], () => allowed, io);
  const read = (id: string) => sql.prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id=?').pluck().get(id) as string;
  const gridRow = (id: string) => sql.prepare('SELECT * FROM whole_track_beat_grids WHERE track_id=?').get(id);
  try {
    await settings.update({ audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: false,
      analyzeQuietOnly: false }, transitions: { stemMixes: true } });
    for (const id of ids) {
      db.upsertTrackMeta(id, { ...file, duration: 200, filePath: 'Fixture/Fixture.flac' });
      assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
      const rev = sql.prepare('SELECT revision FROM whole_track_beat_grids WHERE track_id=?').pluck().get(id);
      const row = { cuePolicy: 3, incoming: [], outgoing: fixture.natural.outgoing,
        outgoingEvidence: { version: 1, entries: [] }, extra: 'preserve partial' };
      sql.prepare('INSERT INTO stem_beats_cues VALUES (?,?,?)').run(id, rev, JSON.stringify(row));
    }
    const original = read(ids[0]);
    const grid = gridRow(ids[0]);
    const before = enrichmentCalls;
    let start!: () => void;
    let finish!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const held = new Promise<void>(resolve => { finish = resolve; });
    enrichmentFailure = { status: 'failed', code: 'recording_decode_failed', stage: 'decode', exitCode: 183 };
    enrichmentHandler = async () => { start(); await held; return {}; };
    const pending = run(ids[0]);
    await Promise.race([started, pending.then(() => assert.fail('decode did not start'))]);
    allowed = false;
    finish();
    assert.equal(await pending, 'failed');
    allowed = true;
    enrichmentHandler = undefined;
    assert.equal(read(ids[0]), original);
    assert.deepEqual(gridRow(ids[0]), grid);
    assert.ok(cachedStemBeatsCues(ids[0])?.cues.outgoing.length);
    assert.equal(sourceChecks, 0);
    assert.equal(sql.prepare('SELECT count(*) FROM stem_beats_enrichment_claims WHERE track_id=?').pluck().get(ids[0]), 0);
    assert.equal(slot.anyAnalyzerJobActive(), false);
    assert.equal(await run(ids[0]), 'idle');
    clock += 30 * 60_000 - 1;
    assert.equal(await run(ids[0]), 'idle');
    assert.equal(enrichmentCalls, before + 1);
    enrichmentFailure = undefined;
    enrichmentHandler = async () => fixture.natural;
    assert.equal(await run(ids[1]), 'completed', 'another recording can proceed');
    clock++;
    assert.equal(await run(ids[0]), 'completed', 'retry after the 30-minute cooldown');
    assert.equal(sourceChecks, 2);
    assert.ok(cachedStemBeatsCues(ids[0])?.cues.outgoingEvidence);

    // A transport timeout is unacknowledged even if the server later finishes.
    let release!: () => void;
    let entered!: () => void;
    const startedTimeout = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    enrichmentHandler = async () => { entered(); await wait; return fixture.natural; };
    const timeoutIO = { ...io, fit: (id: string, g: Parameters<typeof requestCueEnrichment>[1]) =>
      requestCueEnrichment(id, g, Date.now() + 250) };
    const timeout = prepareQueuedCueEnrichment([{ id: ids[2], duration: 200 }], () => true, timeoutIO);
    await Promise.race([startedTimeout, timeout.then(() => assert.fail('timeout request did not start'))]);
    const timeoutRaw = read(ids[2]);
    try { assert.equal(await timeout, 'failed'); } finally { release(); }
    assert.equal(read(ids[2]), timeoutRaw);
    assert.equal(slot.anyAnalyzerJobActive(), false);
    assert.equal(await run(ids[2]), 'deferred');
    assert.equal(slot.claimAnalyzerJob('pick-time-grid'), true);
    slot.releaseAnalyzerJob('pick-time-grid');
    // A different replica cannot prove release. Probes are single-flight and
    // rate limited, even when the cached backend keeps advertising support.
    cueStatus = 'unknown';
    const probes = cueStatusCalls;
    assert.equal(await run(ids[3]), 'deferred');
    await delay(30);
    assert.equal(await run(ids[3]), 'deferred');
    assert.equal(cueStatusCalls, probes + 1);
    cueStatus = 'completed';
    const realNow = Date.now;
    Date.now = () => realNow() + 31_000;
    try {
      assert.equal(await run(ids[3]), 'deferred');
      await delay(30);
    } finally { Date.now = realNow; }
    assert.equal(await run(ids[2]), 'idle', 'same snapshot retains its cooldown');
    cueStatus = 'running';
    let sourceEntered!: () => void;
    let sourceRelease!: () => void;
    const sourceStarted = new Promise<void>(resolve => { sourceEntered = resolve; });
    const sourceHeld = new Promise<void>(resolve => { sourceRelease = resolve; });
    sourceHandler = async () => { sourceEntered(); await sourceHeld; };
    const sourceIO = { ...io, source: (id: string) => requestCueSource(id, 'beat_grid_source', undefined, undefined, undefined, Date.now() + 250) };
    const sourcePending = prepareQueuedCueEnrichment([{ id: ids[3], duration: 200 }], () => true, sourceIO);
    await Promise.race([sourceStarted, sourcePending.then(() => assert.fail('source did not start'))]);
    try { assert.equal(await sourcePending, 'failed'); } finally { sourceRelease(); sourceHandler = undefined; }
    assert.equal(await run(ids[4]), 'deferred', 'source uncertainty also blocks dispatch');
    await delay(30);
    cueStatus = 'completed';
    Date.now = () => realNow() + 31_000;
    try {
      assert.equal(await run(ids[4]), 'deferred');
      await delay(30);
    } finally { Date.now = realNow; }
    assert.equal(await run(ids[4]), 'completed', 'a verified completion releases a different track');
  } finally {
    cueStatus = 'unknown';
    sourceHandler = undefined;
    enrichmentFailure = undefined;
    enrichmentHandler = undefined;
    measureFixture = undefined;
    current = previous;
    await settings.update({ audio: { wholeTrackBeatGrids: old.audio.wholeTrackBeatGrids,
      beatGridBackgroundPaused: old.audio.beatGridBackgroundPaused, analyzeQuietOnly: old.audio.analyzeQuietOnly },
      transitions: { stemMixes: old.transitions.stemMixes } });
    for (const id of ids) {
      sql.prepare('DELETE FROM stem_beats_enrichment_claims WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM stem_beats_cues WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM whole_track_beat_grids WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
    }
  }
});

test('required preparation takes the next turn after cue enrichment', async t => {
  const settings = await import('../src/settings.js');
  const grid = await import('../src/music/whole-beat-grid.js');
  const slot = await import('../src/music/analyzer-job-slot.js');
  const sql = db.requireDb();
  const old = settings.get();
  const previous = current;
  current = fingerprint('a');
  const beats = Array.from({ length: 80 }, (_, i) => i * 500);
  measureFixture = async () => ({ ...playbackGrid, durationMs: 40000, source: current,
    beatsMs: beats, downbeatsMs: beats.filter((_, i) => i % 4 === 0) });
  cueFixture = { incoming: [{ sourceSeconds: 1, bpm: 120, strength: 1, reason: 'opening', timingSource: 'fitted-grid' }], outgoing: [] };
  const ids = ['priority-cue', 'priority-grid', 'priority-pair', 'priority-expire', 'priority-leave', 'priority-pause', 'priority-filled', 'priority-enrich'];
  const track = (id: string) => ({ id, duration: 200 });
  try {
    await settings.update({ audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: false, analyzeQuietOnly: false },
      transitions: { stemMixes: true } });
    for (const id of ids) {
      db.upsertTrackMeta(id, { ...file, duration: 200, filePath: 'Fixture/Fixture.flac' });
      if (id !== 'priority-grid') assert.equal((await prepareWholeBeatGrid(id, 'cpu', true)).outcome, 'measured');
    }
    for (const id of ids.slice(0, 2)) {
      await t.test('background ' + id, async () => {
        const messages: string[] = [];
        const counts = [measured, cueRequests];
        assert.equal(slot.tryClaimCueEnrichment(), true);
        try {
          await grid.prepareQueuedWholeBeatGrid([track(id)], (_, m) => messages.push(m));
          assert.deepEqual([measured, cueRequests], counts);
          assert.equal(messages.length, 0);
        } finally {
          slot.releaseAnalyzerJob('stem-cue-enrichment');
          slot.cancelAnalyzerJobWait('pick-time-grid');
        }
        await grid.prepareQueuedWholeBeatGrid([track(id)]);
        assert.ok(sql.prepare('SELECT 1 FROM stem_beats_cues WHERE track_id=?').get(id), 'next tick must prepare cues');
      });
    }
    await t.test('selected pair waits for enrichment', async () => {
      assert.equal(slot.tryClaimCueEnrichment(), true);
      const before = cueRequests;
      const start = Date.now();
      let settled = false;
      const pending = grid.prepareStemPairEvidence([track(ids[2])], start + 5000, () => true)
        .finally(() => { settled = true; });
      try {
        await delay(220);
        assert.equal(settled, false);
        assert.equal(cueRequests, before);
        assert.equal(slot.tryClaimCueEnrichment(), false);
      } finally { slot.releaseAnalyzerJob('stem-cue-enrichment'); }
      await pending;
      assert.equal(cueRequests, before + 1);
      assert.ok(sql.prepare('SELECT 1 FROM stem_beats_cues WHERE track_id=?').get(ids[2]));
      console.log('bounded pair wait elapsed ms', Date.now() - start);
    });
    await t.test('wait exits without leaking priority on expiry, departure or pause', async () => {
      for (const mode of ['expire', 'leave', 'pause']) {
        assert.equal(slot.tryClaimCueEnrichment(), true);
        let adjacent = true;
        const pending = grid.prepareStemPairEvidence([track('priority-' + mode)],
          Date.now() + (mode === 'expire' ? 120 : 5000), () => adjacent);
        try {
          await delay(110);
          assert.equal(slot.analyzerJobWaiting('pick-time-grid'), true);
          if (mode === 'leave') adjacent = false;
          if (mode === 'pause') await settings.update({ audio: { beatGridBackgroundPaused: true } });
          await pending;
          assert.equal(slot.analyzerJobWaiting('pick-time-grid'), false);
        } finally {
          slot.releaseAnalyzerJob('stem-cue-enrichment');
          await settings.update({ audio: { beatGridBackgroundPaused: false } });
        }
      }
    });
    await t.test('another writer satisfies the row during the wait', async () => {
      assert.equal(slot.tryClaimCueEnrichment(), true);
      const before = cueRequests;
      const pending = grid.prepareStemPairEvidence([track('priority-filled')], Date.now() + 5000, () => true);
      try {
        await delay(120);
        const rev = sql.prepare('SELECT revision FROM whole_track_beat_grids WHERE track_id=?').pluck().get('priority-filled');
        sql.prepare('INSERT INTO stem_beats_cues VALUES (?,?,?)').run('priority-filled', rev,
          JSON.stringify({ ...cueFixture, cuePolicy: 3 }));
      } finally { slot.releaseAnalyzerJob('stem-cue-enrichment'); }
      await pending;
      assert.equal(cueRequests, before);
    });
    await t.test('held real enrichment yields and cannot overwrite required work', async () => {
      const fixture = JSON.parse(await readFile(new URL('./fixtures/stem-beats-enrichment.json', import.meta.url), 'utf8'));
      const rev = sql.prepare('SELECT revision FROM whole_track_beat_grids WHERE track_id=?').pluck().get('priority-enrich');
      sql.prepare('INSERT INTO stem_beats_cues VALUES (?,?,?)').run('priority-enrich',
        rev, JSON.stringify({ cuePolicy: 3, incoming: [], outgoing: fixture.natural.outgoing }));
      let finish!: () => void;
      let start!: () => void;
      const started = new Promise<void>(r => { start = r; });
      const held = new Promise<void>(r => { finish = r; });
      const before = cueRequests;
      const enrichment = grid.prepareQueuedCueEnrichment([track('priority-enrich')], () => true, {
        capability: () => 'priority-test', now: Date.now,
        fit: async () => { start(); await held; return { status: 'ok', data: { stem_beats_cues: fixture.natural } }; },
        source: async () => { assert.fail('required priority must prevent source verification'); },
      });
      await started;
      const pair = grid.prepareStemPairEvidence([track('priority-expire')], Date.now() + 5000, () => true);
      try {
        await delay(120);
        assert.equal(cueRequests, before);
        assert.equal(slot.tryClaimCueEnrichment(), false);
      } finally { finish(); }
      assert.equal(await enrichment, 'deferred');
      await pair;
      assert.equal(cueRequests, before + 1);
      const raw = JSON.parse(sql.prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id=?')
        .pluck().get('priority-enrich') as string);
      assert.equal(raw.outgoingEvidence, undefined);
      assert.equal(slot.analyzerJobWaiting('pick-time-grid'), false);
    });
  } finally {
    measureFixture = undefined; cueFixture = undefined; current = previous;
    slot.cancelAnalyzerJobWait('pick-time-grid');
    await settings.update({ audio: { wholeTrackBeatGrids: old.audio.wholeTrackBeatGrids,
      beatGridBackgroundPaused: old.audio.beatGridBackgroundPaused, analyzeQuietOnly: old.audio.analyzeQuietOnly },
      transitions: { stemMixes: old.transitions.stemMixes } });
    for (const id of ids) {
      sql.prepare('DELETE FROM stem_beats_cues WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM whole_track_beat_grids WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
    }
  }
});
