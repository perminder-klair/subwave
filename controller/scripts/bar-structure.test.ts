// The per-bar structure on whole-track grids (bar-structure.ts, whole-beat-grid.ts
// THE BAR STRUCTURE, library-db/bar-structure.ts): measured by the analyzer on
// the bar line Hot Mix trusts, stamped with it, read back only on it.
//
// Pinned here:
//   - a new grid gets its structure in the same preparation, after its drop, on
//     the line the drop placed; a caller on a deadline (a stem render) does not
//     wait for it;
//   - the bar-line Backfill measures it for grids already stored, without Beat
//     This; a grid whose bars are held is never asked for; what is settled
//     (measured, or unmeasurable with its reason) is not asked for again;
//   - a structure is read only on the very line it was measured on: a bar line
//     moved by a drop on the same grid, bars no longer trusted, or a grid
//     measured again leave it unread and due;
//   - failures are counted and stop after three on one line, a request that
//     died included; an analyzer that is gone ends the run;
//   - an analyzer that does not advertise the measurement still places the bar
//     lines, and is never asked for a structure;
//   - the row goes where its grid goes (prune, replaced file, ID adoption), on a
//     connection with foreign_keys off too;
//   - the percussion phase (percussion-phase-policy.ts) is measured with the
//     bars, by the controller itself, in the same preparation or run, and for
//     bars stored without it; it is cleared with its bars, and its own failures
//     stop after three without touching them;
//   - the count the show editor shows (countedBarLinesOwed) is the tracks that
//     run would take, before it, after it and after a grid changed;
//   - nothing is measured or read with whole-track grids off.
// Run: npm test -- bar-structure
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { hats, wavOf } from './test-utils/hats.js';
import { listen } from './test-utils/http.js';
import { encodeWholeBeatGrid } from '../src/music/beat-grid-codec.js';
import { barStructureSchema, beatThisModelSha256, BAR_STRUCTURE_VERSION } from '../src/schemas/beat-grid.js';

const state = createTempDir(join(tmpdir(), 'subwave-bar-structure-'));
process.env.STATE_DIR = state;
// The recordings: 128 s with hats 12 ms after every 120 BPM beat, or nothing.
const recording = wavOf(hats(Array.from({ length: 256 }, (_, i) => i * 0.5 + 0.012), 128));
let audible = true;
const music = await listen((req, res) => {
  if (!audible || !req.url?.includes('/stream')) { res.statusCode = 404; return void res.end(); }
  res.setHeader('Content-Length', recording.length);
  res.end(recording);
});
music.server.unref();
process.env.NAVIDROME_URL = music.url;
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';
delete process.env.ANALYZE_DOWNBEATS;

const BYTES = 123;
const source = { sha256: 'a'.repeat(64), bytes: BYTES, complete: true as const };
// 120 BPM, 256 beats. `agreeing`: every downbeat on beat 1, bars trusted.
// `halfBar`: the half-bar case, bars held until a drop places them.
const beatsMs = Array.from({ length: 256 }, (_, i) => i * 500);
const agreeing = Array.from({ length: 64 }, (_, j) => (j * 4 + 1) * 500);
const halfBar = Array.from({ length: 64 }, (_, j) => (j * 4 + (j % 8 < 5 ? 0 : 2)) * 500);
const threes = Array.from({ length: 85 }, (_, j) => j * 3 * 500);
const gridOf = (downbeatsMs: number[]) => ({
  status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
  modelSha256: beatThisModelSha256.small0[0], preprocessingVersion: 1, durationMs: 128_000, beatsMs, downbeatsMs, source,
});
const level = (n: number, v: number) => Array(n).fill(v) as number[];
const structureOf = (startMs: number, n = 63) => ({
  structure_version: BAR_STRUCTURE_VERSION, runs: [[startMs, 2_000_000, n]], kick: level(n, -0.5), kicks: level(n, 4), beatKicks: level(n, 15),
  bass: level(n, -3), mid: level(n, -2), high: level(n, -1), level: level(n, 0), melody: level(n, 12.5),
});

interface StructureRequest { source: unknown; beats_per_bar: number; decoded_ms: number; segments: Array<{ downbeatMs: number }> }
let capable: boolean | undefined = true;
let measureGrid = gridOf(agreeing);
let answer: ((g: StructureRequest) => object) | 'die' | 'gone' = 'die';
const measured = (g: StructureRequest) => ({ status: 'ok', data: { bar_structure: structureOf(g.segments[0].downbeatMs) } });
const requests: Array<{ facet: string; grid?: StructureRequest }> = [];
let down = false;
const sidecar = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const send = (value: object) => res.end(JSON.stringify(value));
  if (down) { res.statusCode = 503; return send({}); }
  if (req.url === '/health') return send({ ok: true, engines: ['analyze'], ...(capable === undefined ? {} : { analyze_bar_structure_capable: capable }) });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  const facet = payload.facets[0] as string;
  requests.push({ facet, grid: payload.bar_structure_grid });
  if (facet === 'bar_structure') {
    if (typeof answer === 'function') return send({ ok: true, facets: { bar_structure: answer(payload.bar_structure_grid) } });
    if (answer === 'gone') down = true;
    res.statusCode = 500;
    return send({ detail: 'worker died on http://music.example/rest/stream?t=SECRET' });
  }
  const data = facet === 'half_bar_drop' ? { half_bar_drop: { beatMs: 129 * 500, jumpDb: 20 } } : { whole_beat_grid: measureGrid, beat_grid_device: 'cpu' };
  return send({ ok: true, facets: { [facet]: { status: 'ok', data } } });
});
await new Promise<void>(resolve => sidecar.listen(0, '127.0.0.1', resolve));
process.env.ANALYZE_URL = `http://127.0.0.1:${(sidecar.address() as AddressInfo).port}`;

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const whole = await import('../src/music/whole-beat-grid.js');
const { countedBarLinesOwed, expireHotMixCensus, hotMixStructureFor, hotMixTempoCensus } = await import('../src/music/hot-mix-grid.js');
const backfill = await import('../src/music/beat-grid-backfill.js');
const { setPickProbe } = await import('../src/util/slice-yielder.js');
const { canonicalId } = await import('../src/music/id-canonical.js');
await db.open({ embeddingDim: 8 });
await settings.update({ audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: false } });
backfill._setBackfillPacingForTests({ waitMs: 5, yieldMs: 5 });

test.after(async () => {
  backfill._setBackfillPacingForTests(null);
  db.close();
  sidecar.closeAllConnections();
  await new Promise<void>(resolve => sidecar.close(() => resolve()));
  await removeTempDir(state);
});

const sql = () => db.requireDb();
const has = (id: string) => db.barStructureRow(id) !== undefined;
function store(id: string, downbeats: number[], extra: object = {}, bpm = 120) {
  db.upsertTrackMeta(id, { title: id, artist: 'Fixture', fileSize: BYTES });
  sql().prepare('UPDATE tracks SET bpm = ? WHERE id = ?').run(bpm, id);
  const { blob, encoding } = encodeWholeBeatGrid({ ...gridOf(downbeats), ...extra });
  sql().prepare(`INSERT INTO whole_track_beat_grids
    (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes) VALUES (?, ?, '{}', ?, ?, 'ready', ?)
    ON CONFLICT(track_id) DO UPDATE SET grid_blob = excluded.grid_blob, encoding_version = excluded.encoding_version`)
    .run(id, `rev-${id}`, blob, encoding, BYTES);
}
async function run(trackIds?: string[]) {
  requests.length = 0;
  assert.equal(backfill.startBeatGridBackfill(0, false, () => false, trackIds, false, undefined, false, false, true), true);
  for (let i = 0; i < 400 && backfill.beatGridStatus().job?.status === 'running'; i++) await delay(10);
  return backfill.beatGridStatus().job!;
}
const facets = () => requests.map(r => r.facet);
test.beforeEach(() => {
  sql().prepare('DELETE FROM whole_track_beat_grids').run();
  sql().prepare('DELETE FROM tracks').run();
  requests.length = 0;
  capable = true;
  down = false;
  answer = measured;
  audible = true;
  measureGrid = gridOf(agreeing);
});

test('a new grid gets its structure in the same preparation, on the line its drop placed', async () => {
  measureGrid = gridOf(halfBar);
  db.upsertTrackMeta('fresh', { title: 'Fresh', artist: 'Fixture', fileSize: BYTES });
  assert.equal((await whole.prepareWholeBeatGrid('fresh', 'cpu')).outcome, 'measured');
  assert.deepEqual(facets(), ['beat_grid', 'half_bar_drop', 'bar_structure']);
  const sent = requests[2].grid!;
  assert.deepEqual(sent.source, source);
  assert.deepEqual([sent.beats_per_bar, sent.decoded_ms, sent.segments.length], [4, 128_000, 1]);
  assert.equal(sent.segments[0].downbeatMs, 1000, 'the majority line moved two beats by the drop');
  const { side, structure } = hotMixStructureFor('fresh', null);
  assert.ok(side.ok && side.bars && structure.ok, JSON.stringify(structure));
  assert.deepEqual(structure.bars, structureOf(1000));
  assert.ok(structure.phase, 'its percussion phase with it');

  // A failure there never costs the grid.
  answer = 'die';
  db.upsertTrackMeta('fresh-fail', { title: 'Fail', artist: 'Fixture', fileSize: BYTES });
  assert.equal((await whole.prepareWholeBeatGrid('fresh-fail', 'cpu')).outcome, 'measured');
  assert.ok(whole.cachedWholeBeatGrid('fresh-fail'));

  // On a deadline the grid is all that is measured.
  requests.length = 0;
  measureGrid = gridOf(agreeing);
  db.upsertTrackMeta('hurried', { title: 'Hurried', artist: 'Fixture', fileSize: BYTES });
  assert.equal((await whole.prepareWholeBeatGrid('hurried', 'cpu', false, 'beat-grid', Date.now() + 5000)).outcome, 'measured');
  assert.deepEqual(facets(), ['beat_grid']);
});

test('the bar-line run measures stored grids once, places held bar lines first, and never runs Beat This', async () => {
  store('trusted', agreeing);
  store('half', halfBar);
  // Tempo far from the head and 40 % of its beats off the grid: nothing to trust.
  store('untrusted', agreeing, { beatsMs: beatsMs.map((t, i) => (i > 150 && i % 2 ? t + 200 : t)) }, 77);
  store('waltz', threes);
  answer = (g) => (g.beats_per_bar === 3 ? { status: 'unmeasurable', reason: 'odd-meter' } : measured(g));
  assert.equal(hotMixStructureFor('untrusted', 77).side.ok && (hotMixStructureFor('untrusted', 77).side as { bars: boolean }).bars, false);
  const job = await run();
  assert.equal(job.status, 'complete', JSON.stringify(job));
  assert.deepEqual([job.total, job.ready, job.skipped, job.failed, job.structuresMeasured], [3, 2, 1, 0, 2]);
  assert.deepEqual(facets().sort(), ['bar_structure', 'bar_structure', 'bar_structure', 'half_bar_drop']);
  assert.equal(hotMixStructureFor('trusted', 120).structure.ok, true);
  assert.equal(hotMixStructureFor('half', 120).structure.ok, true);
  assert.equal(has('untrusted'), false);
  assert.deepEqual(hotMixStructureFor('waltz', 120).structure, { ok: false, reason: 'bar structure unmeasurable (odd-meter)' });
  assert.equal((await run()).total, 0, 'everything settled');
});

test('a structure is read only on the bar line it was measured on', async () => {
  store('moved', halfBar, { halfBarDrop: { beatMs: 128 * 500, jumpDb: 20 }, kickBeats: undefined });
  await run();
  const first = hotMixStructureFor('moved', 120).structure;
  assert.ok(first.ok);
  assert.equal(first.bars.runs[0][0], 0);
  // The same grid and revision, its drop two beats on: the bar line moves.
  store('moved', halfBar, { halfBarDrop: { beatMs: 129 * 500, jumpDb: 20 } });
  assert.deepEqual(hotMixStructureFor('moved', 120).structure, { ok: false, reason: 'bar structure measured on another bar line' });
  assert.equal((await run()).structuresMeasured, 1, 'due again');
  const second = hotMixStructureFor('moved', 120).structure;
  assert.ok(second.ok && second.stamp !== first.stamp);
  assert.equal(second.bars.runs[0][0], 1000);
  // Bars no longer trusted (a weak drop): no line, nothing read, nothing due.
  store('moved', halfBar, { halfBarDrop: { beatMs: 129 * 500, jumpDb: 3 }, kickBeats: { anchorMs: 0, periodUs: 500_000, hits: '0'.repeat(256) } });
  assert.deepEqual(hotMixStructureFor('moved', 120).structure, { ok: false, reason: 'bar line not trusted' });
  assert.equal((await run()).total, 0);
  // The same line under another revision is another grid.
  store('again', agreeing);
  await run();
  const row = db.barStructureRow('again')!;
  sql().prepare("UPDATE whole_track_beat_grids SET revision = 'new' WHERE track_id = 'again'").run();
  assert.equal(has('again'), false, 'a grid measured again drops it');
  assert.equal(db.writeBarStructure('again', 'rev-again', row), false, 'an answer for the replaced grid is not stored');
  assert.equal(db.writeBarStructure('again', 'new', row), true);
  assert.equal(hotMixStructureFor('again', 120).structure.ok, false, 'its stamp names the old revision');
});

test('the percussion phase: measured in the bars\' windows without the analyzer, cleared with the bars, its failures its own', async () => {
  const phaseOf = (id: string) => {
    const { structure } = hotMixStructureFor(id, 120);
    assert.ok(structure.ok, JSON.stringify(structure));
    return structure.phase;
  };
  store('perc', agreeing);
  await run();
  const phase = phaseOf('perc')!;
  for (const w of [phase.open, phase.exit]) assert.ok(w && 'offsetMs' in w && Math.abs(w.offsetMs - 12) < 1.5, JSON.stringify(phase));
  assert.equal(phase.entry, null, 'its first hard kick is on bar 1');

  // Bars stored before without it: due, and the analyzer is not asked.
  sql().prepare("UPDATE track_bar_structures SET phase = NULL WHERE track_id = 'perc'").run();
  assert.equal(phaseOf('perc'), null);
  const job = await run();
  assert.deepEqual([job.total, job.ready, job.structuresMeasured, facets()], [1, 1, 0, []]);
  assert.deepEqual(phaseOf('perc'), phase);
  // Bars measured again clear it.
  const row = db.barStructureRow('perc')!;
  assert.equal(db.writeBarStructure('perc', 'rev-perc', row), true);
  assert.equal(phaseOf('perc'), null);

  // No audio: three attempts, and the bars stay read. Then it is left alone.
  audible = false;
  for (const failed of [1, 1, 1, 0]) assert.equal((await run()).failed, failed);
  assert.equal(phaseOf('perc'), null);
  // An answer for other bars is not stored.
  assert.equal(db.writePercussionPhase('perc', 'another line', '{}'), false);
});

test('failures are counted on their line, three at most, and name no URL', async () => {
  store('bad', agreeing);
  answer = 'die';
  for (const attempts of [1, 2, 3]) {
    const job = await run();
    assert.deepEqual([job.status, job.total, job.failed], ['complete', 1, 1]);
    assert.equal(db.barStructureRow('bad')!.attempts, attempts);
  }
  assert.doesNotMatch(db.barStructureRow('bad')!.reason!, /SECRET|music\.example/);
  assert.equal((await run()).total, 0, 'given up on this line');
  assert.match((hotMixStructureFor('bad', 120).structure as { reason: string }).reason, /^bar structure failed/);
  // A malformed answer is a failure too; a measurement clears the count.
  store('odd', agreeing);
  answer = () => ({ status: 'ok', data: { bar_structure: { ...structureOf(0), kick: [0] } } });
  assert.equal((await run()).failed, 1);
  answer = measured;
  assert.equal((await run()).structuresMeasured, 1);
  assert.deepEqual([db.barStructureRow('odd')!.status, db.barStructureRow('odd')!.attempts], ['ok', 0]);
});

test('an analyzer that is gone ends the run instead of failing every track left', async () => {
  store('a', agreeing);
  store('b', agreeing);
  answer = 'gone';
  const job = await run();
  assert.equal(job.status, 'failed', JSON.stringify(job));
  assert.match(job.error ?? '', /stopped answering/);
  assert.deepEqual([has('a'), has('b')], [true, false]);
});

test('an analyzer without the measurement still places bar lines and is never asked for it', async () => {
  for (const older of [undefined, false]) {
    capable = older;
    store('half', halfBar);
    store('trusted', agreeing);
    const job = await run();
    assert.deepEqual([job.status, job.total, job.clearDrops, job.structuresMeasured], ['complete', 1, 1, 0], JSON.stringify(job));
    db.upsertTrackMeta('fresh', { title: 'Fresh', artist: 'Fixture', fileSize: BYTES });
    assert.equal((await whole.prepareWholeBeatGrid('fresh', 'cpu', true)).outcome, 'measured');
    assert.equal(facets().includes('bar_structure'), false);
  }
  // Updated, the same controller uses it.
  capable = true;
  assert.equal((await run()).structuresMeasured, 3);
});

test('the row goes where its grid goes, with foreign_keys on or off', async () => {
  // An ID rotation pairs an old hex id with its re-encoding (canonicalId).
  const [old, loser] = ['0123456789abcdef0123456789abcdef', 'fedcba9876543210fedcba9876543210'];
  const [fresh, winner] = [canonicalId(old), canonicalId(loser)];
  const live = ['kept', 'replaced', fresh, winner];
  for (const fk of ['ON', 'OFF']) {
    for (const id of ['pruned', 'replaced', old, loser, winner, 'kept']) store(id, agreeing);
    db.upsertTrackMeta(fresh, { title: 'New', artist: 'Fixture', fileSize: BYTES });
    await run();
    const own = db.barStructureRow(winner)!.stamp;
    sql().pragma(`foreign_keys = ${fk}`);
    try {
      db.clearTrackAudio('replaced', 456);
      assert.equal(db.adoptRotatedIds(new Set([...live, 'pruned'])).adopted, 2);
      db.pruneMissingTracks(new Set(live));
    } finally {
      sql().pragma('foreign_keys = ON');
    }
    assert.deepEqual(sql().prepare('SELECT track_id FROM track_bar_structures ORDER BY track_id').pluck().all(), ['kept', fresh, winner].sort(), `foreign_keys ${fk}`);
    assert.equal(hotMixStructureFor(fresh, 120).structure.ok, true, 'carried, not measured again');
    assert.equal(db.barStructureRow(winner)!.stamp, own, 'the new id keeps its own');
    sql().prepare('DELETE FROM whole_track_beat_grids').run();
    sql().prepare('DELETE FROM tracks').run();
  }
});

test('the count of grids still wanting the bar-line run is the tracks that run would take', async () => {
  store('owed-agree', agreeing);
  store('owed-half', halfBar);
  store('owed-threes', threes);
  store('owed-wrong-head', agreeing, {}, 87);
  const ids = sql().prepare('SELECT track_id FROM whole_track_beat_grids').pluck().all() as string[];
  const due = () => ids.filter(id => whole.gridEvidenceDue(id, true)).length;
  const check = async (when: string) => {
    expireHotMixCensus();
    assert.equal(countedBarLinesOwed(), null, 'nothing is claimed before a count');
    await hotMixTempoCensus();
    assert.equal(countedBarLinesOwed(), due(), when);
    return due();
  };
  const before = await check('before the run');
  assert.ok(before >= 3, String(before));
  answer = measured;
  await run();
  assert.equal(countedBarLinesOwed(), null, 'a run that measured ends the last count');
  const after = await check('after the run');
  assert.ok(after <= before - 3, `${before} -> ${after}`);
  store('owed-agree', halfBar);
  assert.equal(await check('a grid stored again'), after + 1);
});

test('nothing is measured or read with whole-track grids off', async () => {
  store('off', agreeing);
  await run();
  requests.length = 0;
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  try {
    assert.equal(hotMixStructureFor('off', 120).structure.ok, false);
    assert.equal((await whole.prepareHalfBarDrop('off', 'beat-grid', true)).outcome, 'unavailable');
    assert.equal(requests.length, 0);
  } finally {
    await settings.update({ audio: { wholeTrackBeatGrids: true } });
  }
});

test('the answer schema: one value per bar of the runs, in every array', () => {
  assert.equal(barStructureSchema.safeParse(structureOf(0)).success, true);
  assert.equal(barStructureSchema.safeParse({ ...structureOf(0), runs: [[0, 2_000_000, 62]] }).success, false);
  assert.equal(barStructureSchema.safeParse({ ...structureOf(0), kicks: level(63, 5) }).success, false);
  assert.equal(barStructureSchema.safeParse({ ...structureOf(0), structure_version: 2 }).success, false);
});

test('a bar-line run of a list measures the tracks of the list that want it, and no other', async () => {
  capable = true;
  answer = measured;
  for (const id of ['mine', 'done', 'other']) store(id, agreeing);
  assert.equal((await whole.prepareHalfBarDrop('done', 'beat-grid', true)).outcome, 'measured');
  const job = await run(['done', 'mine', 'gone']);
  assert.deepEqual([job.kind, job.status, job.total, job.structuresMeasured, job.skipped], ['half-bar-drops', 'complete', 1, 1, 0]);
  assert.deepEqual([has('mine'), has('other')], [true, false]);
});

test('finding the tracks of a bar-line run never holds the event loop for a page', async () => {
  capable = false;
  // One page of long recordings, each a slow fit: read in one go it is one hold.
  const beats = Array.from({ length: 6000 }, (_, i) => i * 500);
  const ids = Array.from({ length: 40 }, (_, i) => `long-${i}`);
  for (const id of ids) store(id, beats.filter((_, b) => b % 4 === 1), { beatsMs: beats, durationMs: 3_000_000 });
  let asked = 0;
  setPickProbe(() => { asked++; return false; });
  for (const list of [undefined, ids]) {
    let longest = 0;
    let counting = true;
    const started = performance.now();
    let last = started;
    const turn = () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      if (counting) setImmediate(turn);
    };
    setImmediate(turn);
    assert.equal(backfill.startBeatGridBackfill(0, false, () => false, list, false, undefined, false, false, true), true);
    while (backfill.beatGridStatus().job?.status === 'running') await delay(1);
    counting = false;
    const job = backfill.beatGridStatus().job!;
    assert.deepEqual([job.status, job.total], ['complete', 0], 'trusted bars and no analyzer for the structure: nothing wanted');
    const took = performance.now() - started;
    assert.ok(longest < took / 3, `${list ? 'a list' : 'the library'}: held ${longest.toFixed(0)} ms of ${took.toFixed(0)} ms`);
    assert.ok(asked > 0, 'it asks whether the DJ is picking');
    asked = 0;
  }
});
