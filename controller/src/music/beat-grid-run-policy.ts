// Whether a normal library run (Start tagging, Analyze audio, the scheduled
// run, `npm run tag` / `analyze`) ends by measuring what DJ Hot Mix mixes on:
// the whole-track grid with its drop and kicks, the bar structure and the
// percussion phase. Pure; beat-grid-run.ts does the measuring. Pinned by
// scripts/beat-grid-run-policy.test.ts and, end to end, beat-grid-run.test.ts.
//
// Only Hot Mix needs every track measured ahead of its pick (an unmeasured
// track is out of its tempo window), so this rides a run only while a saved
// show has Hot Mix on (hot-mix-policy.ts hotMixStretchWanted, the one copy of
// that rule). Without one nothing is measured and nothing is said.
//
// The switch for whole-track grids stays the operator's: off, the run says so
// and measures nothing, and never turns it on. The Beat grids panel's Pause
// stops automatic preparation, and this is that.
//
// It takes only new tracks: those added while a saved show had Hot Mix on, each
// until it is measured, so one that a stopped, limited or paused run did not
// reach is taken by a later one (library-db/new-tracks.ts). The rest of the
// library is the operator's to start, with the Beat grids jobs: the run counts
// what is missing there, names the button and leaves it (olderLine).

import { hotMixStretchWanted } from './hot-mix-policy.js';
import { analysisRetryAllowed } from './analyze-capability.js';

type SavedSettings = {
  shows?: unknown;
  audio?: { wholeTrackBeatGrids?: unknown; beatGridBackgroundPaused?: unknown } | null;
  transitions?: { stemsEnabled?: unknown; stemsStyle?: unknown; newStyleStemBeats?: unknown; newStyleStemBlends?: unknown } | null;
} | null | undefined;

// `why` is absent when there is nothing to say: no show uses Hot Mix.
export function gridRunDecision(s: SavedSettings): { run: true } | { run: false; why?: string } {
  if (!hotMixStretchWanted(s)) return { run: false };
  if (s?.audio?.wholeTrackBeatGrids !== true) {
    return { run: false, why: 'a show has Hot Mix on, but whole-track beat grids are off (Settings → Library → Beat grids)' };
  }
  if (s.audio.beatGridBackgroundPaused === true) return { run: false, why: 'automatic beat-grid preparation is paused (Library page)' };
  return { run: true };
}

// One library track with something left to measure: the grid itself, or what a
// stored grid still wants. `subject`: library-db/grid-attempts.ts.
export interface GridRunItem { id: string; kind: 'grid' | 'evidence'; subject: string }

export interface GridRunPlan { items: GridRunItem[]; later: number; givenUp: number }

// What the run takes: the new tracks in the order they were added, without
// those that failed as often as any analysis may, up to the run's own limit.
export function planGridRun(
  due: readonly GridRunItem[],
  failures: ReadonlyMap<string, { subject: string; attempts: number }>,
  limit?: number,
): GridRunPlan {
  const open = due.filter((d) => {
    const f = failures.get(d.id);
    return !f || f.subject !== d.subject || analysisRetryAllowed(f.attempts);
  });
  const items = limit && limit > 0 ? open.slice(0, limit) : open;
  return { items, later: open.length - items.length, givenUp: due.length - open.length };
}

const n = (v: number) => v.toLocaleString('en-GB');

// Said before the first track, since an import into an empty library makes
// every track new.
export function runScopeLine(p: GridRunPlan): string {
  return `Measuring for Hot Mix (beat grid, bar lines, bar structure): ${n(p.items.length)} new track${p.items.length === 1 ? '' : 's'}` +
    (p.later ? `, ${n(p.later)} more on later runs` : '') +
    '. One track at a time; Stop keeps what is done, and the next run goes on from there';
}

// Nothing measured, and why. The new tracks keep their marks.
export function waitingLine(why: string, waiting: number): string {
  return `Nothing measured for Hot Mix: ${why}` +
    (waiting ? `. ${n(waiting)} new track${waiting === 1 ? ' waits' : 's wait'} for a later run` : '');
}

// The button that fills missing grids: with New Style Stem Beats or Blends on,
// the job is the Stems page's (BeatGridControls.tsx).
export function gridJobButton(s: SavedSettings): string {
  const t = s?.transitions;
  const stems = t?.stemsEnabled !== false && t?.stemsStyle === 'new-style' && (t.newStyleStemBeats === true || t.newStyleStemBlends === true);
  return stems ? '“Prepare transition data” on the Stems page' : '“Prepare beat grids” on the Library page';
}

export function olderLine(older: number, button: string): string {
  const one = older === 1;
  return `${n(older)} older track${one ? ' has' : 's have'} no beat grid, so Hot Mix cannot pick ${one ? 'it' : 'them'}. ` +
    `Library runs measure only new tracks: use ${button} to measure ${one ? 'it' : 'them'}`;
}
