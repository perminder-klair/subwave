// Per-track peaks for the Library's waveform scrubber (#2465):
// music/track-peaks.ts (the rule) and GET /library/track/:id/peaks
// (routes/library/peaks.ts).
//
// The contracts pinned here:
//   - the bars are a read of the stored whole-file loudness curve, through the
//     analyzer's own writer (writeFacetResults): no decode, no second store;
//   - a height is linear amplitude against the track's loudest point, 0 at the
//     absolute gate, so the loudest bar is 1 whatever the master's level;
//   - a point is drawn at the middle of its 3 s window, not at its stamp;
//   - a bar keeps the loudest point inside it (a long set at 200 bars), and
//     reads the line between points when it is narrower than a second;
//   - the bars span the decoded length when the edges facet measured it, else
//     the curve's last stamp, and never a decoded length shorter than the curve;
//   - an answer with bars names its scale, `loudness` or `rms`;
//   - more bars than the curve has points in the range asked for are drawn from
//     the 25 ms levels (#2691), a bar the loudest of its frames, heights against
//     the whole track; without a range the answer is always loudness, whatever `n`;
//   - a range that is not one is a 400, never a guess;
//   - a track the pass has not read answers `peaks: null` with a reason, 200,
//     never zeros and never an error; 404 is an id the library lacks.
//
// Run: `npm test -- track-peaks`.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-track-peaks-'));
process.env.STATE_DIR = stateDir;
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASS = 'admin-pass';

const express = (await import('express')).default;
const db = await import('../src/music/library-db.js');
const { router } = await import('../src/routes/library/peaks.js');
const { barCount, detailedTrackPeaks, peaksFromFine, peaksFromSeries, trackPeaks, DEFAULT_BARS, MAX_BARS } = await import('../src/music/track-peaks.js');
const { unavailableCurveJson } = await import('../src/music/whole-loudness-curve.js');

// One point a second from the first full window, as the worker writes it.
const series = (lufs: number[]) => ({ startMs: 3000, stepMs: 1000, lufs });

test('a height is linear amplitude against the loudest point, and silence is 0', () => {
  // -8.0 LUFS loudest; 6.02 dB, 20 dB and 40 dB under it; the gate; the floor.
  const lufs = [-80, -140.2, -280, -480, -700, -1000];
  // Bars are 1 s wide from 0; point i sits at 1.5 s + i, inside bar i + 1, and
  // a bar's edge reads the line between the points either side of it.
  const { peaks } = peaksFromSeries(series(lufs), 8, 8000)!;
  assert.deepEqual(peaks, [1, 1, 0.75, 0.3, 0.055, 0.005, 0, 0]);
});

test('the bars span the decoded length, unless it is shorter than the curve', () => {
  const lufs = [-80, -140, -280, -480, -700, -1000]; // last stamp: 8 s
  assert.equal(peaksFromSeries(series(lufs), 8, 8740)!.durationMs, 8740);
  assert.equal(peaksFromSeries(series(lufs), 8, 6000)!.durationMs, 8000);
  assert.equal(peaksFromSeries(series(lufs), 8, null)!.durationMs, 8000);
  assert.equal(peaksFromSeries(series(lufs), 8)!.durationMs, 8000);
  assert.equal(peaksFromSeries(series(lufs), 8)!.scale, 'loudness');
});

test('a master at any level fills the scrubber: the loudest bar is 1', () => {
  const quiet = peaksFromSeries(series([-300, -240, -300]), 3, 5000)!;
  const loud = peaksFromSeries(series([-120, -60, -120]), 3, 5000)!;
  assert.deepEqual(quiet.peaks, loud.peaks);
  assert.equal(Math.max(...quiet.peaks), 1);
});

test('a point is drawn at the middle of its window, not at its stamp', () => {
  // Quiet (20 dB down) through the point stamped 10 s, loud from the one
  // stamped 11 s: the audio under it got loud around 9.5 s.
  const lufs = Array.from({ length: 18 }, (_, i) => (3 + i >= 11 ? -100 : -300));
  const { peaks, durationMs } = peaksFromSeries(series(lufs), 20, 20_000)!;
  assert.equal(durationMs, 20_000);
  // Bars are 1 s wide: bar 9 is 9-10 s.
  assert.equal(peaks[7], 0.1, 'still quiet at 7-8 s');
  assert.equal(peaks[8], 0.55, 'the line up to the loud point crosses 8-9 s');
  assert.equal(peaks[9], 1, 'loud from the bar holding 9.5 s');
  assert.equal(peaks[19], 1, 'the last level holds to the end');
});

test('a bar wider than a second keeps its loudest second', () => {
  // A 6 h set, one loud second in the fourth hour.
  const lufs = Array(21_600).fill(-300);
  lufs[12_345] = -100;
  const { peaks } = peaksFromSeries(series(lufs), 200)!;
  assert.equal(peaks.length, 200);
  const at = Math.floor(((3000 + 12_345 * 1000 - 1500) / (3000 + 21_599 * 1000)) * 200);
  assert.equal(peaks[at], 1);
  assert.equal(peaks.filter(p => p === 1).length, 1);
  assert.ok(peaks.every((p, i) => i === at || p === 0.1));
});

test('a bar narrower than a second reads the line between points, and the ends hold', () => {
  // 20 dB down, then the loudest: middles at 1.5 s and 2.5 s; ends at 4 s.
  const { peaks, durationMs } = peaksFromSeries(series([-300, -100]), 16)!;
  assert.equal(durationMs, 4000, 'without a decoded length the bars end at the last stamp');
  assert.deepEqual(peaks.slice(0, 6), Array(6).fill(0.1), 'the first level holds back to 0');
  assert.deepEqual(peaks.slice(6, 10), [0.325, 0.55, 0.775, 1]);
  assert.deepEqual(peaks.slice(10), Array(6).fill(1));
});

test('a silent file is all zeros, and one point is a flat line', () => {
  assert.deepEqual(peaksFromSeries(series([-1000, -1000, -720]), 4)!.peaks, [0, 0, 0, 0]);
  assert.deepEqual(peaksFromSeries(series([-141]), 3)!.peaks, [1, 1, 1]);
  assert.equal(peaksFromSeries(series([]), 200), null);
});

test('n: the default when absent or not a number, clamped otherwise', () => {
  assert.equal(barCount(undefined), DEFAULT_BARS);
  assert.equal(barCount(''), DEFAULT_BARS);
  assert.equal(barCount('wide'), DEFAULT_BARS);
  assert.equal(barCount('64'), 64);
  assert.equal(barCount('0'), 1);
  assert.equal(barCount('-5'), 1);
  assert.equal(barCount('999999'), MAX_BARS);
  assert.equal(peaksFromSeries(series([-100, -100]), 1e9)!.peaks.length, MAX_BARS);
});

test('why a row has no bars', () => {
  const none = { curveJson: null, decodedDurationMs: 240_000 };
  assert.deepEqual(trackPeaks(none, 200), { peaks: null, reason: 'not-measured' });
  assert.deepEqual(trackPeaks({ ...none, curveJson: unavailableCurveJson('no-frames') }, 200), { peaks: null, reason: 'no-curve' });
  assert.deepEqual(trackPeaks({ ...none, curveJson: '{not json' }, 200), { peaks: null, reason: 'no-curve' });
  assert.deepEqual(trackPeaks({ ...none, curveJson: JSON.stringify({ whole: series([]) }) }, 200), { peaks: null, reason: 'too-short' });
});

test('a track that is silence throughout has no bars, not a row of zeros', () => {
  const src = (lufs: number[]) => ({ curveJson: JSON.stringify({ whole: series(lufs) }), decodedDurationMs: null });
  assert.deepEqual(trackPeaks(src([-1000, -1000, -700]), 4), { peaks: null, reason: 'no-curve' });
  assert.ok(trackPeaks(src([-1000, -1000, -690]), 4).peaks, 'one point above the gate is a track');
  // Silent levels give way to the curve; a silent stretch of a track stays silent.
  const range = { fromMs: 0, toMs: 100 };
  const fine = (levels: number[]) => () => Uint8Array.from([1, 25, 80, ...levels]);
  assert.deepEqual(detailedTrackPeaks(src([-1000, -1000]), 4, range, fine([0, 0, 0, 0])), { peaks: null, reason: 'no-curve' });
  assert.deepEqual(detailedTrackPeaks(src([-1000, -100]), 4, range, fine([0, 0, 0, 0, 255])).peaks, [0, 0, 0, 0]);
});

// ---- the route, over the analyzer's own writer -----------------------------

await db.open({ embeddingDim: 8, adoptStoredDim: true });
const song = { title: 'Song', artist: 'Artist', album: 'Album', duration: 240 };
for (const id of ['measured', 'no-edges', 'window-only', 'unavailable', 'short', 'untouched']) db.upsertTrackMeta(id, song);

// A 4 min track: a quiet intro, a loud body, a fade.
const body = Array.from({ length: 238 }, (_, i) => (i < 20 ? -260 : i > 220 ? -260 - (i - 220) * 20 : -90));
const CURVE = { whole: series(body), head: { startMs: 3000, stepMs: 500, lufs: [-260, -260] }, tail: { startMs: 220_000, stepMs: 500, lufs: [-300, -1000] } };
const WHOLE = { loudnessLufs: -10.1, peakDb: -0.3, samplePeakDb: -0.6, loudnessRangeLu: 6.2, version: 2 };
db.writeFacetResults('measured', { source: 'url', loudness: { ...WHOLE, curve: CURVE }, edges: { leadMs: 0, tailMs: 900, durationMs: 240_480 } });
// The same track with the 25 ms levels: a kick every half second at full level,
// 20 dB over the frames between, and a quiet intro.
const HIT = 255, BED = 191; // 64 steps = 20.08 dB
const FRAMES = Uint8Array.from({ length: 9620 }, (_, i) => (i < 800 ? 100 : i % 20 === 0 ? HIT : BED));
const FINE = { frameMs: 25, floorDb: -80, levels: FRAMES };
db.upsertTrackMeta('fine', song);
db.writeFacetResults('fine', { source: 'url', loudness: { ...WHOLE, version: 3, curve: CURVE, fineLevels: FINE }, edges: { leadMs: 0, tailMs: 900, durationMs: 240_480 } });
db.upsertTrackMeta('fine-none', song);
db.writeFacetResults('fine-none', { source: 'url', loudness: { ...WHOLE, version: 3, curve: CURVE, fineLevelsUnavailable: 'too-long' }, edges: { leadMs: 0, tailMs: 900, durationMs: 240_480 } });
db.writeFacetResults('no-edges', { source: 'url', loudness: { ...WHOLE, curve: CURVE } });
db.upsertTrackAnalysis('window-only', { bpm: 120, musicalKey: 'Am', loudnessLufs: -10, peakDb: -1 });
db.writeFacetResults('unavailable', { source: 'url', loudness: { ...WHOLE, curveUnavailable: 'no-frames' } });
db.writeFacetResults('short', { source: 'url', loudness: { ...WHOLE, curve: { whole: series([]) } } });

const app = express();
app.use(router);
const { server, url: base } = await listen(app);
const ADMIN = { Authorization: `Basic ${Buffer.from('admin:admin-pass').toString('base64')}` };
type Answer = { fromMs?: number; toMs?: number; frameMs?: number; error?: string; id: string; peaks: number[] | null; durationMs?: number; scale?: string; reason?: string };
const get = async (path: string) => {
  const r = await fetch(`${base}${path}`, { headers: ADMIN });
  return { status: r.status, body: await r.json() as Answer };
};

after(async () => {
  server.close();
  db.close();
  await removeTempDir(stateDir);
});

test('a measured track answers its bars across the decoded length', async () => {
  const { status, body: a } = await get('/library/track/measured/peaks');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(a).sort(), ['durationMs', 'id', 'peaks', 'scale']);
  assert.equal(a.scale, 'loudness');
  assert.equal(a.id, 'measured');
  assert.equal(a.durationMs, 240_480);
  assert.equal(a.peaks!.length, 200);
  assert.ok(a.peaks!.every(p => p >= 0 && p <= 1));
  assert.equal(Math.max(...a.peaks!), 1);
  // The shape: a low intro, a full body, a fade to nothing.
  assert.ok(a.peaks![2]! < 0.2);
  assert.equal(a.peaks![100], 1);
  assert.ok(a.peaks![199]! < 0.05);
});

test('n sizes the answer; a bad n is the default, never an error', async () => {
  assert.equal((await get('/library/track/measured/peaks?n=12')).body.peaks!.length, 12);
  assert.equal((await get('/library/track/measured/peaks?n=999999')).body.peaks!.length, 2000);
  assert.equal((await get('/library/track/measured/peaks?n=wide')).body.peaks!.length, 200);
});

test('without the edges facet the bars end at the curve', async () => {
  const { body: a } = await get('/library/track/no-edges/peaks?n=50');
  assert.equal(a.durationMs, 3000 + 237 * 1000);
  assert.equal(a.peaks!.length, 50);
});

test('a track the whole-file pass has not read answers null with the reason, 200', async () => {
  for (const [id, reason] of [['untouched', 'not-measured'], ['window-only', 'not-measured'], ['unavailable', 'no-curve'], ['short', 'too-short']]) {
    const { status, body } = await get(`/library/track/${id}/peaks`);
    assert.equal(status, 200, id);
    assert.deepEqual(body, { id, peaks: null, reason }, id);
  }
});

test('404 for an id the library does not hold; 401 without admin auth', async () => {
  const gone = await get('/library/track/nope/peaks');
  assert.equal(gone.status, 404);
  assert.equal((await fetch(`${base}/library/track/measured/peaks`)).status, 401);
});

// ---- the 25 ms levels (#2691) ----------------------------------------------

test('a fine bar is the loudest of its frames, against the whole track', () => {
  const fine = { frameMs: 25, floorDb: -80, levels: Uint8Array.from([0, 255, 191, 191, 0, 0, 191, 0]) };
  const all = peaksFromFine(fine, 8, 200)!;
  assert.deepEqual(all.peaks, [0, 1, 0.099, 0.099, 0, 0, 0.099, 0]);
  assert.deepEqual([all.scale, all.durationMs, all.frameMs], ['rms', 200, 25]);
  assert.ok(!('fromMs' in all), 'no range asked, none said');
  assert.deepEqual(peaksFromFine(fine, 4, 200)!.peaks, [1, 0.099, 0, 0.099], 'a hit survives a wider bar');
  // A range with no hit in it is not scaled up to 1.
  assert.deepEqual(peaksFromFine(fine, 2, 200, { fromMs: 50, toMs: 100 })!.peaks, [0.099, 0.099]);
  // Narrower than a frame: the frame it sits in.
  assert.deepEqual(peaksFromFine(fine, 4, 200, { fromMs: 25, toMs: 75 })!.peaks, [1, 1, 0.099, 0.099]);
  // A short last frame still reaches the last bar; a silent file is all zeros.
  assert.deepEqual(peaksFromFine({ ...fine, levels: Uint8Array.from([10, 10, 255]) }, 1, 52, { fromMs: 40, toMs: null })!.peaks, [1]);
  assert.deepEqual(peaksFromFine({ ...fine, levels: new Uint8Array(4) }, 2, 100)!.peaks, [0, 0]);
  // A decoded length from another file is not believed.
  assert.equal(peaksFromFine(fine, 8, 150)!.durationMs, 200);
  assert.equal(peaksFromFine(fine, 8, 9_000)!.durationMs, 200);
  assert.equal(peaksFromFine(fine, 8, 181)!.durationMs, 181);
});

test('the levels are read only when they could be the answer', () => {
  let reads = 0;
  const read = () => { reads += 1; return null; };
  const src = { curveJson: JSON.stringify(CURVE), decodedDurationMs: 240_480 };
  const whole = { fromMs: 0, toMs: null };
  detailedTrackPeaks(src, 200, null, read);
  detailedTrackPeaks(src, 2000, null, read);
  detailedTrackPeaks(src, 238, whole, read);
  detailedTrackPeaks({ ...src, curveJson: null }, 2000, whole, read);
  assert.equal(reads, 0);
  detailedTrackPeaks(src, 239, whole, read);
  assert.equal(reads, 1, 'one more bar than the curve has points');
});

const raw = async (path: string) => (await fetch(`${base}${path}`, { headers: ADMIN })).text();

test('no range: the same bytes with or without the levels, at any n', async () => {
  for (const q of ['', '?n=', '?n=wide', '?n=12', '?n=200', '?n=238', '?n=2000', '?from=&to=', '?n=2000&from=&to=']) {
    const [withFine, without] = [await raw(`/library/track/fine/peaks${q}`), await raw(`/library/track/measured/peaks${q}`)];
    assert.equal(withFine.replace('"fine"', '"measured"'), without, q);
    assert.equal(JSON.parse(withFine).scale, 'loudness');
  }
});

// The Library preview asks for 120 bars and an installed desktop app for 2000,
// neither reading `scale`: a stored series must never change their answer.
test('a short track without a range stays on loudness once the levels are stored', async () => {
  const short = { whole: series(Array.from({ length: 58 }, (_, i) => (i % 7 ? -90 : -160))) };
  const edges = { leadMs: 0, tailMs: 0, durationMs: 60_000 };
  db.upsertTrackMeta('brief', { ...song, duration: 60 });
  db.writeFacetResults('brief', { source: 'url', loudness: { ...WHOLE, curve: short }, edges });
  const paths = ['120', '2000'].map(n => `/library/track/brief/peaks?n=${n}`);
  const before = await Promise.all(paths.map(raw));
  db.writeFacetResults('brief', { source: 'url', loudness: { ...WHOLE, version: 3, curve: short, fineLevels: { ...FINE, levels: FRAMES.subarray(0, 2400) } }, edges });
  assert.deepEqual(await Promise.all(paths.map(raw)), before);
  assert.equal(JSON.parse(before[0]!).scale, 'loudness');
  assert.equal((await get('/library/track/brief/peaks?n=120&from=0')).body.scale, 'rms', 'from=0 is how a whole-track view asks');
  // And a file too short for the curve keeps its reason.
  db.writeFacetResults('brief', { source: 'url', loudness: { ...WHOLE, version: 3, curve: { whole: series([]) }, fineLevels: { ...FINE, levels: FRAMES.subarray(0, 80) } }, edges: { ...edges, durationMs: 2000 } });
  assert.deepEqual((await get('/library/track/brief/peaks?n=120')).body, { id: 'brief', peaks: null, reason: 'too-short' });
  assert.equal((await get('/library/track/brief/peaks?n=120&to=2000')).body.scale, 'rms');
});

test('more bars than the curve has points are the 25 ms levels, hits and all', async () => {
  const { body: a } = await get('/library/track/fine/peaks?n=300&from=60000&to=67500');
  assert.deepEqual(Object.keys(a).sort(), ['durationMs', 'frameMs', 'fromMs', 'id', 'peaks', 'scale', 'toMs']);
  assert.deepEqual([a.scale, a.fromMs, a.toMs, a.durationMs, a.frameMs], ['rms', 60_000, 67_500, 240_480, 25]);
  assert.deepEqual(a.peaks!.flatMap((p, i) => (p === 1 ? [i] : [])), Array.from({ length: 15 }, (_, i) => i * 20));
  assert.ok(a.peaks!.every(p => p === 1 || p === 0.099));
  // The whole track, asked for as a range.
  const all = (await get('/library/track/fine/peaks?n=2000&from=0')).body;
  assert.deepEqual([all.scale, all.fromMs, all.toMs, all.peaks!.length], ['rms', 0, 240_480, 2000]);
  // A range the curve has points enough for stays on it.
  const few = (await get('/library/track/fine/peaks?n=10&from=60000&to=120000')).body;
  assert.deepEqual([few.scale, few.fromMs, few.toMs, few.peaks!.length], ['loudness', 60_000, 120_000, 10]);
});

test('without levels a range is the loudness curve over it', async () => {
  for (const id of ['measured', 'fine-none']) {
    const { body: a } = await get(`/library/track/${id}/peaks?n=300&from=0&to=30000`);
    assert.deepEqual([a.scale, a.peaks!.length, a.fromMs, a.toMs, a.durationMs], ['loudness', 300, 0, 30_000, 240_480], id);
    assert.ok(a.peaks![0]! < 0.2 && a.peaks![299] === 1, 'the intro, then the body');
  }
  assert.deepEqual((await get('/library/track/untouched/peaks?n=300&from=0&to=30000')).body, { id: 'untouched', peaks: null, reason: 'not-measured' });
});

test('the range edges: open ends, a clamp, and what is refused', async () => {
  const tail = (await get('/library/track/fine/peaks?from=240000&to=999999999')).body;
  assert.deepEqual([tail.fromMs, tail.toMs, tail.scale], [240_000, 240_480, 'rms']);
  assert.deepEqual([(await get('/library/track/fine/peaks?from=1000')).body.toMs, (await get('/library/track/fine/peaks?to=1000')).body.fromMs], [240_480, 0]);
  for (const q of ['from=5&to=5', 'from=9&to=5', 'to=0', 'from=-1', 'from=1.5', 'from=abc', 'from=1&from=2', 'to=1e3', 'from=9999999999', 'from=240480', 'n=50&from=300000&to=300100']) {
    const { status, body } = await get(`/library/track/fine/peaks?${q}`);
    assert.equal(status, 400, q);
    assert.match(body.error!, /from|to/, q);
  }
  assert.equal((await get('/library/track/nope/peaks?from=1')).status, 404);
});
