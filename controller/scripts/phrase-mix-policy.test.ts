// The phrase mix's placement on its own: where the transition starts in the
// outgoing track, where the incoming one enters, how long it lasts, and every
// reason it stands down (the queue then searches for the seam),
// including an entry that would skip a main section or more than a DJ intro,
// a real extended mix whose two-bar drum fills once sent the entry 4 min in,
// the exit's mirror guards, and the exit's anchor (the last full phrase,
// unless the last hard kick's exit already lands in an outro) with the two
// aired records whose exit was read minutes early.
// Run: npm test -- phrase-mix-policy
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ENTRY_MAX_BARS, planPhraseWindow, type PhraseInput, type PhraseSide } from '../src/music/phrase-mix-policy.js';
import { EXIT_MAX_BARS } from '../src/music/hot-mix-seam.js';
import { rawFullBars, structurePoints, type StructurePoints } from '../src/music/structure-policy.js';

// Four-beat bars at 120 BPM (2 s), bar 1 at 0.5 s: bar k starts at 0.5 + 2(k-1).
const at = (bar: number) => 0.5 + 2 * (bar - 1);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const RUNS = (bars: number): Array<[number, number, number]> => [[500, 2_000_000, bars]];

const points = (bars: number, first: number | null, last: number | null, full = first, phrase = full, lastPhrase = last): StructurePoints => ({
  bars,
  fullSectionStart: full,
  firstHardKick: first,
  lastHardKick: last,
  firstFullPhrase: phrase,
  lastFullPhrase: lastPhrase,
  introBars: first == null ? null : first - 1,
  outroBars: last == null ? null : bars - last,
});

// Bars at the full levels for synthetic points: the full section to the last
// full phrase, every other bar under them.
const fullOf = (p: StructurePoints) => Array.from({ length: p.bars }, (_, i) =>
  p.fullSectionStart != null && i + 1 >= p.fullSectionStart && i + 1 <= (p.lastFullPhrase ?? 0));

// A: 150 bars, the full section from bar 20, its last hard kick on bar 100.
const A = (over: Partial<PhraseSide & { endSec: number; rawFull: readonly boolean[] }> = {}) => {
  const a = { points: points(150, 20, 100), runs: RUNS(150), cueInSec: 0, endSec: at(151), ...over };
  return { rawFull: fullOf(a.points), ...a };
};
// B: a 64-bar DJ intro, its first hard kick on bar 65.
const B = (over: Partial<PhraseSide> = {}) => ({ points: points(200, 65, 180), runs: RUNS(200), cueInSec: 0, ...over });
const input = (bars: number, over: Partial<PhraseInput> = {}): PhraseInput => ({ bars, a: A(), b: B(), ...over });

const ok = (v: ReturnType<typeof planPhraseWindow>) => {
  assert.ok(v.ok, JSON.stringify(v));
  return v.window;
};

test('eight bars: B enters 8 bars before its first hard kick, A leaves 8 bars after its last', () => {
  const w = ok(planPhraseWindow(input(8)));
  assert.deepEqual(w, {
    bars: 8,
    aStartBar: 101, aStartSec: at(101), aCutSec: at(109),
    bEntryBar: 57, bEntrySec: at(57),
    bPunchBar: 65, bPunchSec: at(65),
  });
  // The transition lasts exactly L bars on both sides.
  assert.equal(w.aCutSec - w.aStartSec, 8 * 2);
  assert.equal(w.bPunchSec - w.bEntrySec, 8 * 2);
});

test('sixteen bars: B enters 16 bars before its kick (bar 49)', () => {
  const w = ok(planPhraseWindow(input(16)));
  assert.equal(w.bars, 16);
  assert.equal(w.bEntryBar, 49);
  assert.equal(w.aStartBar, 101);
  assert.equal(w.aCutSec, at(117));
});

test('phrases count from the kick, never from bar 1', () => {
  // A first hard kick on bar 62 (not a grid 8-bar line): B enters on bar 54.
  const w = ok(planPhraseWindow(input(8, { b: B({ points: points(200, 62, 180) }) })));
  assert.equal(w.bEntryBar, 54);
  assert.equal(w.bPunchBar, 62);
  // A last hard kick on bar 97: A's overlap starts on bar 98.
  const v = ok(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 97) }) })));
  assert.equal(v.aStartBar, 98);
});

test('a short intro shortens the transition to the whole phrases it holds', () => {
  // 12 bars before the kick: 16 asked, 8 fit.
  const w = ok(planPhraseWindow(input(16, { b: B({ points: points(200, 13, 180) }) })));
  assert.equal(w.bars, 8);
  assert.equal(w.bEntryBar, 5);
  assert.equal(w.aCutSec, at(109));
  // Exactly 8 bars before it: entry on bar 1.
  assert.equal(ok(planPhraseWindow(input(8, { b: B({ points: points(200, 9, 180) }) }))).bEntryBar, 1);
  // 32 asked, 31 bars of intro: 24.
  assert.equal(ok(planPhraseWindow(input(32, { b: B({ points: points(200, 32, 180) }) }))).bars, 24);
});

test('fewer than 8 bars before the kick: no phrase mix', () => {
  const v = planPhraseWindow(input(8, { b: B({ points: points(200, 6, 180) }) }));
  assert.equal(v.ok, false);
  assert.match((v as { reason: string }).reason, /fewer than 8 bars before its first hard kick/);
});

test('the incoming side never enters before its silence trim', () => {
  // 32 bars of intro; the trim at 3 s puts bar 1 out of reach: 24 bars.
  const w = ok(planPhraseWindow(input(32, { b: B({ points: points(200, 33, 180), cueInSec: 3 }) })));
  assert.equal(w.bars, 24);
  assert.equal(w.bEntryBar, 9);
  // Only 8 bars of intro, and the trim past bar 1: none fits.
  const v = planPhraseWindow(input(8, { b: B({ points: points(200, 9, 180), cueInSec: 5 }) }));
  assert.equal(v.ok, false);
  assert.match((v as { reason: string }).reason, /silence trim/);
});

test('a long outro: A leaves mid-outro, L bars after its last hard kick', () => {
  const w = ok(planPhraseWindow(input(8, { a: A({ points: points(200, 20, 136), runs: RUNS(200), endSec: at(201) }) })));
  assert.equal(w.aStartBar, 137);
  assert.equal(w.aCutSec, at(145));
  assert.ok(w.aCutSec < at(201) - 100, 'well before the track ends');
});

test('a short outro: the overlap moves back a phrase at a time, still anchored on the last kick', () => {
  // Three bars of outro: bars 148-150, the track ends at bar 151's line.
  const w = ok(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 147) }) })));
  assert.equal(w.aStartBar, 140);
  assert.equal(w.aCutSec, at(148));
  // A trim ending A at 280 s: back two phrases.
  const t = ok(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 147), endSec: 280 }) })));
  assert.equal(t.aStartBar, 132);
  assert.ok(t.aCutSec <= 280);
  // A cut on the track's very last bar line fits.
  const e = ok(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 142) }) })));
  assert.equal(e.aStartBar, 143);
  assert.equal(e.aCutSec, at(151));
});

test('an outgoing track too short for the transition after its full section starts: no phrase mix', () => {
  const v = planPhraseWindow(input(8, { a: A({ points: points(150, 100, 105), endSec: 205 }) }));
  assert.equal(v.ok, false);
  assert.match((v as { reason: string }).reason, /the outgoing track ends before an 8-bar transition fits/);
  // Nor before its own cue-in.
  const c = planPhraseWindow(input(8, { a: A({ points: points(150, 2, 30, 2), endSec: 50, cueInSec: 40 }) }));
  assert.equal(c.ok, false);
});

test('no full section on either side: no phrase mix', () => {
  const a = planPhraseWindow(input(8, { a: A({ points: points(150, null, null) }) }));
  assert.equal(a.ok, false);
  assert.match((a as { reason: string }).reason, /no full section on the outgoing track/);
  const b = planPhraseWindow(input(8, { b: B({ points: points(200, null, null) }) }));
  assert.equal(b.ok, false);
  assert.match((b as { reason: string }).reason, /no full section on the incoming track/);
});

test('bar times come through every run of the stored bars', () => {
  // 40 bars of 2 s from 0.2 s, then bars of 1.95 s from 80.4 s.
  const runs: Array<[number, number, number]> = [[200, 2_000_000, 40], [80_400, 1_950_000, 160]];
  const w = ok(planPhraseWindow(input(8, { b: B({ runs }) })));
  assert.equal(w.bEntrySec, r4(80.4 + 16 * 1.95));
  assert.equal(w.bPunchSec, r4(80.4 + 24 * 1.95));
  // A cut on the line after the last stored bar is the end of that bar.
  const aRuns: Array<[number, number, number]> = [[500, 2_000_000, 100], [200_500, 1_900_000, 50]];
  const e = ok(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 142), runs: aRuns, endSec: 300 }) })));
  assert.equal(e.aCutSec, r4(200.5 + 50 * 1.9));
});

test('an entry more than 56 bars past the trim is refused, a 64-bar intro\'s 56 is not', () => {
  assert.equal(ENTRY_MAX_BARS, 56);
  // A 72-bar intro: 8 bars before its kick is bar 65, 64 bars in.
  const deep = planPhraseWindow(input(8, { b: B({ points: points(200, 73, 180) }) }));
  assert.equal(deep.ok, false);
  assert.match((deep as { reason: string }).reason, /the entry at bar 65 is 129s into the incoming track \(over 56 bars\)/);
  // Sixteen bars before it is bar 57, 56 bars in: the 64-bar intro's own depth.
  assert.equal(ok(planPhraseWindow(input(16, { b: B({ points: points(200, 73, 180) }) }))).bEntryBar, 57);
  // A beatless lead-in before the grid's bar 1 counts from the trim: bar 57
  // of a grid starting 30 s in lies 142 s past a trim at 0, 113 s past one at 29.
  const late = (cueInSec: number) => planPhraseWindow(input(8, { b: B({ runs: [[30_000, 2_000_000, 200]], cueInSec }) }));
  assert.equal(late(0).ok, false);
  assert.equal(late(29).ok, true);
});

test('an entry a phrase or more into a run of full bars is refused: it would skip a main section', () => {
  // Full bars from bar 20 (a 14-bar groove the 16-bar rule does not count),
  // the first hard kick on 65: entering on bar 57 would skip the groove.
  const v = planPhraseWindow(input(8, { b: B({ points: points(200, 65, 180, 65, 20) }) }));
  assert.equal(v.ok, false);
  assert.match((v as { reason: string }).reason, /the entry at bar 57 would skip the incoming track's full bars from bar 20/);
  // A whole phrase of it skipped is refused; an entry up to 7 bars into it only
  // shortens it.
  assert.equal(planPhraseWindow(input(8, { b: B({ points: points(200, 65, 180, 65, 49) }) })).ok, false);
  assert.equal(ok(planPhraseWindow(input(8, { b: B({ points: points(200, 65, 180, 65, 50) }) }))).bEntryBar, 57);
});

// A real extended mix (122 BPM, 196 bars, 6:27) whose main sections carry
// two-bar drum fills (the kick 7-11 dB down on bars 47-48 and 88-89). Under a
// one-bar fill rule its runs broke into 14, 7, 14 and 15 bars, the first hard
// kick landed on bar 142 after the third breakdown, and a 16-bar window
// entered on bar 126, 4 min in: it aired for 2:20.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TWO_BAR_FILLS = JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'structure-two-bar-fills.json'), 'utf8'));

test('an extended mix with two-bar fills enters on bar 17, before its first main section', () => {
  const p = structurePoints(TWO_BAR_FILLS);
  assert.equal(p.bars, 196);
  assert.equal(p.firstHardKick, 33);
  assert.equal(p.fullSectionStart, 33);
  assert.equal(p.firstFullPhrase, 33);
  assert.equal(p.lastHardKick, 187);
  const w = ok(planPhraseWindow(input(16, { b: { points: p, runs: TWO_BAR_FILLS.runs, cueInSec: 0 } })));
  assert.equal(w.bars, 16);
  assert.equal(w.bEntryBar, 17);
  assert.equal(w.bEntrySec, r4((20 + 16 * 1967.248) / 1000)); // 31.5 s
  assert.equal(w.bPunchBar, 33);
});

test('the entry guard alone refuses the 4-minute entry those fills once produced', () => {
  // The points the one-bar fill rule read: first hard kick 142, and a
  // 14-bar groove from bar 33.
  const v = planPhraseWindow(input(16, { b: { points: points(196, 142, 187, 142, 33), runs: TWO_BAR_FILLS.runs, cueInSec: 0 } }));
  assert.equal(v.ok, false);
  assert.match((v as { reason: string }).reason, /the entry at bar 126 would skip the incoming track's full bars from bar 33/);
});

// ── The exit's guards ───────────────────────────────────────────────────────

test('an exit leaving more than 56 bars before the end is refused, a 64-bar outro\'s 56 is not', () => {
  assert.equal(EXIT_MAX_BARS, 56);
  // A 64-bar outro after the last hard kick (bar 136 of 200): an 8-bar
  // transition cuts on bar 145 and leaves 56 bars, plus a bar of slack.
  const outro = (endSec: number) => planPhraseWindow(input(8, { a: A({ points: points(200, 20, 136), runs: RUNS(200), endSec }) }));
  assert.equal(ok(outro(at(201))).aCutSec, at(145));
  assert.equal(outro(at(202)).ok, true);
  const over = outro(at(202) + 0.1);
  assert.equal(over.ok, false);
  assert.match((over as { reason: string }).reason, /the exit cut at bar 145 leaves 114s of the outgoing track unplayed \(over 56 bars\)/);
  // Music past the stored bars counts: the end, not the last bar line, is the measure.
  assert.equal(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 136), runs: RUNS(150), endSec: at(202) + 0.1 }) })).ok, false);
});

test('full bars after the last 16-bar run are played: the exit counts from the last full phrase', () => {
  // The last 16-bar run ends on bar 100, but full bars run on to bar 124 in
  // shorter runs: the kick's exit (cut on bar 109) would skip 16 of them, so
  // the walk starts after bar 124 instead.
  const v = planPhraseWindow(input(8, { a: A({ points: points(150, 20, 100, 20, 20, 124) }) }));
  assert.ok(v.ok, JSON.stringify(v));
  assert.equal(v.window.aStartBar, 125);
  assert.equal(v.window.aCutSec, at(133));
  assert.deepEqual(v.exitAnchor, { kind: 'last-full-phrase', bar: 124 });
  // A short end moves it back a phrase at a time on that anchor's own grid.
  assert.equal(ok(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 100, 20, 20, 140), endSec: at(147) }) }))).aCutSec, at(141));
  assert.equal(ok(planPhraseWindow(input(8, { a: A({ points: points(150, 20, 100, 20, 20, 140), endSec: at(117) }) }))).aCutSec, at(117));
  // With no full phrase after the last hard kick, the kick is the anchor.
  assert.deepEqual((planPhraseWindow(input(8)) as { exitAnchor: unknown }).exitAnchor, { kind: 'last-hard-kick', bar: 100 });
});

test('a short outro moved back for its end is never refused as a skip', () => {
  // The last run of full bars ends on bar 147, the track three bars later: the
  // window moves back a phrase and cuts inside the run's last phrase.
  const w = ok(planPhraseWindow(input(16, { a: A({ points: points(150, 20, 147) }) })));
  assert.equal(w.aStartBar, 132);
  assert.equal(w.aCutSec, at(148));
});

// Two aired records whose last 16-bar run closed minutes before
// their end. One is built of 12-bar runs split by 4-bar breaks after its first
// main section (6:07, 171 bars at 122 BPM): its last hard kick read bar 78 and
// a 16-bar exit cut it at 3:05. The other plays its middle section on a kick
// 8.5 dB down and ends on a 13-bar run (3:17, 101 bars at 125 BPM): bar 49,
// cut at 2:05. The guards then refused both, and the searched seam ran.
const TWELVE_BAR_RUNS = JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'structure-exit-twelve-bar-runs.json'), 'utf8'));
const SOFT_KICK = JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'structure-exit-soft-kick.json'), 'utf8'));
const real = (bars: typeof TWELVE_BAR_RUNS, endSec: number) =>
  ({ points: structurePoints(bars), runs: bars.runs, rawFull: rawFullBars(bars), cueInSec: 0, endSec });

test('a record of 12-bar runs leaves in its kick outro, after its last 12-bar run', () => {
  const a = real(TWELVE_BAR_RUNS, 365);
  assert.equal(a.points.bars, 171);
  assert.equal(a.points.lastHardKick, 78);
  assert.equal(a.points.lastFullPhrase, 140);
  const v = planPhraseWindow(input(16, { a }));
  assert.ok(v.ok, JSON.stringify(v));
  assert.deepEqual(v.exitAnchor, { kind: 'last-full-phrase', bar: 140 });
  assert.equal(v.window.aStartBar, 141);
  // Cut on bar 157 at 5:07, 58 s before the end, 7 of the 8 bars before it
  // kick-only: the outro.
  assert.equal(Math.round(v.window.aCutSec), 307);
  assert.equal(Math.round(365 - v.window.aCutSec), 58);
  assert.equal(a.rawFull.slice(148, 156).filter((f: boolean) => !f).length, 7);
});

test('a record whose closing run is short leaves on that run\'s last bar', () => {
  const a = real(SOFT_KICK, 196);
  assert.equal(a.points.bars, 101);
  assert.equal(a.points.lastHardKick, 49);
  assert.equal(a.points.lastFullPhrase, 95);
  // No outro to leave over: the 16-bar walk from bar 96 fits on bar 80, the
  // cut on bar 96, 13 s before the end, the only phrase exit it offers.
  const v = planPhraseWindow(input(16, { a }));
  assert.ok(v.ok, JSON.stringify(v));
  assert.deepEqual(v.exitAnchor, { kind: 'last-full-phrase', bar: 95 });
  assert.equal(v.window.aStartBar, 80);
  assert.equal(Math.round(v.window.aCutSec), 182);
  assert.equal(Math.floor(196 - v.window.aCutSec), 13);
});

test('a normal outro still leaves on its phrase: the two-bar-fill extended mix', () => {
  // Its last 16-bar run ends on bar 187 of 196 (6:27): out on bar 188, cut on
  // the track's last bar line.
  const p = structurePoints(TWO_BAR_FILLS);
  assert.equal(p.lastFullPhrase, 187);
  const v = planPhraseWindow(input(8, { a: real(TWO_BAR_FILLS, 386) }));
  assert.ok(v.ok, JSON.stringify(v));
  assert.equal(v.window.aStartBar, 188);
  assert.equal(v.window.aCutSec, r4((20 + 195 * 1967.248) / 1000));
  assert.deepEqual(v.exitAnchor, { kind: 'last-hard-kick', bar: 187 });
});

// Per-bar levels from a map, one character a bar: '#' full, 'k' the kick and
// bass on with the mids down (a kick-only outro), '.' a breakdown.
function levels(map: string) {
  const bar = (c: string) => (c === '#' ? [0, 4, 0, 0] : c === 'k' ? [0, 4, 0, -10] : [-20, 0, -20, -20]);
  const b = [...map].map(bar);
  return {
    runs: RUNS(map.length),
    kick: b.map((x) => x[0]), kicks: b.map((x) => x[1]), bass: b.map((x) => x[2]), mid: b.map((x) => x[3]),
  };
}
const side = (map: string, endSec = at(map.length + 1)) => real(levels(map) as typeof TWELVE_BAR_RUNS, endSec);

test('a kick-only outro after the last 16-bar run leaves where it always did', () => {
  const a = side('#'.repeat(64) + 'k'.repeat(32));
  assert.equal(a.points.lastHardKick, 64);
  assert.equal(a.points.lastFullPhrase, 64);
  const v = planPhraseWindow(input(8, { a }));
  assert.ok(v.ok, JSON.stringify(v));
  assert.deepEqual(v.exitAnchor, { kind: 'last-hard-kick', bar: 64 });
  assert.equal(v.window.aStartBar, 65);
  assert.equal(v.window.aCutSec, at(73));
});

test('the bound: an exit from the last hard kick that lands in an outro keeps its anchor', () => {
  // 7 kick-only bars after the last 16-bar run, then an 8-bar groove and a
  // kick-only outro. The kick's 8-bar exit cuts on bar 73 with 7 of the 8
  // bars before it under the full levels: in the outro, and it stays, though
  // the last full phrase (bar 79) would cut on bar 88.
  const a = side('#'.repeat(64) + 'k'.repeat(7) + '#'.repeat(8) + 'k'.repeat(32));
  assert.equal(a.points.lastHardKick, 64);
  assert.equal(a.points.lastFullPhrase, 79);
  const v = planPhraseWindow(input(8, { a }));
  assert.ok(v.ok, JSON.stringify(v));
  assert.deepEqual(v.exitAnchor, { kind: 'last-hard-kick', bar: 64 });
  assert.equal(v.window.aStartBar, 65);
  assert.equal(v.window.aCutSec, at(73));
  // With only 3 such bars the kick's exit cuts inside the groove: the walk
  // starts after the groove instead.
  const g = side('#'.repeat(64) + 'k'.repeat(3) + '#'.repeat(10) + 'k'.repeat(32));
  assert.equal(g.points.lastFullPhrase, 77);
  const w = planPhraseWindow(input(8, { a: g }));
  assert.ok(w.ok, JSON.stringify(w));
  assert.deepEqual(w.exitAnchor, { kind: 'last-full-phrase', bar: 77 });
  assert.equal(w.window.aCutSec, at(86));
});

test('the guards hold on the chosen exit: a long breakdown and a long kick outro after the main section', () => {
  // Like an aired record: 128 bars of main section, a 48-bar breakdown, six
  // full bars (no phrase of them) and a 58-bar kick outro. Either anchor
  // leaves 96 bars unplayed: refused, the searched seam plays.
  const a = side('#'.repeat(128) + '.'.repeat(48) + '#'.repeat(6) + 'k'.repeat(58));
  assert.equal(a.points.lastHardKick, 128);
  assert.equal(a.points.lastFullPhrase, 128);
  const v = planPhraseWindow(input(16, { a }));
  assert.equal(v.ok, false);
  assert.match((v as { reason: string }).reason, /the exit cut at bar 145 leaves 192s of the outgoing track unplayed \(over 56 bars\)/);
  // The same on the later anchor: a 12-bar groove after the breakdown, then
  // 72 bars of kick outro.
  const b = side('#'.repeat(128) + '.'.repeat(32) + '#'.repeat(12) + 'k'.repeat(72));
  assert.equal(b.points.lastFullPhrase, 172);
  const w = planPhraseWindow(input(8, { a: b }));
  assert.equal(w.ok, false);
  assert.match((w as { reason: string }).reason, /the exit cut at bar 181 leaves \d+s of the outgoing track unplayed \(over 56 bars\)/);
});
