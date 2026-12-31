// Tests for the whole-file facets in library.db: `loudness` v2 (integrated
// loudness, true peak, sample peak and LRA over the whole file) and `edges`
// (silence at both ends against the absolute floor, and the decoded length).
//
// The contracts pinned here:
//   - schema step 37 adds the columns, and is safe on a database that already
//     has some of them (a user_version wound back below the step);
//   - a loudness figure's facet version is the measurement's own: the window
//     figure every head analysis writes stays at v1 (so it is due for v2), a
//     whole-file figure is v2 — read off `loudness_version`, never assumed;
//   - nothing that measures less may overwrite a whole-file figure: a flat
//     analysis, a facet answer from an older analyzer, or a --re-analyze clear;
//   - edges have their own columns and their own facet row, untouched by every
//     head/tail write and by --re-analyze (a replaced file clears them:
//     replaced-file.test.ts);
//   - a silent file settles as unmeasurable instead of staying due forever;
//   - the short-term loudness curve is stored with every v2 figure; a v2
//     figure without one (an analyzer that predates it) stays one version
//     below, re-planned only on an analyzer that reports the curve; one from
//     a pass that ran and had no curve to give settles (the unavailable
//     marker) instead of being re-read in full on every run;
//   - the 25 ms levels (loudness v3, #2691) follow the curve's rules one
//     version on: a v2 figure stays in use and is due once for them, only on
//     an analyzer that says it gives them; a pass with none to give settles;
//   - the facet table stays consistent with the columns (checkFacets) throughout.
//
// Real better-sqlite3 against a temp STATE_DIR, like facet-status.test.ts.
// Run: `npm test -- whole-file-facets`.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-whole-file-'));
process.env.STATE_DIR = stateDir;

const db = await import('../src/music/library-db.js');
const { readFineLevels, parseFineLevels } = await import('../src/music/fine-levels.js');
const { wideTrackColumns } = await import('../src/music/library-db/handle.js');
const { checkFacets } = await import('../src/music/facet-check.js');

after(async () => {
  db.close();
  await removeTempDir(stateDir);
});
await db.open({ embeddingDim: 8, adoptStoredDim: true });
const sql = { prepare: (q: string) => db.requireDb().prepare(q) };

type Row = { status: string; version: number; reason: string | null };
const facetRow = (id: string, facet: string): Row | undefined =>
  sql.prepare('SELECT status, version, reason FROM track_facet_status WHERE track_id = ? AND facet = ?')
    .get(id, facet) as Row | undefined;
const cols = (id: string) => sql.prepare(
  `SELECT loudness_lufs, peak_db, sample_peak_db, loudness_range_lu, loudness_version,
          edge_lead_ms, edge_tail_ms, decoded_duration_ms
     FROM tracks WHERE id = ?`,
).get(id) as Record<string, number | null>;
const storedFine = (id: string) => readFineLevels(db.getFineLevels(id));
const consistent = () => {
  const r = checkFacets();
  assert.ok(r.ok, JSON.stringify({ drift: r.drift, orphans: r.orphans }));
};

const CURVE = {
  whole: { startMs: 3000, stepMs: 1000, lufs: [-152, -141, -139] },
  head: { startMs: 3000, stepMs: 500, lufs: [-152, -150] },
  tail: { startMs: 210_000, stepMs: 500, lufs: [-160, -1000] },
};
const FINE = { frameMs: 25, floorDb: -80, levels: Uint8Array.from([0, 120, 255, 64]) };
const WHOLE = { loudnessLufs: -14.2, peakDb: 0.4, samplePeakDb: -0.2, loudnessRangeLu: 7.5, version: 3, curve: CURVE, fineLevels: FINE };
const P = await import('../src/music/acoustics-plan.js');
const { parseWholeLoudnessCurve } = await import('../src/music/whole-loudness-curve.js');
const storedCurve = (id: string) =>
  (sql.prepare('SELECT loudness_curve_json AS c FROM tracks WHERE id = ?').get(id) as { c: string | null }).c;
const EDGES = { leadMs: 1200, tailMs: 4300, durationMs: 241_517 };

for (const id of ['window', 'whole', 'silent', 'fresh']) {
  db.upsertTrackMeta(id, { title: id, artist: 'A', album: 'B', duration: 240 });
}
// Every head analysis measures the window's loudness.
for (const id of ['window', 'whole', 'silent']) {
  db.upsertTrackAnalysis(id, { bpm: 120, musicalKey: 'Am', loudnessLufs: -10, peakDb: -1 });
}

test('versions: loudness is at v3, edges is a facet of its own', () => {
  assert.equal(db.FACET_VERSIONS.loudness, 3);
  assert.ok((db.FACETS as readonly string[]).includes('edges'));
  assert.equal(db.FACET_VERSIONS.edges, 1);
});

test('a window loudness figure is v1, so it is due for the whole-file pass', () => {
  assert.deepEqual(facetRow('window', 'loudness'), { status: 'ok', version: 1, reason: null });
  assert.ok(db.facetNeedsIds('loudness').includes('window'));
  // No edges row until measured: never attempted, so due.
  assert.equal(facetRow('window', 'edges'), undefined);
  assert.ok(db.facetNeedsIds('edges').includes('window'));
  consistent();
});

test('a whole-file answer stores all four figures with its version, and settles', () => {
  db.writeFacetResults('whole', { source: 'url', loudness: WHOLE, edges: EDGES });
  assert.deepEqual(cols('whole'), {
    loudness_lufs: -14.2, peak_db: 0.4, sample_peak_db: -0.2, loudness_range_lu: 7.5, loudness_version: 3,
    edge_lead_ms: 1200, edge_tail_ms: 4300, decoded_duration_ms: 241_517,
  });
  assert.deepEqual(facetRow('whole', 'loudness'), { status: 'ok', version: 3, reason: null });
  assert.deepEqual(parseWholeLoudnessCurve(storedCurve('whole')), CURVE, 'the curve round-trips through its column');
  assert.deepEqual(facetRow('whole', 'edges'), { status: 'ok', version: 1, reason: null });
  assert.ok(!db.facetNeedsIds('loudness').includes('whole'));
  assert.ok(!db.facetNeedsIds('edges').includes('whole'));
  const t = db.getTrack('whole')!;
  assert.equal(t.edgeLeadMs, 1200);
  assert.equal(t.edgeTailMs, 4300);
  assert.equal(t.decodedDurationMs, 241_517);
  consistent();
});

test('a flat head analysis never overwrites whole-file loudness, but still updates a window one', () => {
  db.upsertTrackAnalysis('whole', { bpm: 121, musicalKey: 'Am', loudnessLufs: -9, peakDb: -2 });
  db.upsertTrackAnalysis('window', { bpm: 121, musicalKey: 'Am', loudnessLufs: -9, peakDb: -2 });
  assert.equal(cols('whole').loudness_lufs, -14.2);
  assert.equal(cols('whole').peak_db, 0.4);
  assert.equal(cols('whole').edge_tail_ms, 4300);
  assert.equal(cols('window').loudness_lufs, -9);
  assert.equal(facetRow('whole', 'loudness')?.version, 3);
  consistent();
});

test('a window answer from an older analyzer cannot downgrade a whole-file figure', () => {
  db.writeFacetResults('whole', { source: 'full', loudness: { loudnessLufs: -8, peakDb: -3 } });
  assert.equal(cols('whole').loudness_lufs, -14.2);
  assert.equal(cols('whole').loudness_version, 3);
  // On a window track the same answer is just a window figure, still v1.
  db.writeFacetResults('window', { source: 'full', loudness: { loudnessLufs: -8, peakDb: -3 } });
  assert.equal(cols('window').loudness_lufs, -8);
  assert.equal(cols('window').loudness_version, null);
  assert.equal(facetRow('window', 'loudness')?.version, 1);
  consistent();
});

test('a silent file settles: unmeasurable at the current version, not due', () => {
  db.writeFacetResults('silent', { source: 'url', unmeasurable: { edges: 'silent-file' } });
  assert.deepEqual(facetRow('silent', 'edges'), { status: 'unmeasurable', version: 1, reason: 'silent-file' });
  assert.ok(!db.facetNeedsIds('edges').includes('silent'));
  consistent();
});

test('--re-analyze clears the window analysis but keeps the whole-file figures', () => {
  db.clearAnalysis();
  const w = cols('whole');
  assert.equal(w.loudness_lufs, -14.2);
  assert.equal(w.peak_db, 0.4);
  assert.equal(w.loudness_range_lu, 7.5);
  assert.equal(w.edge_lead_ms, 1200);
  assert.equal(cols('window').loudness_lufs, null);
  assert.deepEqual(facetRow('whole', 'loudness'), { status: 'ok', version: 3, reason: null });
  assert.deepEqual(facetRow('whole', 'edges'), { status: 'ok', version: 1, reason: null });
  assert.equal(facetRow('silent', 'edges')?.status, 'unmeasurable');
  consistent();
});

test('step 37 re-runs safely on a database that already has the columns', async () => {
  // A wound-back user_version must not make ADD COLUMN throw.
  db.requireDb().pragma('user_version = 36');
  db.close();
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  assert.ok((db.requireDb().pragma('user_version', { simple: true }) as number) >= 37);
  assert.equal(cols('whole').loudness_version, 3);
  consistent();
});

test('a stored whole-file figure promotes a stale loudness row on re-derive', () => {
  // A station that measured whole-file loudness before this facet existed has
  // loudness_version = 2 on the track but a facet row derived at v1. The
  // column IS the measurement's version, so a re-derive must take it, or every
  // such track is planned for a loudness re-read it does not need.
  db.upsertTrackMeta('legacy', { title: 'legacy', artist: 'A', album: 'B', duration: 240 });
  db.upsertTrackAnalysis('legacy', { bpm: 120, musicalKey: 'Am', loudnessLufs: -12, peakDb: 0.5 });
  assert.equal(facetRow('legacy', 'loudness')?.version, 1);
  sql.prepare(`UPDATE tracks SET loudness_version = 2, loudness_curve_json = ? WHERE id = 'legacy'`).run(JSON.stringify(CURVE));
  db.resyncAllFacets(db.requireDb());
  // Up to v2, which is as far as a figure without the 25 ms levels goes.
  assert.deepEqual(facetRow('legacy', 'loudness'), { status: 'ok', version: 2, reason: 'no-fine' });
  consistent();
});

test('a v2 figure without its curve stays one version below, re-planned only for a curve-capable analyzer', () => {
  // An analyzer that predates the curve: the figures are whole-file (kept,
  // used for gain), the row is one version below and says why.
  db.upsertTrackMeta('nocurve', { title: 'nocurve', artist: 'A', album: 'B', duration: 240 });
  db.writeFacetResults('nocurve', { source: 'url', loudness: { ...WHOLE, curve: null } });
  assert.equal(cols('nocurve').loudness_version, 3);
  assert.equal(cols('nocurve').loudness_lufs, -14.2);
  assert.deepEqual(facetRow('nocurve', 'loudness'), { status: 'ok', version: 2, reason: 'no-curve' });
  consistent();
  const plan = (loudnessCurve: boolean | null) => P.planAcoustics({
    ids: ['nocurve', 'whole'], facets: ['loudness'], where: { kind: 'needs' }, state: db.loadFacetState(['loudness']),
    capabilities: { clap: null, demucs: null, tailVocal: null, wholeFile: true, loudnessCurve, fineLevels: true },
  });
  // Unknown or older: asking again would get the same curve-less answer, every run.
  for (const cap of [null, false]) {
    const p = plan(cap);
    assert.deepEqual(p.items, [], String(cap));
    assert.equal(p.byFacet[0].skipped['no-curve'], 1);
  }
  assert.deepEqual(plan(true).items.map(i => i.id), ['nocurve']);
  // The curve arrives: v2, settled; and it survives a whole-table re-derive.
  db.writeFacetResults('nocurve', { source: 'url', loudness: WHOLE });
  assert.deepEqual(facetRow('nocurve', 'loudness'), { status: 'ok', version: 3, reason: null });
  db.resyncAllFacets(db.requireDb());
  assert.deepEqual(facetRow('nocurve', 'loudness'), { status: 'ok', version: 3, reason: null });
  consistent();
});

test('a pass that ran and had no curve to give settles instead of re-reading every run', () => {
  db.upsertTrackMeta('nocurve-said', { title: 'nocurve-said', artist: 'A', album: 'B', duration: 240 });
  db.writeFacetResults('nocurve-said', { source: 'url', loudness: { ...WHOLE, curve: null, curveUnavailable: 'no-frames' } });
  assert.deepEqual(facetRow('nocurve-said', 'loudness'), { status: 'ok', version: 3, reason: null });
  assert.deepEqual(JSON.parse(storedCurve('nocurve-said')!), { unavailable: 'no-frames' });
  assert.equal(parseWholeLoudnessCurve(storedCurve('nocurve-said')), null, 'the marker reads as no curve');
  const p = P.planAcoustics({
    ids: ['nocurve-said'], facets: ['loudness'], where: { kind: 'needs' }, state: db.loadFacetState(['loudness']),
    capabilities: { clap: null, demucs: null, tailVocal: null, wholeFile: true, loudnessCurve: true, fineLevels: true },
  });
  assert.deepEqual(p.items, [], 'not planned again, even on a curve-capable analyzer');
  db.resyncAllFacets(db.requireDb());
  assert.deepEqual(facetRow('nocurve-said', 'loudness'), { status: 'ok', version: 3, reason: null });
  consistent();
});

test('the answer says why a curve is missing; a curve the parser refuses counts as missing', async () => {
  const analyzer = await import('../src/music/analyzer.js');
  const result = (data: Record<string, unknown>) =>
    analyzer.parseFacetAnswer({ facets: { loudness: { status: 'ok', data } } } as never).facets.loudness!.result;
  const figures = { loudness_lufs: -14.2, peak_db: 0.4, sample_peak_db: -0.2, lra_lu: 7.5, loudness_version: 2 };
  assert.equal(result({ ...figures, loudness_curve_unavailable: 'no-frames' }).loudnessCurveUnavailable, 'no-frames');
  // Past a day: refused by the parser, so it settles rather than loops.
  const tooLong = result({ ...figures, loudness_curve: { whole: { startMs: 3000, stepMs: 1000, lufs: Array(86_401).fill(-140) } } });
  assert.equal(tooLong.wholeLoudnessCurve, null);
  assert.equal(tooLong.loudnessCurveUnavailable, 'rejected');
  assert.equal(result(figures).loudnessCurveUnavailable, null, 'an analyzer that predates the curve says nothing');
  assert.equal(result({ ...figures, loudness_curve: CURVE }).loudnessCurveUnavailable, null);
});

test('a tail answer says why its curve is missing, lifted out of the outro', async () => {
  const analyzer = await import('../src/music/analyzer.js');
  const tail = (data: Record<string, unknown>) =>
    analyzer.parseFacetAnswer({ facets: { tail: { status: 'ok', data } } } as never).facets.tail!.result;
  const outro = { startMs: 180_000, ending: 'fade' };
  assert.equal(tail({ tail_window: 'edges', outro, tail_curve_unavailable: 'meter-failed' }).tailCurveUnavailable, 'meter-failed');
  assert.equal(tail({ tail_window: 'edges', outro: { ...outro, loudnessCurve: { tail: { startMs: 1, stepMs: 500, lufs: [1, 'x'] } } } }).tailCurveUnavailable, 'rejected');
  assert.equal(tail({ tail_window: 'edges', outro }).tailCurveUnavailable, null, 'an analyzer that cannot make the curve says nothing');
});

test('a v2 figure stored before the curve existed is re-derived one version below', () => {
  // The station that ran the whole-file pass before the curve: column v2, no
  // curve, facet row at v2. A table re-derive reopens it for the curve.
  db.upsertTrackMeta('pre', { title: 'pre', artist: 'A', album: 'B', duration: 240 });
  db.writeFacetResults('pre', { source: 'url', loudness: WHOLE });
  sql.prepare(`UPDATE tracks SET loudness_curve_json = NULL WHERE id = 'pre'`).run();
  db.resyncAllFacets(db.requireDb());
  assert.deepEqual(facetRow('pre', 'loudness'), { status: 'ok', version: 2, reason: 'no-curve' });
  consistent();
});

test('the curve parser refuses malformed input', () => {
  assert.equal(parseWholeLoudnessCurve(null), null);
  assert.equal(parseWholeLoudnessCurve('{not json'), null);
  assert.equal(parseWholeLoudnessCurve({ head: CURVE.head }), null, 'whole is required');
  assert.equal(parseWholeLoudnessCurve({ whole: { ...CURVE.whole, stepMs: 0 } }), null);
  assert.equal(parseWholeLoudnessCurve({ whole: { ...CURVE.whole, lufs: [1, 'x'] } }), null);
  assert.equal(parseWholeLoudnessCurve({ ...CURVE, tail: { startMs: -1, stepMs: 500, lufs: [] } }), null);
  // A 6.8 h DJ set (24,347 s) is a curve, not a runaway; past a day is.
  const long = { whole: { startMs: 3000, stepMs: 1000, lufs: Array(24_345).fill(-140) } };
  assert.equal(parseWholeLoudnessCurve(long)?.whole.lufs.length, 24_345);
  assert.equal(parseWholeLoudnessCurve({ whole: { ...long.whole, lufs: Array(86_401).fill(-140) } }), null);
  assert.deepEqual(parseWholeLoudnessCurve({ whole: { startMs: 3000, stepMs: 1000, lufs: [-2000, -141.4] } }),
    { whole: { startMs: 3000, stepMs: 1000, lufs: [-1000, -141] } }, 'floored and rounded to tenths');
});

test('the derivation stamp moved, so a table derived before re-derives once', () => {
  assert.ok(JSON.parse(db.facetDerivationStamp()).revision >= 2);
});

// ---- the 25 ms levels (loudness v3, #2691) ---------------------------------

const planLoudness = (ids: string[], fineLevels: boolean | null | undefined, kind: 'needs' | 'all' = 'needs') => P.planAcoustics({
  ids, facets: ['loudness'], where: { kind }, state: db.loadFacetState(['loudness']),
  capabilities: { clap: null, demucs: null, tailVocal: null, wholeFile: true, loudnessCurve: true, fineLevels },
});
const V2 = { ...WHOLE, version: 2, fineLevels: null };

test('a v2 figure stays in use, and is due once more only on an analyzer that gives the levels', () => {
  db.upsertTrackMeta('v2', { title: 'v2', artist: 'A', album: 'B', duration: 240 });
  // An older analyzer's answer: figures and curve, no levels, says nothing.
  db.writeFacetResults('v2', { source: 'url', loudness: V2 });
  assert.deepEqual(facetRow('v2', 'loudness'), { status: 'ok', version: 2, reason: 'no-fine' });
  for (const cap of [null, false, undefined]) {
    const p = planLoudness(['v2', 'whole'], cap);
    assert.deepEqual(p.items, [], String(cap));
    assert.equal(p.byFacet[0].skipped['no-fine'], 1);
  }
  assert.deepEqual(planLoudness(['v2', 'whole'], true).items.map(i => i.id), ['v2']);
  // Whatever happens to the re-read, the v2 figure is what the station has.
  db.recordAnalysisFailure('v2', 'loudness: ffmpeg exited 1');
  assert.equal(cols('v2').loudness_lufs, -14.2);
  assert.equal(db.getTrack('v2')!.loudnessLufs, -14.2);
  assert.equal(facetRow('v2', 'loudness')?.reason, 'no-fine');
  db.upsertTrackAnalysis('v2', { bpm: 120, musicalKey: 'Am', loudnessLufs: -9, peakDb: -2 });
  assert.equal(cols('v2').loudness_lufs, -14.2, 'a window figure still never replaces it');
  // The same older answer again changes nothing and is still held.
  db.writeFacetResults('v2', { source: 'url', loudness: V2 });
  assert.deepEqual(planLoudness(['v2'], null).items, []);
  // The levels land: v3, settled for good.
  db.writeFacetResults('v2', { source: 'url', loudness: WHOLE });
  assert.deepEqual(facetRow('v2', 'loudness'), { status: 'ok', version: 3, reason: null });
  assert.deepEqual(planLoudness(['v2'], true).items, []);
  db.resyncAllFacets(db.requireDb());
  assert.deepEqual(facetRow('v2', 'loudness'), { status: 'ok', version: 3, reason: null });
  consistent();
});

test('an upgrade re-opens each v2 row once, keeps its date, and leaves a silent file settled', () => {
  for (const id of ['old-ok', 'old-silent', 'old-window']) db.upsertTrackMeta(id, { title: id, artist: 'A', album: 'B', duration: 240 });
  db.writeFacetResults('old-ok', { source: 'url', loudness: V2 });
  db.writeFacetResults('old-silent', { source: 'url', loudness: { unmeasurable: 'silent' } });
  db.upsertTrackAnalysis('old-window', { bpm: 120, musicalKey: 'Am' }); // no loudness: 'not-measured'
  // As the version before this one stored them.
  const at = '2026-01-02T03:04:05.000Z';
  const put = sql.prepare("UPDATE track_facet_status SET version = ?, reason = ?, at = ? WHERE track_id = ? AND facet = 'loudness'");
  put.run(2, null, at, 'old-ok');
  put.run(2, 'silent', at, 'old-silent');
  put.run(1, 'not-measured', at, 'old-window');
  db.resyncAllFacets(db.requireDb());
  assert.deepEqual(facetRow('old-ok', 'loudness'), { status: 'ok', version: 2, reason: 'no-fine' });
  assert.deepEqual(facetRow('old-silent', 'loudness'), { status: 'unmeasurable', version: 3, reason: 'silent' });
  assert.equal(facetRow('old-window', 'loudness')?.version, 1, 'a v1 answer is still due for the whole-file pass');
  const dates = sql.prepare("SELECT DISTINCT at FROM track_facet_status WHERE facet = 'loudness' AND track_id IN ('old-ok', 'old-silent')").all();
  assert.deepEqual(dates, [{ at }], 'nothing was measured, so the replaced-file check sees the old date');
  assert.deepEqual(planLoudness(['old-ok', 'old-silent'], true).items.map(i => i.id), ['old-ok']);
  consistent();
});

test('a file with no levels to give settles', async () => {
  const analyzer = await import('../src/music/analyzer.js');
  const figures = { loudness_lufs: -14.2, peak_db: 0.4, sample_peak_db: -0.2, lra_lu: 7.5, loudness_version: 3, loudness_curve: CURVE };
  const result = (data: Record<string, unknown>) =>
    analyzer.parseFacetAnswer({ facets: { loudness: { status: 'ok', data: { ...figures, ...data } } } } as never).facets.loudness!.result;
  const wire = { encoding: 'rms-u8', floorDb: -80, frameMs: 25, data: Buffer.from(FINE.levels).toString('base64') };
  assert.deepEqual([...result({ fine_levels: wire }).fineLevels!.levels], [...FINE.levels]);
  assert.equal(result({ fine_levels: wire }).fineLevelsUnavailable, null);
  assert.equal(result({ fine_levels_unavailable: 'too-long' }).fineLevelsUnavailable, 'too-long');
  assert.equal(result({ fine_levels: { ...wire, encoding: 'other' } }).fineLevelsUnavailable, 'rejected');
  assert.equal(result({}).fineLevelsUnavailable, null, 'an older analyzer says nothing');

  db.upsertTrackMeta('said', { title: 'said', artist: 'A', album: 'B', duration: 240 });
  db.writeFacetResults('said', { source: 'url', loudness: { ...WHOLE, fineLevels: null, fineLevelsUnavailable: 'too-long' } });
  assert.deepEqual(facetRow('said', 'loudness'), { status: 'ok', version: 3, reason: null });
  assert.equal(storedFine('said'), null, 'the marker reads as no levels');
  assert.equal(db.getFineLevels('said')!.subarray(1).toString(), 'too-long');
  assert.deepEqual(planLoudness(['said'], true).items, []);
  consistent();
});

test('the levels round-trip, stay out of wide rows, and go with the figure', () => {
  assert.deepEqual([...storedFine('whole')!.levels], [...FINE.levels]);
  assert.equal(storedFine('whole')!.frameMs, 25);
  assert.equal(storedFine('whole')!.floorDb, -80);
  const wide = wideTrackColumns(db.requireDb());
  const all = (sql.prepare('SELECT * FROM tracks LIMIT 0').columns() as Array<{ name: string }>).map(c => c.name);
  assert.deepEqual(wide.split(', ').map(c => c.replaceAll('"', '')), all.filter(c => c !== 'fine_levels'));
  // Every read of whole rows goes through it: a new `SELECT *` fails here.
  const dir = new URL('../src/', import.meta.url);
  const stars = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'))
    .filter(f => /SELECT\s+(\w+\.)?\*\s+FROM\s+tracks\b/i.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(stars, ['music/library-db/id-adoption.ts'], 'id adoption carries the whole row');
  // --re-analyze keeps them with the whole-file figure; a replaced file and a
  // window figure in its place do not (WHOLE_FILE_LOUDNESS_EXTRAS).
  db.clearAnalysis();
  assert.ok(storedFine('whole'));
  assert.ok((db.WHOLE_FILE_LOUDNESS_EXTRAS as readonly string[]).includes('fine_levels'));
  consistent();
});

test('the levels parser refuses malformed input', () => {
  const ok = { encoding: 'rms-u8', floorDb: -80, frameMs: 25, data: 'AAH/' };
  assert.deepEqual([...parseFineLevels(ok)!.levels], [0, 1, 255]);
  for (const bad of [null, 'x', {}, { ...ok, frameMs: 0 }, { ...ok, frameMs: 2.5 }, { ...ok, floorDb: 80 }, { ...ok, floorDb: -300 },
    { ...ok, data: '' }, { ...ok, data: 'AAH' }, { ...ok, data: 'A*H/' }, { ...ok, data: [1] }]) {
    assert.equal(parseFineLevels(bad), null, JSON.stringify(bad));
  }
  const day = Buffer.alloc(3_456_000, 1);
  assert.equal(parseFineLevels({ ...ok, data: day.toString('base64') })!.levels.length, day.length);
  assert.equal(parseFineLevels({ ...ok, data: Buffer.concat([day, Buffer.from([1])]).toString('base64') }), null);
});
