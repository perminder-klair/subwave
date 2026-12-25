// Which beat starts the bar, from where the kick comes back
// (src/music/bar-phase-policy.ts), pure.
//
// Pinned here:
//   - the yardstick: transition bars of 2, 3 and 4 only, entries only, with
//     ENTRY_SIDE_BARS quiet and full bars either side;
//   - every phase scored from one measurement of per-beat kicks: the right
//     line found among four, the line one beat late told apart;
//   - the margins: >= 2 clean entries, 2:1 over every other phase and over
//     its own straddles + one-beat entries;
//   - the halfbar group's two competitors;
//   - a one-beat winner never moves a line (TRUSTED_SHIFTS): held, with the
//     winner still reported;
//   - the bars of a per-beat kick string, grouped from any beat.
// Run: npm test -- bar-phase-policy

import test from 'node:test';
import assert from 'node:assert/strict';
import * as K from '../src/music/bar-phase-policy.js';

const Q = 6; // quiet bars before each entry
const F = 8; // full bars after it
// The per-beat kicks of a track whose kick comes back once per cycle,
// `shifts[i]` beats after the line the bars are grouped on (the right line
// for that entry is that line moved by that many beats), as "1"/"0".
function hitsOf(shifts: readonly number[]): string {
  const beats: boolean[] = [];
  for (const s of shifts) {
    for (let b = 0; b < (Q + F + 1) * 4; b++) beats.push(b >= Q * 4 + s && b < (Q + F) * 4 + s);
  }
  for (let i = 0; i < Q * 4; i++) beats.push(false);
  return beats.map((b) => (b ? '1' : '0')).join('');
}
const BAR_US = 1_935_484;
const barsOf = (shifts: readonly number[]) => K.kickBarsOf(hitsOf(shifts), 0, 480, BAR_US / 4);

test('the rule\'s figures', () => {
  assert.deepEqual(K.BAR_PHASE_RULE, { entrySideBars: 4, quietMaxKicks: 1, fullKicks: 4, minClean: 2, margin: 2 });
  assert.deepEqual(K.TRUSTED_SHIFTS, [0, 2]);
  assert.deepEqual(K.COMPETING, { halfbar: [0, 2], phase: [0, 1, 2, 3] });
});

test('the yardstick: transition bars of 2, 3 and 4 only, entries only', () => {
  // quiet x4, transition, full x4: one entry; 0 and 1 are the same entry seen
  // a bar early, and exits are never read.
  assert.deepEqual(K.entryTransitions([0, 0, 0, 0, 4, 4, 4, 4, 4, 0, 0, 0, 0, 0]), [4]);
  assert.deepEqual(K.entryTransitions([0, 0, 0, 0, 0, 2, 4, 4, 4, 4]), [2]);
  assert.deepEqual(K.entryTransitions([1, 0, 1, 0, 3, 4, 4, 4, 4]), [3]);
  assert.deepEqual(K.entryTransitions([0, 0, 0, 2, 4, 4, 4, 4]), [], 'only three quiet bars');
  assert.deepEqual(K.entryTransitions([0, 0, 0, 0, 4, 4, 4, 3, 4]), [], 'a full side that breaks');
  assert.deepEqual(K.entryTransitions([2, 0, 0, 0, 0, 4, 4, 4, 4, 4]), [4], 'two kicks is not quiet: the entry seen a bar early is not read');
  // With the masks: a four whose previous bar ends on a kick is a beat late.
  assert.deepEqual(K.entryTransitions([0, 0, 0, 1, 4, 4, 4, 4, 4], [0, 0, 0, 8, 15, 15, 15, 15, 15]), [K.LATE_ENTRY]);
  assert.deepEqual(K.entryTransitions([0, 0, 0, 1, 4, 4, 4, 4, 4], [0, 0, 0, 1, 15, 15, 15, 15, 15]), [4]);
});

test('phase k regroups the beats from beat k of each run', () => {
  // Bar masks 0b1100 then 0b1111: phase 2's first bar is beats 2,3 + 0,1 = 4.
  assert.deepEqual(K.phaseBarMasks([0b1100, 0b1111], [[0, BAR_US, 2]], 2), [0b1111]);
  assert.deepEqual(K.phaseBarMasks([0b1000, 0b0111], [[0, BAR_US, 2]], 3), [0b1111]);
  assert.deepEqual(K.phaseBarMasks([0b0001, 0b0001], [[0, BAR_US, 2]], 1).map(K.popcount4), [1]);
  // A bar never borrows across runs.
  assert.deepEqual(K.phaseBarMasks([0b1100, 0b1111, 0b1111], [[0, BAR_US, 1], [5000, BAR_US, 2]], 2), [0b1111]);
  assert.deepEqual(K.phaseBarMasks([3, 5], [[0, BAR_US, 2]], 0), [3, 5]);
});

test('four phases: the kicks find the right line, a beat late told apart', () => {
  for (const s of [0, 1, 2, 3]) {
    const v = K.resolveBarPhase(barsOf([s, s]), 'phase');
    assert.equal(v.winner, s, K.formatScores(v.scores));
    // A one-beat winner holds the bars (TRUSTED_SHIFTS): found, never moved.
    if (s % 2) {
      assert.equal(v.shift, null, `line ${s}: ${K.formatScores(v.scores)}`);
      assert.match(v.why, new RegExp(`one beat ${s === 1 ? 'later' : 'earlier'}: a one-beat move is not trusted`));
    } else assert.equal(v.shift, s, `line ${s}: ${K.formatScores(v.scores)}`);
    const win = v.scores.find((x) => x.phase === s)!;
    assert.deepEqual([win.clean, win.straddle, win.oneBeat], [2, 0, 0]);
    // One beat late reads clean on the bar counts alone: a one-beat entry here.
    const late = v.scores.find((x) => x.phase === (s + 1) % 4)!;
    assert.deepEqual([late.clean, late.oneBeat], [0, 2], K.formatScores(v.scores));
    const off2 = v.scores.find((x) => x.phase === (s + 2) % 4)!;
    assert.equal(off2.straddle, 2);
  }
  assert.equal(K.resolveBarPhase(barsOf([0, 0]), 'phase').why, 'the kicks confirm the line');
  assert.equal(K.resolveBarPhase(barsOf([2, 2]), 'phase').why, 'the kicks put the line 2 beats later');
});

test('the margins: >= 2 clean entries, 2:1 over every other phase and over its own misses', () => {
  const shift = (shifts: number[], group: K.KickGroup = 'phase') => K.resolveBarPhase(barsOf(shifts), group).shift;
  assert.equal(shift([0]), null, 'one clean entry is not enough');
  assert.equal(shift([0, 0, 2]), 0, '2 vs 1: exactly 2:1');
  assert.equal(shift([0, 0, 0, 2]), 0);
  assert.equal(shift([0, 0, 2, 2]), null, 'a tie');
  assert.equal(shift([0, 0, 0, 2, 2]), null, '3 vs 2: under 2:1');
  assert.equal(shift([2, 2, 2, 2, 0, 0]), 2);
  // Its own one-beat entries count against it (a line one beat early reads 3).
  assert.equal(shift([0, 0, 3]), 0);
  assert.equal(shift([0, 0, 3, 3]), null, 'two one-beat-early entries against two clean');
  // The pure rule on scores.
  const sc = (c: number, s: number, o: number, phase = 0) => ({ phase, clean: c, straddle: s, oneBeat: o });
  assert.equal(K.winningPhase([sc(2, 1, 0), sc(0, 0, 0, 2)]), 0);
  assert.equal(K.winningPhase([sc(2, 1, 1), sc(0, 0, 0, 2)]), null);
  assert.equal(K.winningPhase([sc(4, 0, 0), sc(2, 0, 0, 2)]), 0);
  assert.equal(K.winningPhase([sc(4, 0, 0), sc(3, 0, 0, 2)]), null);
  assert.equal(K.winningPhase([sc(1, 0, 0)]), null);
  assert.equal(K.winningPhase([]), null);
});

test('halfbar: only the line as grouped and two beats on compete', () => {
  assert.equal(K.resolveBarPhase(barsOf([2, 2]), 'halfbar').shift, 2);
  assert.equal(K.resolveBarPhase(barsOf([0, 0]), 'halfbar').shift, 0);
  // The right line is one beat off: neither competitor wins.
  const v = K.resolveBarPhase(barsOf([1, 1]), 'halfbar');
  assert.equal(v.shift, null);
  assert.equal(v.winner, null);
  assert.deepEqual(v.scores.map((s) => s.phase), [0, 2]);
});

test('no measurement, no entry, entries that disagree: held, each with its reason', () => {
  assert.equal(K.resolveBarPhase(null, 'phase').why, 'no kick measurement');
  assert.equal(K.resolveBarPhase(K.kickBarsOf('', 0, 0, 500_000), 'phase').why, 'no kick measurement');
  assert.equal(K.resolveBarPhase(K.kickBarsOf('1'.repeat(120), 0, 0, 500_000), 'phase').why, 'no kick entry');
  assert.equal(K.resolveBarPhase(barsOf([0, 0, 2, 2]), 'phase').why, 'the kick entries do not agree on one line');
});

test('the bars of a per-beat kick string, grouped from any beat', () => {
  // Beats 0..9: kicks on 1, 2, 4, 5, 6, 7, 9.
  const hits = '0110111101';
  const at0 = K.kickBarsOf(hits, 0, 1000, 500_000);
  assert.deepEqual(at0.beatKicks, [0b0110, 0b1111], 'two whole bars; beats 8, 9 are no bar');
  assert.deepEqual(at0.runs, [[1000, 2_000_000, 2]]);
  const at2 = K.kickBarsOf(hits, 2, 1000, 500_000);
  assert.deepEqual(at2.beatKicks, [0b1101, 0b1011]);
  assert.deepEqual(at2.runs, [[2000, 2_000_000, 2]], 'the run starts on the first grouped beat');
  // Grouping from beat 2 is phase 2 of the grouping from beat 0, plus the last bar.
  const long = hitsOf([2, 2, 0]);
  const from0 = K.kickBarsOf(long, 0, 0, 500_000);
  const from2 = K.kickBarsOf(long, 2, 1000, 500_000);
  assert.deepEqual(K.phaseBarMasks(from0.beatKicks, from0.runs, 2), from2.beatKicks.slice(0, from0.beatKicks.length - 1));
  assert.deepEqual(K.kickBarsOf('111', 0, 0, 500_000).beatKicks, [], 'under a bar: none');
});
