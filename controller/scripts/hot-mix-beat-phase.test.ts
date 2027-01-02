// How far a DJ Hot Mix seam moves the incoming cue-in so both tracks' on-beat
// percussion lands together:
//   - the live check (music/percussion-phase.ts percussionPhase): the drift is
//     incoming minus outgoing (B - A), positive when the incoming lands late,
//     and anything unclear stays grid on grid;
//   - the choice (music/percussion-phase-policy.ts seamPhaseOf): the live
//     correction first, the stored values only where it refused, the 5 ms
//     floor, the 45 ms cap, windows not in use.
// The measurements are percussion-phase.test.ts and
// percussion-phase-stored.test.ts; the queue side is hot-mix-planner.test.ts.
// Run: npm test -- hot-mix-beat-phase
import assert from 'node:assert/strict';
import test from 'node:test';
import { ON_BEAT_SEC, SHIFT_MAX_SEC, percussionPhase, type BeatOffset } from '../src/music/percussion-phase.js';
import * as P from '../src/music/percussion-phase-policy.js';

const near = (x: number, y: number, eps = 0.0005) => assert.ok(Math.abs(x - y) <= eps, `${x} vs ${y}`);

test('B late against A moves its cue-in later by the drift in its own file seconds', () => {
  // A seam heard 18 ms off on air: percussion -24 ms on A's grid and -9 on
  // B's, so B's lands 15 ms after A's.
  const a: BeatOffset = { offsetSec: -0.0239, share: 0.92, beats: 32 };
  const b: BeatOffset = { offsetSec: -0.0087, share: 0.98, beats: 32 };
  const v = percussionPhase(a, b, 1.01637);
  assert.ok(v.ok);
  near(v.driftSec, -0.0087 / 1.01637 + 0.0239, 1e-5);
  near(v.cueShiftSec, v.driftSec * 1.01637, 1e-5);
  // B early: the cue-in moves earlier (negative), which shiftInCue may turn into a wait.
  const early = percussionPhase(b, a, 1);
  assert.ok(early.ok && early.cueShiftSec < 0);
  // A ramping on a split seam reads its offset at its own closing tempo.
  const split = percussionPhase(a, b, 0.98, 1.02);
  assert.ok(split.ok);
  near(split.driftSec, -0.0087 / 0.98 + 0.0239 / 1.02, 1e-5);
});

test('anything unclear stays grid on grid', () => {
  const ok: BeatOffset = { offsetSec: 0.005, share: 0.95, beats: 32 };
  assert.match((percussionPhase(null, ok, 1) as { reason: string }).reason, /no outgoing beats/);
  assert.match((percussionPhase(ok, { ...ok, share: 0.2 }, 1) as { reason: string }).reason, /no clear on-beat percussion in the incoming/);
  assert.match((percussionPhase({ ...ok, offsetSec: ON_BEAT_SEC + 0.01 }, ok, 1) as { reason: string }).reason, /outgoing track's percussion is off the beat/);
  const far = percussionPhase({ ...ok, offsetSec: -0.025 }, { ...ok, offsetSec: 0.025 }, 1);
  assert.ok(!far.ok && /drift \+50 ms \(B - A\), past the 30 ms cap/.test(far.reason), JSON.stringify(far));
  assert.equal(SHIFT_MAX_SEC, 0.03);
});

test('the drift sign is incoming minus outgoing: positive when B lands late, as the clip verifier reads it', () => {
  const at = (offsetSec: number): BeatOffset => ({ offsetSec, share: 0.9, beats: 32 });
  const late = percussionPhase(at(0), at(0.012), 1);
  assert.ok(late.ok);
  assert.ok(late.driftSec > 0, 'B 12 ms after its grid, A on its: +12 ms');
  near(late.driftSec, 0.012, 1e-9);
  assert.ok(late.cueShiftSec > 0, 'a late B starts later in its file, so it plays sooner');
  const early = percussionPhase(at(0.012), at(0), 1);
  assert.ok(early.ok && early.driftSec < 0 && early.cueShiftSec < 0);
});

// ─── The seam's choice ──────────────────────────────────────────────────────

const beats = (from: number, n: number) => Array.from({ length: n }, (_, k) => from + k * 0.5);
const win = (fromSec: number, toSec: number, offsetMs: number) => ({ fromSec, toSec, offsetMs, spreadMs: 1, kept: 4, subs: 4 });
const stored = (entry: number | null, exit: number | null) => ({
  open: null, entry: entry == null ? null : win(10, 42, entry), exit: exit == null ? null : win(200, 264, exit),
});
const refused = { ok: false as const, reason: 'no clear on-beat percussion in the outgoing track' };
const seam = (over: Partial<P.SeamPhaseInput> = {}) => P.seamPhaseOf({
  live: refused, a: stored(null, -28), b: stored(3, null), aBeats: beats(230, 33), bBeats: beats(26, 33), r: 1, ...over,
});

test('in use: half the overlap beats inside a measured window of that end, the one holding most', () => {
  const phase = { entry: win(100, 132, -20), open: win(0.5, 32.5, -8), exit: win(200, 264, 4) };
  const of = (end: 'head' | 'tail', from: number, n: number, p = phase) => P.storedOffsetFor(p, end, beats(from, n));
  assert.deepEqual(of('head', 116, 32), { offsetSec: -0.02, window: 'entry' });
  assert.deepEqual(of('head', 116, 64), { offsetSec: -0.02, window: 'entry' }, 'half inside of 64');
  assert.equal(of('head', 124, 64), null, 'a quarter inside');
  assert.deepEqual(of('head', 2, 64), { offsetSec: -0.008, window: 'open' });
  assert.deepEqual(of('tail', 240, 32), { offsetSec: 0.004, window: 'exit' });
  assert.equal(of('tail', 290, 32), null);
  assert.equal(of('tail', 116, 32), null, 'a head window is never read for a tail');
  assert.deepEqual(of('head', 112, 64, { ...phase, open: win(90, 140, -9) }), { offsetSec: -0.009, window: 'open' });
});

test('seam: a live correction that passed its gate is kept as it is', () => {
  assert.deepEqual(seam({ live: { ok: true, driftSec: -0.0017, cueShiftSec: -0.0018 } }), { source: 'live', driftSec: -0.0017, cueShiftSec: -0.0018 });
});

test('seam: where the live check refused or never ran, the stored tail and head decide, B - A', () => {
  const want = { source: 'stored', driftSec: 0.031, cueShiftSec: 0.031, windows: ['exit', 'entry'] };
  assert.deepEqual(seam(), want);
  assert.deepEqual(seam({ live: null }), want, 'no time to measure');
  // Each side at its own tempo; the shift is in B's file seconds.
  const split = seam({ r: 0.98, q: 1.02 });
  assert.ok(split.source === 'stored');
  near(split.driftSec, 0.003 / 0.98 + 0.028 / 1.02, 1e-6);
  near(split.cueShiftSec, split.driftSec * 0.98, 1e-6);
});

test('seam: under 5 ms stays grid on grid, past 45 ms is refused, the 30 ms live cap is not the stored one', () => {
  assert.deepEqual(seam({ a: stored(null, -10), b: stored(-14.9, null) }), { source: 'stored', driftSec: -0.0049, cueShiftSec: 0, windows: ['exit', 'entry'] });
  for (const [a, b, shift] of [[-10, -15, -0.005], [-45, -11, 0.034], [-40, 5, 0.045]] as const) {
    const v = seam({ a: stored(null, a), b: stored(b, null) });
    assert.ok(v.source === 'stored' && v.cueShiftSec === shift, JSON.stringify(v));
  }
  assert.deepEqual(seam({ a: stored(null, -40), b: stored(5.6, null) }), { source: 'none', reason: 'stored drift 46 ms, past the 45 ms cap' });
});

test('seam: nothing stored, one side unmeasured, or a window the seam does not play through leaves the live outcome', () => {
  const none = { source: 'none', reason: null };
  assert.deepEqual(seam({ a: null }), none);
  assert.deepEqual(seam({ b: stored(null, 3) }), none, 'B has a tail, no head');
  assert.deepEqual(seam({ b: { entry: { fromSec: 10, toSec: 42, why: 'windows disagree', subs: 4 }, open: null, exit: null } }), none);
  assert.deepEqual(seam({ bBeats: beats(60, 33) }), none, 'B enters past its head window');
  assert.deepEqual(seam({ aBeats: beats(280, 33) }), none, 'A leaves past its tail window');
});
