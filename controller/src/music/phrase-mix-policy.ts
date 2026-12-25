// Where a beat-mixed transition sits on the music (a Hot Mix show's
// `phraseMix`), read from both tracks' measured bars (bar-structure.ts through
// structure-policy.ts). Pure: `planPhraseWindow` turns bars into a window, and
// `planPhraseSeam` plans the seam on it (hot-mix-seam.ts). When either says no,
// broadcast/queue.ts searches for the seam instead.
//
// The recipe, chosen in three blind listening tests out of three. The
// transition starts where the outgoing track's outro starts, the bar after its
// LAST hard kick (after its last full phrase when that groove comes later, the
// exit anchor below), and lasts L bars. The incoming track enters L bars before
// its FIRST hard kick, so that kick lands exactly where the transition ends and
// the outgoing track is cut: the new record's full section takes over on its
// own downbeat, the old one leaves with its energy already gone. L is the
// show's `phraseBars`, shortened a phrase at a time to what the incoming intro
// holds.
//
// Phrases count from the kicks, never from the grid's bar 1: a producer's
// phrases run from where the arrangement turns, and the grid's first bar line
// is only where its beat tracker locked on. Across one electronic library the
// first hard kick sits on a grid 8-bar line in only 42 % of tracks.
//
// The entry (incomingEntry) never skips a main section, nor more than a DJ
// intro. It is refused when it lies a phrase or more past the start of the
// first run of at least a phrase of full bars (`firstFullPhrase`): the listener
// would never hear them. And it is refused when it lies more than
// ENTRY_MAX_BARS of the track's own bars past its silence trim, timed from the
// trim so a beatless lead-in before bar 1 counts too. 56 is the deepest entry a
// 64-bar DJ intro asks for, 8 bars before its kick; past it the entry skips
// music the measure missed (an extended mix whose two-bar fills hid its main
// sections once entered 4 min in). In bars, not seconds, because skips cluster
// on phrase lines and a cap in seconds would cut through a cluster.
//
// The exit anchor (outgoingExit). The walk starts after the last run of at
// least a phrase of full bars (`lastFullPhrase`), not after the last 16-bar run
// (`lastHardKick`), unless the walk from the last hard kick already lands in an
// outro: at least OUTRO_NOT_FULL_BARS of the 8 bars before its cut under the
// full levels, bar by bar, no fill tolerance. A DJ mixes out after a record's
// last real groove, not its last long one: on a record of 12-bar runs, or one
// whose closing section sits a few dB under the main one, counting from the
// kick cut that groove off (a 6:07 record left at 3:05). Replayed on 226 aired
// phrase seams: 214 -> 225 phrase exits, 59 % -> 68 % landing in an outro.
//
// The walk goes back whole phrases when the track's effective end (trim, cap)
// comes first, never into the bars where its full section starts, nor before
// its own cue-in. Its guards mirror the entry's: a cut that leaves a phrase or
// more of the last full run unplayed is refused, and so is one that leaves more
// than EXIT_MAX_BARS before the effective end.
//
// The bass is the mixer's work (bass-pot-policy.ts): the incoming bass waits at
// its pot's minimum and swaps in on the first hard kick, where the outgoing
// track is cut.
import type { BarStructure } from '../schemas/beat-grid.js';
import type { BarStructureRead } from './bar-structure.js';
import { planHotMixSeam, type SeamInput, type SeamPlan } from './hot-mix-seam.js';
import { barStartMs, PHRASE_BARS, rawFullBars, structurePoints, type StructurePoints } from './structure-policy.js';

type Runs = ReadonlyArray<readonly [number, number, number]>;

// The deepest an entry may lie past the incoming track's silence trim, in its
// own bars: a 64-bar intro entered 8 bars before its first hard kick.
export const ENTRY_MAX_BARS = 56;

// The most an exit may leave unplayed after its cut, to the outgoing track's
// effective end, in its own bars: a 64-bar outro left 8 bars after its kick.
export const EXIT_MAX_BARS = 56;

// An exit counted from the last hard kick lands in an outro, and keeps its
// anchor, when at least this many of the 8 bars before its cut are under the
// full levels.
export const OUTRO_NOT_FULL_BARS = 6;

// The analyzer measures bars of four beats only (bar-structure.ts).
const BEATS_PER_BAR = 4;

export interface PhraseSide {
  points: StructurePoints;
  runs: Runs;          // the stored bars' [startMs, barUs, count] runs
  cueInSec: number;    // where the track starts (its trim)
}

export interface PhraseInput {
  bars: number;                              // the show's phraseBars
  // The outgoing track, its effective end, and which of its bars meet the
  // full levels on their own (structure-policy rawFullBars, bar k at k - 1).
  a: PhraseSide & { endSec: number; rawFull: readonly boolean[] };
  b: PhraseSide;                             // the incoming track
}

// Bars are 1-based, as structure-policy numbers them; seconds are FILE seconds.
export interface PhraseWindow {
  bars: number;          // L, the transition's length
  aStartBar: number;     // the outgoing bar the transition starts on
  aStartSec: number;
  aCutSec: number;       // the start of bar aStartBar + L: where A is cut
  bEntryBar: number;     // the incoming bar it enters on
  bEntrySec: number;
  bPunchBar: number;     // its first hard kick, where the transition ends
  bPunchSec: number;
}

// Which bar the outgoing walk started after: the last hard kick (kept, its
// exit in an outro) or the last full phrase.
export type ExitAnchor = { kind: 'last-hard-kick' | 'last-full-phrase'; bar: number };

export type PhraseVerdict = { ok: true; window: PhraseWindow; exitAnchor: ExitAnchor } | { ok: false; reason: string };

const EPS_SEC = 1e-6;
const sec = (ms: number) => Math.round(ms * 10) / 10_000;

// Where bar `bar` starts, ms; the bar line just after the last stored bar is
// that bar's end (a cut on the track's last bar line).
function barLineMs(runs: Runs, bar: number): number | null {
  const start = barStartMs(runs, bar);
  if (start != null) return start;
  const total = runs.reduce((n, r) => n + r[2], 0);
  if (bar !== total + 1 || !runs.length) return null;
  const [s, barUs, count] = runs[runs.length - 1];
  return s + (count * barUs) / 1000;
}

// How long the grid's first `bars` bars last, ms; past the stored bars at the
// last run's bar length.
function barsSpanMs(runs: Runs, bars: number): number {
  let left = bars;
  let ms = 0;
  for (const [, barUs, count] of runs) {
    const n = Math.min(left, count);
    ms += (n * barUs) / 1000;
    left -= n;
    if (!left) return ms;
  }
  return runs.length ? ms + (left * runs[runs.length - 1][1]) / 1000 : 0;
}

export type Entry = { ok: true; L: number; punch: number; punchMs: number; entryMs: number } | { ok: false; reason: string };

// The incoming side: L, the largest whole phrase up to `bars` the intro holds
// after the silence trim, and the entry L bars before the first hard kick,
// unless it skips a long stretch of the record (the header's guards).
// Exported for the pick ranking (phrase-ready-policy.ts), so a pick ranked as
// fitting is one the planner will enter on a phrase.
export function incomingEntry(p: StructurePoints, runs: Runs, bars: number, cueInSec: number): Entry {
  if (p.firstHardKick == null) return { ok: false, reason: 'no full section on the incoming track' };
  const punch = p.firstHardKick;
  const punchMs = barStartMs(runs, punch);
  if (punchMs == null) return { ok: false, reason: 'the incoming track\'s first hard kick is outside its bars' };

  const most = Math.floor(Math.min(bars, punch - 1) / PHRASE_BARS) * PHRASE_BARS;
  if (most < PHRASE_BARS) {
    return { ok: false, reason: `the incoming track has fewer than ${PHRASE_BARS} bars before its first hard kick` };
  }
  let L = 0;
  let entryMs = 0;
  for (let l = most; l >= PHRASE_BARS; l -= PHRASE_BARS) {
    const ms = barStartMs(runs, punch - l);
    if (ms != null && ms / 1000 >= cueInSec - EPS_SEC) {
      L = l;
      entryMs = ms;
      break;
    }
  }
  if (!L) {
    return { ok: false, reason: `the incoming track's silence trim leaves fewer than ${PHRASE_BARS} bars before its first hard kick` };
  }
  const entryBar = punch - L;
  if (p.firstFullPhrase != null && entryBar - p.firstFullPhrase >= PHRASE_BARS) {
    return { ok: false, reason: `the entry at bar ${entryBar} would skip the incoming track's full bars from bar ${p.firstFullPhrase}` };
  }
  // One bar of slack: the grid's bar 1 may sit up to a bar past the trim (a
  // pickup), and the intro still counts from there.
  const depthSec = entryMs / 1000 - Math.max(0, cueInSec);
  if (depthSec > barsSpanMs(runs, ENTRY_MAX_BARS + 1) / 1000 + EPS_SEC) {
    return { ok: false, reason: `the entry at bar ${entryBar} is ${Math.round(depthSec)}s into the incoming track (over ${ENTRY_MAX_BARS} bars)` };
  }
  return { ok: true, L, punch, punchMs, entryMs };
}

// How long `bars` bars from bar `from` last, ms; past the stored bars at the
// last run's bar length.
function barsSpanFromMs(runs: Runs, from: number, bars: number): number {
  return barsSpanMs(runs, from - 1 + bars) - barsSpanMs(runs, from - 1);
}

// The outgoing side needs a full section to leave after.
function hasFullSection(p: StructurePoints): p is StructurePoints & { lastHardKick: number; fullSectionStart: number } {
  return p.lastHardKick != null && p.fullSectionStart != null;
}
const NO_FULL_SECTION_OUT = { ok: false as const, reason: 'no full section on the outgoing track' };

type Exit = { ok: true; startBar: number; startMs: number; cutMs: number; anchor: ExitAnchor } | { ok: false; reason: string };

// Whether a cut on bar `cutBar` lands in an outro: at least
// OUTRO_NOT_FULL_BARS of the phrase before it under the full levels, bar by
// bar (only the stored bars count).
function landsInOutro(rawFull: readonly boolean[], cutBar: number): boolean {
  let notFull = 0;
  for (let bar = cutBar - PHRASE_BARS; bar < cutBar; bar++) {
    if (bar >= 1 && bar <= rawFull.length && !rawFull[bar - 1]) notFull++;
  }
  return notFull >= OUTRO_NOT_FULL_BARS;
}

// The outgoing side (the header's exit anchor): the walk from the last hard
// kick when its exit lands in an outro, else the walk from the last full
// phrase, each under the same guards.
function outgoingExit(p: StructurePoints, runs: Runs, rawFull: readonly boolean[], L: number, cueInSec: number, endSec: number): Exit {
  if (!hasFullSection(p)) return NO_FULL_SECTION_OUT;
  const kick = exitFrom(p, runs, { kind: 'last-hard-kick', bar: p.lastHardKick }, L, cueInSec, endSec);
  if (kick.ok && landsInOutro(rawFull, kick.startBar + L)) return kick;
  const phrase = p.lastFullPhrase ?? p.lastHardKick;
  if (phrase === p.lastHardKick) return kick;
  return exitFrom(p, runs, { kind: 'last-full-phrase', bar: phrase }, L, cueInSec, endSec);
}

// From the bar after `anchor`, a phrase back at a time until the cut fits
// before the end, unless the cut skips a long stretch of the record (the
// header's guards, the entry's mirror).
function exitFrom(
  p: StructurePoints & { fullSectionStart: number },
  runs: Runs, anchor: ExitAnchor, L: number, cueInSec: number, endSec: number,
): Exit {
  for (let sA = anchor.bar + 1; sA > p.fullSectionStart; sA -= PHRASE_BARS) {
    const startMs = barStartMs(runs, sA);
    if (startMs == null || startMs / 1000 < cueInSec - EPS_SEC) break;
    const cutBar = sA + L;
    const cutMs = barLineMs(runs, cutBar);
    if (cutMs == null || cutMs / 1000 > endSec + EPS_SEC) continue;
    // The full bars of the last phrase-long run the cut leaves unplayed, up to
    // the last bar that ends by the effective end (a capped track's own end
    // skips the rest either way).
    let lastBar = p.bars;
    while (lastBar >= cutBar && (barLineMs(runs, lastBar + 1) ?? Infinity) / 1000 > endSec + EPS_SEC) lastBar--;
    const lastFull = Math.min(p.lastFullPhrase ?? 0, lastBar);
    if (lastFull - cutBar + 1 >= PHRASE_BARS) {
      return { ok: false, reason: `the exit cut at bar ${cutBar} would skip the outgoing track's full bars to bar ${lastFull}` };
    }
    // One bar of slack, as on the entry: the effective end may sit up to a bar
    // past the last bar line (a tail, a ringing last hit).
    const leftSec = endSec - cutMs / 1000;
    if (leftSec > barsSpanFromMs(runs, cutBar, EXIT_MAX_BARS + 1) / 1000 + EPS_SEC) {
      return { ok: false, reason: `the exit cut at bar ${cutBar} leaves ${Math.round(leftSec)}s of the outgoing track unplayed (over ${EXIT_MAX_BARS} bars)` };
    }
    return { ok: true, startBar: sA, startMs, cutMs, anchor };
  }
  return { ok: false, reason: `the outgoing track ends before an ${L}-bar transition fits` };
}

export function planPhraseWindow(input: PhraseInput): PhraseVerdict {
  const { a, b } = input;
  if (!hasFullSection(a.points)) return NO_FULL_SECTION_OUT;
  const entry = incomingEntry(b.points, b.runs, input.bars, b.cueInSec);
  if (!entry.ok) return entry;
  const { L, punch, punchMs, entryMs } = entry;
  const exit = outgoingExit(a.points, a.runs, a.rawFull, L, a.cueInSec, a.endSec);
  if (!exit.ok) return exit;
  return {
    ok: true,
    exitAnchor: exit.anchor,
    window: {
      bars: L,
      aStartBar: exit.startBar, aStartSec: sec(exit.startMs), aCutSec: sec(exit.cutMs),
      bEntryBar: punch - L, bEntrySec: sec(entryMs),
      bPunchBar: punch, bPunchSec: sec(punchMs),
    },
  };
}

// What a window reads of one track's bars.
function sideOf(bars: BarStructure): { points: StructurePoints; runs: Runs; rawFull: boolean[] } {
  return { points: structurePoints(bars), runs: bars.runs, rawFull: rawFullBars(bars) };
}

export type PhraseSeam =
  | { ok: true; plan: SeamPlan; window: PhraseWindow; exitAnchor: ExitAnchor; lastHardKick: number }
  | { ok: false; reason: string };

// The seam placed on both tracks' phrases, or why it cannot be. `seam` is the
// searched seam's own input; the structures are the ones read with its two
// sides (hot-mix-grid.ts hotMixStructureFor), so their bars are the sides' own.
export function planPhraseSeam(seam: SeamInput, bars: number, out: BarStructureRead, inc: BarStructureRead): PhraseSeam {
  if (!out.ok) return { ok: false, reason: `outgoing track: ${out.reason}` };
  if (!inc.ok) return { ok: false, reason: `incoming track: ${inc.reason}` };
  const a = sideOf(out.bars);
  const placed = planPhraseWindow({
    bars,
    a: { ...a, cueInSec: seam.a.cueInSec, endSec: seam.a.endSec },
    b: { ...sideOf(inc.bars), cueInSec: seam.b.cueInSec },
  });
  if (!placed.ok) return placed;
  const { window, exitAnchor } = placed;
  // The window's own length, not the show's: the intro may hold fewer bars, and
  // its kick lands on the cut only over exactly the bars counted back.
  const v = planHotMixSeam({
    ...seam,
    overlapBeats: window.bars * BEATS_PER_BAR,
    window: { aStartSec: window.aStartSec, bEntrySec: window.bEntrySec },
  });
  return v.ok ? { ok: true, plan: v.plan, window, exitAnchor, lastHardKick: a.points.lastHardKick! } : v;
}
