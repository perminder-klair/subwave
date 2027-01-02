// The half-bar drop on whole-track grids (whole-beat-grid.ts, THE HALF-BAR
// DROP): a grid whose downbeats split between beat 1 and beat 3 places its
// bar line from where the track's biggest low-end change lands, which the
// analyzer measures on the audio.
//
// Pinned here:
//   - a new grid in the half-bar case gets its drop in the same preparation,
//     asked over the line the controller's fit gives (grid-fit.ts
//     halfBarDropLine), and stores it; a grid outside the case never asks;
//     a failed drop request still saves the grid, without a drop;
//   - the drop-only Backfill (`halfBarDropsOnly`) measures grids already
//     stored: only the rows in the case without a drop, no Beat This request,
//     the beats and every other stored field unchanged, the revision kept
//     (Stem Beats cues keyed on it stay current), the fit now placing the bar
//     line; pausable like any Backfill run; an analyzer that does not know the
//     request stops the run;
//   - a 2-beat fit of 4/4 material is read in the half-bar case (grid-fit.ts,
//     THE TWO-BEAT FOLD), so the drop-only run takes it too; a 2/4 reading
//     is left alone;
//   - a weak drop is stored and leaves the bars held;
//   - the kicks on the same line (THE KICKS): asked in the same request for
//     every grid whose bars are held only for their downbeat phase (a new
//     grid too), stored with the line as `kickBeats`, read by the trust rules'
//     kick case; a grid held for its phase outside the half-bar case gets its
//     kicks and no drop; an analyzer that answers without them stops a run
//     that wants only the kicks;
//   - the admin route takes the run alone, with a limit.
// Run: npm test -- half-bar-drop
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { failingMusicServer } from './test-utils/http.js';
import { decodeWholeBeatGrid, encodeWholeBeatGrid } from '../src/music/beat-grid-codec.js';
import { fittedGridDecision } from '../src/music/fitted-grid-policy.js';
import { beatGridBackfillBodySchema, beatThisModelSha256 } from '../src/schemas/beat-grid.js';

const state = createTempDir(join(tmpdir(), 'subwave-half-bar-drop-'));
process.env.STATE_DIR = state;
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';
delete process.env.ANALYZE_DOWNBEATS;

const BYTES = 123;
const source = { sha256: 'a'.repeat(64), bytes: BYTES, complete: true as const };
// 120 BPM, 256 beats; downbeats on phase 0 in five bars of eight, phase 2 in
// the rest: the half-bar case, majority on phase 0.
const beatsMs = Array.from({ length: 256 }, (_, i) => i * 500);
const halfBarDownbeats = Array.from({ length: 64 }, (_, j) => (j * 4 + (j % 8 < 5 ? 0 : 2)) * 500);
const agreeingDownbeats = Array.from({ length: 64 }, (_, j) => (j * 4 + 1) * 500);
const gridOf = (downbeatsMs: number[]) => ({
  status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
  modelSha256: beatThisModelSha256.small0[0], preprocessingVersion: 1,
  durationMs: 128_000, beatsMs, downbeatsMs, source,
});

let measureGrid = gridOf(halfBarDownbeats);
let dropAnswer: object = { status: 'ok', data: { half_bar_drop: { beatMs: 129 * 500, jumpDb: 20.25 } } };
let unknownFacet = false;
// The kicks the sidecar answers when asked, per beat of the line it was sent
// (null: an analyzer from before the kicks, answering the drop alone).
let kicksFor: ((beats: number) => string) | null = (beats) => '0'.repeat(beats);
let blockDrop: Promise<void> | null = null;
let dropEntered: (() => void) | null = null;
const requests: Array<{ facet: string; line?: Record<string, unknown>; kicks?: unknown }> = [];
const sidecar = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const send = (value: object) => res.end(JSON.stringify(value));
  if (req.url === '/health') return send({ ok: true, engines: ['analyze'] });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  const facet = payload.facets[0] as string;
  requests.push({ facet, line: payload.half_bar_drop_line, kicks: payload.half_bar_drop_kicks });
  if (facet === 'half_bar_drop') {
    if (unknownFacet) return send({ ok: false, error: "unknown facet 'half_bar_drop' (known: head, loudness)" });
    dropEntered?.();
    if (blockDrop) await blockDrop;
    const answer = dropAnswer as { status: string; data?: { half_bar_drop?: object } };
    const kicks = payload.half_bar_drop_kicks === true && kicksFor && answer.data?.half_bar_drop
      ? kicksFor(payload.half_bar_drop_line.lastK + 1) : null;
    return send({ ok: true, facets: { half_bar_drop: kicks ? { ...answer, data: { half_bar_drop: { ...answer.data!.half_bar_drop, kicks } } } : answer } });
  }
  if (facet === 'beat_grid') {
    return send({ ok: true, facets: { beat_grid: { status: 'ok', data: { whole_beat_grid: measureGrid, beat_grid_device: 'cpu' } } } });
  }
  return send({ ok: true, facets: { [facet]: { status: 'ok', data: { beat_grid_source: source } } } });
});
await new Promise<void>(resolve => sidecar.listen(0, '127.0.0.1', resolve));
process.env.ANALYZE_URL = `http://127.0.0.1:${(sidecar.address() as AddressInfo).port}`;

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const { cachedWholeBeatGrid, gridEvidenceDue, prepareWholeBeatGrid } = await import('../src/music/whole-beat-grid.js');
const fitted = await import('../src/music/fitted-grid.js');
const backfill = await import('../src/music/beat-grid-backfill.js');
await db.open({ embeddingDim: 8 });
await settings.update({ audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: false } });
backfill._setBackfillPacingForTests({ waitMs: 10, yieldMs: 10 });

test.after(async () => {
  backfill._setBackfillPacingForTests(null);
  db.close();
  sidecar.closeAllConnections();
  await new Promise<void>(resolve => sidecar.close(() => resolve()));
  await removeTempDir(state);
});

const sql = () => db.requireDb();
const rowOf = (id: string) => sql().prepare(
  'SELECT revision, grid_json AS gridJson, grid_blob AS gridBlob, encoding_version AS encodingVersion FROM whole_track_beat_grids WHERE track_id = ?',
).get(id) as { revision: string; gridJson: string | null; gridBlob: Buffer | null; encodingVersion: number | null };
const rawOf = (id: string) => {
  const r = rowOf(id);
  return decodeWholeBeatGrid(r.gridJson, r.gridBlob, r.encodingVersion) as Record<string, unknown>;
};
const fitOf = (id: string) => {
  const result = fitted.fittedGridForRow({ trackId: id, ...rowOf(id) });
  assert.ok(result.ok);
  return result.grid;
};
const phaseOf = (g: ReturnType<typeof fitOf>) => {
  const m = g.segments[0];
  return Math.round((m.downbeatMs! - m.anchorMs) / (m.periodUs / 1000)) % 4;
};
// A grid stored as an earlier version stored it: no drop, format 1 here so
// the rewrite's format change is seen too, plus a field this version does not
// know, which must survive the rewrite.
function storeOld(id: string, grid: { beatsMs: number[]; downbeatsMs: number[] } & Record<string, unknown>, encoding: 1 | 2 = 1) {
  db.upsertTrackMeta(id, { title: id, artist: 'Fixture', fileSize: BYTES });
  const { blob, encoding: enc } = encodeWholeBeatGrid({ ...grid, futureField: 'kept' }, encoding);
  sql().prepare(`INSERT OR REPLACE INTO whole_track_beat_grids
    (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes, model, model_sha256, measured_at)
    VALUES (?, ?, '{}', ?, ?, 'ready', ?, 'small0', ?, '2026-01-01T00:00:00.000Z')`)
    .run(id, `rev-${id}`, blob, enc, BYTES, beatThisModelSha256.small0[0]);
}
async function runDrops(limit = 0) {
  assert.equal(backfill.startBeatGridBackfill(limit, false, () => false, undefined, false, undefined, false, false, true), true);
  for (let i = 0; i < 300 && backfill.beatGridStatus().job?.status === 'running'; i++) await delay(10);
  return backfill.beatGridStatus().job!;
}

test('a new grid in the half-bar case gets its drop in the same preparation; outside the case none is asked', async () => {
  db.upsertTrackMeta('fresh-half', { title: 'Fresh', artist: 'Fixture', fileSize: BYTES });
  requests.length = 0;
  const half = await prepareWholeBeatGrid('fresh-half', 'cpu');
  assert.equal(half.outcome, 'measured');
  assert.deepEqual(requests.map(r => r.facet), ['beat_grid', 'half_bar_drop']);
  // The line the analyzer walks: the fitted main segment, with the grid's source.
  const line = requests[1].line!;
  assert.deepEqual(line.source, source);
  assert.ok(Math.abs((line.anchorS as number) - 0) < 1e-9 && Math.abs((line.periodS as number) - 0.5) < 1e-9, JSON.stringify(line));
  assert.equal(line.lastK, 255);
  assert.deepEqual(cachedWholeBeatGrid('fresh-half')?.halfBarDrop, { beatMs: 129 * 500, jumpDb: 20.25 });
  // Its bars are held only for their downbeat phase until the drop is read:
  // the kicks are asked on the same line, in the same request, and stored
  // with it.
  assert.equal(requests[1].kicks, true);
  assert.deepEqual(cachedWholeBeatGrid('fresh-half')?.kickBeats, { anchorMs: 0, periodUs: 500_000, hits: '0'.repeat(256) });
  const g = fitOf('fresh-half');
  assert.equal(g.downbeatPhase, 'drop');
  assert.equal(phaseOf(g), 2, 'drop one beat after the majority: the bar line moves two beats');
  assert.equal(fittedGridDecision(g).bars, true);

  measureGrid = gridOf(agreeingDownbeats);
  db.upsertTrackMeta('fresh-agree', { title: 'Agree', artist: 'Fixture', fileSize: BYTES });
  requests.length = 0;
  try {
    assert.equal((await prepareWholeBeatGrid('fresh-agree', 'cpu')).outcome, 'measured');
  } finally {
    measureGrid = gridOf(halfBarDownbeats);
  }
  assert.deepEqual(requests.map(r => r.facet), ['beat_grid'], 'outside the half-bar case no drop is measured');
  assert.equal('halfBarDrop' in rawOf('fresh-agree'), false);
});

test('a grid measured at pick time never asks for its drop; the drop-only path measures it later', async () => {
  db.upsertTrackMeta('pick-half', { title: 'Pick', artist: 'Fixture', fileSize: BYTES });
  requests.length = 0;
  assert.equal((await prepareWholeBeatGrid('pick-half', 'cpu', false, 'pick-time-grid')).outcome, 'measured');
  assert.deepEqual(requests.map(r => r.facet), ['beat_grid'], 'no second read of the recording before a seam');
  assert.equal('halfBarDrop' in rawOf('pick-half'), false);
  assert.equal(gridEvidenceDue('pick-half'), true);
});

test('a failed drop request still saves the grid, without a drop: its bars stay held', async () => {
  db.upsertTrackMeta('fresh-fail', { title: 'Fail', artist: 'Fixture', fileSize: BYTES });
  const saved = dropAnswer;
  dropAnswer = { status: 'failed', reason: 'decode failed' };
  try {
    assert.equal((await prepareWholeBeatGrid('fresh-fail', 'cpu')).outcome, 'measured');
  } finally {
    dropAnswer = saved;
  }
  assert.equal('halfBarDrop' in rawOf('fresh-fail'), false);
  const g = fitOf('fresh-fail');
  assert.equal(g.downbeatPhase, null);
  assert.equal(fittedGridDecision(g).bars, false);
});

test('the drop-only run measures stored grids in the case, keeps beats and revision, and the fit moves', async () => {
  sql().prepare('DELETE FROM tracks').run();
  sql().prepare('DELETE FROM whole_track_beat_grids').run();
  storeOld('old-half', gridOf(halfBarDownbeats));
  storeOld('old-agree', gridOf(agreeingDownbeats));
  storeOld('old-done', { ...gridOf(halfBarDownbeats), halfBarDrop: { beatMs: 64_000, jumpDb: 18 } }, 2);
  const before = rowOf('old-half');
  const rawBefore = rawOf('old-half');
  const fitBefore = fitOf('old-half');
  assert.equal(fitBefore.downbeatPhase, null, 'a stored grid without a drop: bars held');
  assert.equal(fittedGridDecision(fitBefore).bars, false);
  // A Stem Beats cue row keyed on the revision stays current.
  if (db.stemBeatsCuesReady()) {
    sql().prepare('INSERT OR REPLACE INTO stem_beats_cues (track_id, grid_revision, cues_json) VALUES (?, ?, ?)')
      .run('old-half', before.revision, '{}');
  }
  const doneBefore = rowOf('old-done');

  requests.length = 0;
  const job = await runDrops();
  assert.equal(job.status, 'complete', JSON.stringify(job));
  assert.equal(job.kind, 'half-bar-drops');
  assert.equal(job.total, 1, 'only the grid in the case without a drop');
  assert.equal(job.ready, 1);
  assert.equal(job.clearDrops, 1);
  assert.deepEqual(requests.map(r => r.facet), ['half_bar_drop'], 'no Beat This request');

  const after = rowOf('old-half');
  assert.equal(after.revision, before.revision, 'the revision stays: the beats did not change');
  assert.equal(after.encodingVersion, 2);
  const rawAfter = rawOf('old-half');
  assert.deepEqual(rawAfter, {
    ...rawBefore, halfBarDrop: { beatMs: 129 * 500, jumpDb: 20.25 }, kickBeats: { anchorMs: 0, periodUs: 500_000, hits: '0'.repeat(256) },
  }, 'every stored field and beat as before, the drop and the kicks added');
  if (db.stemBeatsCuesReady()) {
    assert.equal(sql().prepare('SELECT grid_revision FROM stem_beats_cues WHERE track_id = ?').pluck().get('old-half'), before.revision);
  }
  const fitAfter = fitOf('old-half');
  assert.equal(fitAfter.downbeatPhase, 'drop', 'the memo missed: the stored bytes moved');
  assert.equal(phaseOf(fitAfter), 2);
  assert.equal(fittedGridDecision(fitAfter).bars, true);
  assert.equal(fitAfter.bpm, fitBefore.bpm, 'the tempo never moves');
  assert.deepEqual(rowOf('old-done'), doneBefore, 'a grid with its drop is left alone');
  assert.equal('halfBarDrop' in rawOf('old-agree'), false, 'a grid outside the case is left alone');

  // Nothing left: a second run finds no work.
  requests.length = 0;
  assert.equal((await runDrops()).total, 0);
  assert.equal(requests.length, 0);
});

test('the drop-only run also takes a 2-beat fit of 4/4 material (the two-beat fold), never a 2/4 reading', async () => {
  // Downbeats on beats 0, 2 and 4 of every 8: the fit settles on 2 beats a
  // bar; read in fours it is the half-bar case. A downbeat every 2 beats is a
  // 2/4 reading and stays one.
  const pattern = (ks: number[], unit: number) => beatsMs.filter((_, i) => ks.includes(i % unit));
  storeOld('old-two', gridOf(pattern([0, 2, 4], 8)));
  storeOld('old-twofour', gridOf(pattern([0], 2)));
  const before = fitOf('old-two');
  assert.equal(before.twoBeatFolded, true);
  assert.equal(before.beatsPerBar, 4);
  assert.equal(fittedGridDecision(before).halfBarHeld, true);
  assert.equal(fitOf('old-twofour').beatsPerBar, 2);
  requests.length = 0;
  const job = await runDrops();
  assert.equal(job.status, 'complete', JSON.stringify(job));
  assert.equal(job.total, 1, 'the folded grid only');
  assert.deepEqual(requests.map(r => r.facet), ['half_bar_drop']);
  assert.equal(requests[0].line!.lastK, 255);
  const after = fitOf('old-two');
  assert.equal(after.downbeatPhase, 'drop');
  assert.equal(phaseOf(after), 2, 'drop one beat after the majority: the bar line moves two beats');
  assert.equal(fittedGridDecision(after).bars, true);
  assert.equal('halfBarDrop' in rawOf('old-twofour'), false);
});

test('a weak drop is stored and leaves the bars held', async () => {
  storeOld('weak-half', gridOf(halfBarDownbeats));
  const saved = dropAnswer;
  dropAnswer = { status: 'ok', data: { half_bar_drop: { beatMs: 129 * 500, jumpDb: 14.99 } } };
  try {
    const job = await runDrops();
    assert.equal(job.ready, 1);
    assert.equal(job.clearDrops, 0);
  } finally {
    dropAnswer = saved;
  }
  assert.deepEqual(rawOf('weak-half').halfBarDrop, { beatMs: 129 * 500, jumpDb: 14.99 });
  const g = fitOf('weak-half');
  assert.equal(g.downbeatPhase, 'majority');
  assert.equal(phaseOf(g), 0);
  assert.equal(fittedGridDecision(g).bars, false);
});

// Downbeats on three phases (agreement 0.5, half-bar share 0.75): bars held
// for their downbeat phase, outside the half-bar case.
const splitDownbeats = Array.from({ length: 64 }, (_, j) => (j * 4 + [0, 2, 1, 2][(j >> 2) % 4]) * 500);
// The kick back after each break on beat 0 (6 quiet bars, the entry, 8 full
// bars, per cycle): two beats from the fitted line, which sits on beat 2.
const kicksTwoOn = (beats: number) => Array.from({ length: beats }, (_, b) => (b % 60 >= 24 && b % 60 < 56 ? '1' : '0')).join('');

test('the drop-only run also measures the kicks of a grid held for its downbeat phase, without a drop', async () => {
  sql().prepare('DELETE FROM tracks').run();
  sql().prepare('DELETE FROM whole_track_beat_grids').run();
  storeOld('split', gridOf(splitDownbeats));
  storeOld('split-done', { ...gridOf(splitDownbeats), kickBeats: { anchorMs: 0, periodUs: 500_000, hits: '0'.repeat(256) } }, 2);
  const before = fitOf('split');
  assert.ok(before.downbeatAgreement! < 0.75 && before.downbeatHalfbar! < 0.9, JSON.stringify(before));
  assert.equal(fittedGridDecision(before, null, { barsFromKicks: true }).kick?.verdict, 'unmeasured');
  const doneBefore = rowOf('split-done');
  const saved = kicksFor;
  kicksFor = kicksTwoOn;
  requests.length = 0;
  try {
    const job = await runDrops();
    assert.equal(job.status, 'complete', JSON.stringify(job));
    assert.equal(job.total, 1, 'the grid with kicks measured is left alone');
    assert.equal(job.kicksMeasured, 1);
    assert.equal(job.clearDrops, 0);
  } finally {
    kicksFor = saved;
  }
  assert.deepEqual(requests.map(r => [r.facet, r.kicks]), [['half_bar_drop', true]]);
  assert.equal(requests[0].line!.lastK, 255);
  const raw = rawOf('split');
  assert.equal('halfBarDrop' in raw, false, 'outside the half-bar case no drop is stored');
  assert.deepEqual(raw.kickBeats, { anchorMs: 0, periodUs: 500_000, hits: kicksTwoOn(256) });
  assert.equal(rowOf('split').revision, `rev-split`);
  assert.deepEqual(rowOf('split-done'), doneBefore);
  // The trust rules read them: with the kick case on, the line moves two beats.
  const after = fitOf('split');
  assert.equal(after.kickBeats?.hits, kicksTwoOn(256));
  const d = fittedGridDecision(after, null, { barsFromKicks: true });
  assert.deepEqual([d.bars, d.kick?.verdict, d.kick?.shift], [true, 'accepted', 2]);
  assert.equal(fittedGridDecision(after).bars, false, 'off: held as before');
  assert.equal((await runDrops()).total, 0, 'nothing left');
});

test('kicks wanted alone from an analyzer that does not measure them: the run stops with a reason', async () => {
  storeOld('split-old', gridOf(splitDownbeats));
  const saved = kicksFor;
  kicksFor = null;
  try {
    const job = await runDrops();
    assert.equal(job.status, 'failed', JSON.stringify(job));
    assert.match(job.error ?? '', /does not measure the kicks/);
  } finally {
    kicksFor = saved;
  }
  assert.equal('kickBeats' in rawOf('split-old'), false);
  assert.equal((await runDrops()).ready, 1, 'a current analyzer measures it');
});

test('the drop-only run pauses between tracks, and an analyzer without the request stops it', async () => {
  storeOld('pause-a', gridOf(halfBarDownbeats));
  storeOld('pause-b', gridOf(halfBarDownbeats));
  let release!: () => void;
  blockDrop = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { dropEntered = resolve; });
  try {
    assert.equal(backfill.startBeatGridBackfill(0, false, () => false, undefined, false, undefined, false, false, true), true);
    await entered;
    assert.equal(backfill.pauseBeatGridBackfill(true), true);
  } finally {
    dropEntered = null;
    blockDrop = null;
    release();
  }
  for (let i = 0; i < 150 && !backfill.beatGridStatus().job?.waiting; i++) await delay(10);
  const paused = backfill.beatGridStatus().job!;
  assert.equal(paused.waiting, true);
  assert.equal(paused.ready, 1, 'the track in flight finished, the next waits');
  assert.equal(backfill.pauseBeatGridBackfill(false), true);
  for (let i = 0; i < 300 && backfill.beatGridStatus().job?.status === 'running'; i++) await delay(10);
  assert.equal(backfill.beatGridStatus().job?.ready, 2);

  storeOld('old-analyzer', gridOf(halfBarDownbeats));
  unknownFacet = true;
  try {
    const job = await runDrops();
    assert.equal(job.status, 'failed');
    assert.match(job.error ?? '', /update the analyzer/);
  } finally {
    unknownFacet = false;
  }
  assert.equal('halfBarDrop' in rawOf('old-analyzer'), false);
});

test('the admin body: the drop-only run is a flag beside the limit', () => {
  assert.deepEqual(beatGridBackfillBodySchema.parse({ halfBarDropsOnly: true, limit: 0 }),
    { halfBarDropsOnly: true, limit: 0, refresh: false });
  assert.equal(beatGridBackfillBodySchema.safeParse({ halfBarDropsOnly: 'yes' }).success, false);
});
