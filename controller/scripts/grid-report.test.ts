// `npm run grid-report` (scripts/grid-report.ts) and the on-read fit it uses
// (src/music/fitted-grid.ts), on a temp library seeded with whole-track grids.
//
// Pinned here:
//   - every `ready` grid is decoded through the shared decoder (format 2 blob
//     and format 0 JSON alike), fitted and judged; a `sparse` grid is skipped;
//     an unreadable row is counted, never thrown;
//   - the half-bar case comes out with its bars held (no drop on a stored
//     grid), a 2-beat fit of 4/4 material counted as read in that case, a
//     drifting tempo as no-steady-grid;
//   - the report never writes: the database file is byte-identical after;
//   - --limit, --json, and a refused bad argument;
//   - --bars-on-main-segment: a clean main body held on coverage has its bars
//     trusted with it, and the counts name that grid either way;
//   - --bars-from-kicks: a grid held for its downbeat phase whose stored
//     kicks confirm its line has its bars trusted with it; the kick verdicts
//     are counted either way;
//   - the memo: keyed on (track id, revision), bounded, and missed when the
//     row's stored bytes move under the same revision (a half-bar drop added).
// Run: npm test -- grid-report

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-grid-report-'));
process.env.STATE_DIR = state;

const db = await import('../src/music/library-db.js');
const { encodeWholeBeatGrid } = await import('../src/music/beat-grid-codec.js');
const { beatThisModelSha256 } = await import('../src/schemas/beat-grid.js');
const { main, gridReport, parseGridReportArgs } = await import('./grid-report.js');
const fitted = await import('../src/music/fitted-grid.js');

await db.open({ embeddingDim: 8 });
const dbPath = join(state, 'library.db');

const grid = (beatsMs: number[], downbeatsMs: number[], durationMs: number) => ({
  status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'final0',
  modelSha256: beatThisModelSha256.final0[0], preprocessingVersion: 1,
  durationMs, beatsMs, downbeatsMs, source: { sha256: 'a'.repeat(64), bytes: 1000, complete: true },
});

// A steady 125 BPM 4/4 track, bars on every fourth beat.
const steadyBeats = Array.from({ length: 600 }, (_, i) => 200 + i * 480);
const steady = grid(steadyBeats, steadyBeats.filter((_, i) => i % 4 === 0), 290_000);
// The half-bar case: 120 BPM, downbeats on phase 0 in five bars of eight and
// on phase 2 in the rest.
const halfBeats = Array.from({ length: 256 }, (_, i) => i * 500);
const half = grid(halfBeats, Array.from({ length: 64 }, (_, j) => (j * 4 + (j % 8 < 5 ? 0 : 2)) * 500), 128_000);
// No steady pulse: beats spreading apart.
const scatteredBeats = Array.from({ length: 60 }, (_, i) => Math.round(1000 * Math.sqrt(i) * 7.3));
const scattered = grid(scatteredBeats, [scatteredBeats[0], scatteredBeats[4]], 60_000);
// A clean 120 BPM main body with an extra off-beat detection after every third
// beat from beat 16: coverage under 0.8, residual 0, the body on the whole
// track. Its tempo refines the stored 118.
const mainBeats = Array.from({ length: 400 }, (_, i) => i * 500);
const mainExtras = mainBeats.filter((_, i) => i >= 16 && i % 3 === 0).map((t) => t + 250);
const mainBody = grid([...mainBeats, ...mainExtras].sort((x, y) => x - y), mainBeats.filter((_, i) => i % 4 === 0), 200_000);

const sql = db.requireDb();
const putTrack = sql.prepare('INSERT INTO tracks (id, title, artist, bpm) VALUES (?, ?, ?, ?)');
const putGrid = sql.prepare(`INSERT INTO whole_track_beat_grids
  (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes, model, model_sha256, measured_at)
  VALUES (?, 'r1', ?, ?, ?, ?, 1000, 'final0', ?, '2026-12-01T00:00:00Z')`);
const sha = beatThisModelSha256.final0[0];
putTrack.run('t1-steady', 'Steady', 'Artist A', 123.05);
const blob = encodeWholeBeatGrid(steady);
assert.equal(blob.encoding, 2);
putGrid.run('t1-steady', '{}', blob.blob, 2, 'ready', sha);
putTrack.run('t2-half', 'Half', 'Artist B', 120);
putGrid.run('t2-half', JSON.stringify(half), null, 0, 'ready', sha);
putTrack.run('t3-scattered', 'Scattered', 'Artist C', null);
putGrid.run('t3-scattered', JSON.stringify(scattered), null, 0, 'ready', sha);
putTrack.run('t4-broken', 'Broken', 'Artist D', 100);
putGrid.run('t4-broken', 'not json', null, 0, 'ready', sha);
putTrack.run('t5-sparse', 'Sparse', 'Artist E', 100);
putGrid.run('t5-sparse', JSON.stringify(grid([0, 500], [0], 2000)), null, 0, 'sparse', sha);
putTrack.run('t6-main', 'Main', 'Artist F', 118);
putGrid.run('t6-main', JSON.stringify(mainBody), null, 0, 'ready', sha);
// A 2-beat fit of 4/4 material (downbeats on beats 0, 2 and 4 of every 8):
// read as 4/4 in the half-bar case, its bars held without a drop.
// Downbeats on three phases (bars held for their phase; the fitted line on
// beat 2), with kicks measured on the line that come back after every break
// on that very line: the kick case confirms it.
const splitDownbeats = Array.from({ length: 64 }, (_, j) => (j * 4 + [0, 2, 1, 2][(j >> 2) % 4]) * 500);
const kickHits = Array.from({ length: 256 }, (_, b) => (b >= 2 && (b - 2) % 60 >= 24 && (b - 2) % 60 < 56 ? '1' : '0')).join('');
putTrack.run('t8-kicks', 'Kicks', 'Artist H', 120);
putGrid.run('t8-kicks', JSON.stringify({ ...grid(halfBeats, splitDownbeats, 128_000), kickBeats: { anchorMs: 0, periodUs: 500_000, hits: kickHits } }),
  null, 0, 'ready', sha);
putTrack.run('t7-two', 'Two', 'Artist G', 120);
putGrid.run('t7-two', JSON.stringify(grid(halfBeats, halfBeats.filter((_, i) => [0, 2, 4].includes(i % 8)), 128_000)), null, 0, 'ready', sha);
db.close();

const fileHash = () => createHash('sha256').update(readFileSync(dbPath)).digest('hex');

test.after(async () => {
  await removeTempDir(state);
});

test('every ready grid is fitted and judged; sparse skipped, unreadable counted', () => {
  fitted.clearFittedGridMemo();
  const before = fileHash();
  const { summary, tracks } = gridReport(dbPath, null);
  assert.deepEqual(tracks.map((t) => t.trackId), ['t1-steady', 't2-half', 't3-scattered', 't4-broken', 't6-main', 't7-two', 't8-kicks']);
  const [a, b, c, d, e, f, k] = tracks;
  assert.equal(a.fittedBpm, 125);
  assert.equal(a.storedBpm, 123.05);
  assert.equal(a.coverage, 1);
  assert.equal(a.beatsPerBar, 4);
  assert.ok(a.residualMs != null && a.residualMs < 1);
  assert.ok(a.mainShare! > 0.98);
  assert.equal(a.tempoTrusted, true);
  assert.equal(a.barsTrusted, true);
  assert.deepEqual(a.held, []);
  assert.equal(b.fittedBpm, 120);
  assert.equal(b.tempoTrusted, true);
  assert.equal(b.barsTrusted, false, 'the half-bar case with no drop: bars held');
  assert.match(b.held.join('; '), /half-bar 1\.00, no clear drop/);
  assert.equal(c.miss, 'no-steady-grid');
  assert.equal(c.storedBpm, null);
  assert.equal(c.tempoTrusted, false);
  assert.equal(d.miss, 'unreadable');
  assert.ok(e.coverage! > 0.6 && e.coverage! < 0.8, String(e.coverage));
  assert.equal(e.tempoTrusted, true, 'refines the stored 118');
  assert.equal(e.barsTrusted, false, 'off: held on coverage');
  assert.equal(f.twoBeatFolded, true);
  assert.equal(f.beatsPerBar, 4);
  assert.equal(f.barsTrusted, false, 'read in the half-bar case: held without a drop');
  assert.equal(a.twoBeatFolded, false);
  // The half-bar grids are held for their downbeat phase with no kicks
  // measured: the kick case counts them, either way.
  assert.deepEqual([b.kickVerdict, f.kickVerdict, a.kickVerdict], ['unmeasured', 'unmeasured', null]);
  assert.deepEqual([k.kickVerdict, k.kickShift, k.barsTrusted], ['accepted', 0, false], 'off: counted, not trusted');
  assert.deepEqual(summary, {
    grids: 7, fitted: 5, missNoBeat: 0, missNoSteadyGrid: 1, unreadable: 1,
    tempoTrusted: 5, tempoRefined: 1, barsTrusted: 1, barsOnMainSegment: 1, barsHeldHalfBar: 2,
    twoBeatFolded: 1, twoBeatFoldedPlaced: 0, kicks: { accepted: 1, moved: 0, held: 0, unconfirmed: 0, unmeasured: 2 }, tempoDiffers: 2,
  });
  assert.equal(fileHash(), before, 'the report wrote nothing');
});

test('--bars-on-main-segment: the main-segment case decides, counted both ways', async () => {
  fitted.clearFittedGridMemo();
  const before = fileHash();
  const on = gridReport(dbPath, null, { barsOnMainSegment: true });
  assert.equal(on.tracks.find((t) => t.trackId === 't6-main')!.barsTrusted, true);
  assert.deepEqual(on.tracks.filter((t) => t.trackId !== 't6-main'), gridReport(dbPath, null).tracks.filter((t) => t.trackId !== 't6-main'));
  assert.equal(on.summary.barsTrusted, 2);
  assert.equal(on.summary.barsOnMainSegment, 1);
  assert.deepEqual(parseGridReportArgs(['--bars-on-main-segment']).policy, { barsOnMainSegment: true, barsFromKicks: false });
  assert.deepEqual(parseGridReportArgs([]).policy, { barsOnMainSegment: false, barsFromKicks: false });
  assert.deepEqual(parseGridReportArgs(['--bars-from-kicks']).policy, { barsOnMainSegment: false, barsFromKicks: true });
  const offText: string[] = [];
  assert.equal(await main(['--db', dbPath], (l) => offText.push(l)), 0);
  assert.ok(offText.includes('bars on the main segment (--bars-on-main-segment, off): 1 more would be trusted with it, 2 in all'), offText.join('\n'));
  const onText: string[] = [];
  assert.equal(await main(['--db', dbPath, '--bars-on-main-segment'], (l) => onText.push(l)), 0);
  assert.ok(onText.includes('bars trusted: 2 (28.6 %); held in the half-bar case with no drop measured: 2'), onText.join('\n'));
  const kickText: string[] = [];
  assert.equal(await main(['--db', dbPath, '--bars-from-kicks'], (l) => kickText.push(l)), 0);
  assert.ok(kickText.includes('bars trusted: 2 (28.6 %); held in the half-bar case with no drop measured: 2'), kickText.join('\n'));
  assert.ok(kickText.includes('bars from the kicks (--bars-from-kicks): 1 accepted (0 moved two beats), 0 held, 0 unconfirmed, 2 with no kicks measured'));
  assert.ok(onText.includes('bars on the main segment (--bars-on-main-segment): 1 of those trusted; without it, 1'), onText.join('\n'));
  assert.equal(fileHash(), before, 'the report wrote nothing');
});

test('the CLI: text and JSON, --limit, refusals', async () => {
  const before = fileHash();
  const text: string[] = [];
  assert.equal(await main(['--db', dbPath], (l) => text.push(l)), 0);
  assert.match(text[0], /^track\tstored bpm\tfitted bpm/);
  assert.ok(text.some((l) => l.startsWith('Artist A - Steady\t123.05\t125.00\t')), text.join('\n'));
  assert.ok(text.some((l) => l.includes('(no-steady-grid)')));
  assert.ok(text.includes('grids read: 7'));
  assert.ok(text.some((l) => l === 'bars trusted: 1 (14.3 %); held in the half-bar case with no drop measured: 2'), text.join('\n'));
  assert.ok(text.includes('bars from the kicks (--bars-from-kicks, off): 1 accepted (0 moved two beats), 0 held, 0 unconfirmed, 2 with no kicks measured'), text.join('\n'));
  assert.ok(text.includes('2-beat fits read as 4/4 in the half-bar case: 1, 0 of them placed by a clear drop'), text.join('\n'));
  const json: string[] = [];
  assert.equal(await main(['--db', dbPath, '--json', '--limit', '2'], (l) => json.push(l)), 0);
  const parsed = JSON.parse(json.join('\n'));
  assert.equal(parsed.summary.grids, 2);
  assert.deepEqual(parsed.tracks.map((t: { trackId: string }) => t.trackId), ['t1-steady', 't2-half']);
  assert.throws(() => parseGridReportArgs(['--limit', '0']), /positive whole number/);
  assert.throws(() => parseGridReportArgs(['--db']), /needs a path/);
  const err: string[] = [];
  assert.equal(await main(['--db', join(state, 'absent.db')], (l) => err.push(l)), 1);
  assert.match(err[0], /no database at/);
  assert.equal(fileHash(), before, 'the CLI wrote nothing');
});

test('the memo: one fit per (track, revision), bounded', () => {
  fitted.clearFittedGridMemo();
  const row = { trackId: 'm', revision: 'r1', gridJson: JSON.stringify(steady), gridBlob: null, encodingVersion: 0 };
  const first = fitted.fittedGridForRow(row);
  assert.equal(first.ok, true);
  assert.equal(fitted.fittedGridForRow(row), first, 'the same revision reads the memo');
  const remeasured = fitted.fittedGridForRow({ ...row, revision: 'r2', gridJson: JSON.stringify(half) });
  assert.notEqual(remeasured, first, 'a new revision is fitted again');
  assert.equal(remeasured.ok && remeasured.grid.bpm, 120);
  // The same revision gaining its half-bar drop: the stored bytes moved, the
  // fit is taken again and places the bar line.
  const halfRow = { ...row, revision: 'r3', gridJson: JSON.stringify(half) };
  const held = fitted.fittedGridForRow(halfRow);
  assert.equal(held.ok && held.grid.downbeatPhase, null);
  const dropRow = { ...halfRow, gridJson: JSON.stringify({ ...half, halfBarDrop: { beatMs: 64_500, jumpDb: 20 } }) };
  const placed = fitted.fittedGridForRow(dropRow);
  assert.equal(placed.ok && placed.grid.downbeatPhase, 'drop');
  assert.equal(fitted.fittedGridForRow(dropRow), placed, 'the new bytes read the memo');
  for (let i = 0; i < fitted.MEMO_MAX + 10; i++) fitted.fittedGridForRow({ ...row, trackId: `x${i}`, gridJson: 'x' });
  assert.equal(fitted.fittedGridMemoSize(), fitted.MEMO_MAX);
  assert.notEqual(fitted.fittedGridForRow(row), first, 'the oldest entry was evicted');
});
