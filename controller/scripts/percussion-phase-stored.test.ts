// The stored percussion phase (music/percussion-phase-policy.ts, -measure.ts):
//   - the robust rule over 16-beat folds: share and on-beat gates (16th hats
//     read a quarter beat early and are refused), the outlier drop, the spread;
//   - measured from audio: a grid whose period is a hair off, which smears one
//     64-beat fold, still reads per window;
//   - the windows on the structure, and the stored shape.
// When it is measured and how long it lives is bar-structure.test.ts.
// Run: `npm test -- percussion-phase-stored`.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { barsOf } from './test-utils/bars.js';
import { hats, wavOf } from './test-utils/hats.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { beatOffset, decodeHighBand, PHASE_SR, type BeatOffset } from '../src/music/percussion-phase.js';
import * as P from '../src/music/percussion-phase-policy.js';
import * as M from '../src/music/percussion-phase-measure.js';
import { structurePoints } from '../src/music/structure-policy.js';

const dir = createTempDir(join(tmpdir(), 'subwave-perc-phase-stored-'));
after(() => removeTempDir(dir));

const fold = (ms: number, share = 0.4): BeatOffset => ({ offsetSec: ms / 1000, share, beats: 16 });
const near = (got: number, want: number, tol: number, what = '') => assert.ok(Math.abs(got - want) <= tol, `${what} ${got} vs ${want}`);

// ─── The robust rule ────────────────────────────────────────────────────────

test('robust: the median of the clear on-beat folds, outliers dropped', () => {
  assert.deepEqual(P.robustPhase([fold(-27.8), fold(-27.9), fold(-26.0), fold(-57, 0.5), null]),
    { ok: true, offsetMs: -27.8, spreadMs: 1.9, kept: 3, subs: 5 });
});

test('robust: a fold under the share floor or off the beat is not kept; 16th hats are refused', () => {
  const at = P.robustPhase([fold(-10, P.SUB_MIN_SHARE), fold(-11, 0.2), fold(-30, 0.19)]);
  assert.ok(at.ok && at.kept === 2 && at.offsetMs === -10.5, JSON.stringify(at));
  // 16th-note hats a quarter beat early at 128 BPM (-117 ms) are no on-beat
  // point, however clear.
  assert.deepEqual(P.robustPhase([fold(-117.2, 0.9), fold(-117.0, 0.9), fold(-116.8, 0.9)]), { ok: false, why: 'no clear on-beat percussion', subs: 3 });
  assert.ok(P.robustPhase([fold(60), fold(59)]).ok, '60 ms is on the beat, 60.1 is not');
  assert.equal(P.robustPhase([fold(60.1), fold(-60.1), fold(10)]).ok, false);
});

test('robust: two needed, no pair 10 ms apart, a spread over 8 ms', () => {
  assert.deepEqual(P.robustPhase([fold(-20)]), { ok: false, why: 'too few beats', subs: 1 });
  assert.deepEqual(P.robustPhase([fold(-20), fold(-5), fold(10)]), { ok: false, why: 'no two windows agree', subs: 3 });
  assert.deepEqual(P.robustPhase([fold(-14), fold(-10), fold(-5)]), { ok: false, why: 'windows disagree', subs: 3 });
  assert.ok(P.robustPhase([fold(-14), fold(-10), fold(-6)]).ok);
});

// ─── Measured from audio ────────────────────────────────────────────────────

test('measured: a grid a hair off the music smears the 64-beat fold, the 16-beat folds still read it', () => {
  // The music's beat every 0.5 s with its hats 30 ms early; the grid's period
  // 0.02 % long, so the grid walks 6 ms through 64 beats.
  const pcm = hats(Array.from({ length: 70 }, (_, k) => 1.97 + k * 0.5), 40);
  const grid = Array.from({ length: 64 }, (_, k) => 2 + k * 0.5 * 1.0002);
  assert.ok(beatOffset(pcm, PHASE_SR, 0, grid)!.share < 0.35);
  const subs = M.slicedSubWindowOffsets(pcm, 0, grid);
  // Each slice folds exactly as the whole decode would.
  assert.deepEqual(subs, [0, 1, 2, 3].map((i) => beatOffset(pcm, PHASE_SR, 0, grid.slice(i * 16, i * 16 + 16))));
  const r = P.robustPhase(subs);
  assert.ok(r.ok, JSON.stringify({ r, subs }));
  near(r.offsetMs, -33, 2.5, 'offset');
});

test('measured from a file: one decode per end, head and tail apart', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 && 'no ffmpeg' }, async () => {
  // 120 bars of 2 s from 1 s; first hard kick bar 21, last bar 100. Hats 12 ms
  // late up to bar 69, 25 ms early from bar 70 on. The grid sits off the sample
  // lattice (37 µs), as a real one does.
  const segments = [{ anchorMs: 1000.037, periodUs: 500_000, beats: 480, downbeatMs: 1000.037 }];
  const beats = P.gridBeats(segments);
  const file = join(dir, 'hats.wav');
  writeFileSync(file, wavOf(hats(beats.map((b) => (b < 139 ? b + 0.012 : b - 0.025)), 245)));
  const bars = barsOf(120, 120, 21, 100, 1000);
  const m = await M.measureStoredPhase(file, segments, bars);
  assert.ok(m.ok, JSON.stringify(m));
  // Each end's decode folds exactly as the whole file's decode does.
  const whole = (await decodeHighBand(file, 0, 246, 60_000)).pcm!;
  const windows = P.phaseWindowsOf(structurePoints(bars), bars.runs);
  const want = { entry: [12, 9, 41, 4], open: [12, 1, 33, 4], exit: [-25, 169, 233, 8] } as const;
  for (const k of ['entry', 'open', 'exit'] as const) {
    const w = m.phase[k]!;
    assert.deepEqual(w, P.storedWindowOf(windows[k]!, P.robustPhase(M.slicedSubWindowOffsets(whole, 0, P.windowBeats(beats, windows[k]!)))), k);
    const [ms, from, to, subs] = want[k];
    assert.ok('offsetMs' in w, `${k}: ${JSON.stringify(w)}`);
    near(w.offsetMs, ms, 1.5, k);
    assert.deepEqual([w.fromSec, w.toSec, w.subs], [from, to, subs], k);
  }
  const missing = await M.measureStoredPhase(join(dir, 'none.wav'), segments, bars);
  assert.ok(!missing.ok && /ffmpeg exit/.test(missing.reason), JSON.stringify(missing));
});

// ─── Windows and the stored shape ───────────────────────────────────────────

test('windows: 16 bars before the first hard kick, the first 16, 16 up to and after the last kick', () => {
  const at = (n: number, first: number, last: number) => {
    const b = barsOf(120, n, first, last);
    return P.phaseWindowsOf(structurePoints(b), b.runs);
  };
  assert.deepEqual(at(150, 65, 100), {
    entry: { fromSec: 96.5, toSec: 128.5 }, open: { fromSec: 0.5, toSec: 32.5 }, exit: { fromSec: 168.5, toSec: 232.5 },
  });
  // A kick on bar 3 has two bars before it; a last kick near the end is cut at the last bar.
  const short = at(110, 3, 100);
  assert.deepEqual([short.entry, short.exit], [{ fromSec: 0.5, toSec: 4.5 }, { fromSec: 168.5, toSec: 220.5 }]);
  assert.equal(at(110, 1, 100).entry, null, 'no bar before a kick on bar 1');
  assert.deepEqual(at(10, 1, 10), { entry: null, open: { fromSec: 0.5, toSec: 20.5 }, exit: null });
});

test('stored: read back as written, null for another version or anything malformed', () => {
  const phase = {
    entry: { fromSec: 1, toSec: 33, offsetMs: -12.5, spreadMs: 1.2, kept: 4, subs: 4 }, open: null,
    exit: { fromSec: 200, toSec: 264, why: 'windows disagree', subs: 8 },
  };
  const json = P.storedPhaseJson(phase);
  assert.deepEqual(P.parseStoredPhase(json), phase);
  assert.equal(P.parseStoredPhase(json.replace('"v":1', '"v":2')), null);
  for (const bad of [null, '', '{', 'null']) assert.equal(P.parseStoredPhase(bad), null);
  assert.equal(P.parseStoredPhase(json.replace('-12.5', '75'))!.entry, null, 'off the beat');
});
