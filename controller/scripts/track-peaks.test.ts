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
//   - an answer with bars names its scale (`loudness`), so a later true-peak
//     series can be told apart;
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
const { barCount, peaksFromSeries, trackPeaks, DEFAULT_BARS, MAX_BARS } = await import('../src/music/track-peaks.js');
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

// ---- the route, over the analyzer's own writer -----------------------------

await db.open({ embeddingDim: 8, adoptStoredDim: true });
const song = { title: 'Song', artist: 'Artist', album: 'Album', duration: 240 };
for (const id of ['measured', 'no-edges', 'window-only', 'unavailable', 'short', 'untouched']) db.upsertTrackMeta(id, song);

// A 4 min track: a quiet intro, a loud body, a fade.
const body = Array.from({ length: 238 }, (_, i) => (i < 20 ? -260 : i > 220 ? -260 - (i - 220) * 20 : -90));
const CURVE = { whole: series(body), head: { startMs: 3000, stepMs: 500, lufs: [-260, -260] }, tail: { startMs: 220_000, stepMs: 500, lufs: [-300, -1000] } };
const WHOLE = { loudnessLufs: -10.1, peakDb: -0.3, samplePeakDb: -0.6, loudnessRangeLu: 6.2, version: 2 };
db.writeFacetResults('measured', { source: 'url', loudness: { ...WHOLE, curve: CURVE }, edges: { leadMs: 0, tailMs: 900, durationMs: 240_480 } });
db.writeFacetResults('no-edges', { source: 'url', loudness: { ...WHOLE, curve: CURVE } });
db.upsertTrackAnalysis('window-only', { bpm: 120, musicalKey: 'Am', loudnessLufs: -10, peakDb: -1 });
db.writeFacetResults('unavailable', { source: 'url', loudness: { ...WHOLE, curveUnavailable: 'no-frames' } });
db.writeFacetResults('short', { source: 'url', loudness: { ...WHOLE, curve: { whole: series([]) } } });

const app = express();
app.use(router);
const { server, url: base } = await listen(app);
const ADMIN = { Authorization: `Basic ${Buffer.from('admin:admin-pass').toString('base64')}` };
type Answer = { id: string; peaks: number[] | null; durationMs?: number; scale?: string; reason?: string };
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
