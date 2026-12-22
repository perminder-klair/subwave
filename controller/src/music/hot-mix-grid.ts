// What a DJ Hot Mix seam reads of one track's beat grid: the stored
// whole-track grid (whole_track_beat_grids, music/whole-beat-grid.ts), fitted
// on read (music/fitted-grid.ts) and trusted only as far as
// music/fitted-grid-policy.ts allows. The planner (music/hot-mix-seam.ts) and
// the safe transition (music/safe-out-policy.ts) read nothing else.
//
// The rule, one side at a time:
//   - no stored grid, no fit, or a tempo the policy holds: the side has no
//     beat to match, and the seam takes the safe transition (`ok: false`);
//   - a trusted tempo with held bars: the segments come without their
//     downbeats, so no bar line is matched (hot-mix-seam.ts trustedSegments
//     needs one) and the safe transition times its bar from the fitted tempo;
//   - both trusted: the fitted segments, on a bar of three or four beats,
//     each bar line moved by the kicks' accepted shift when they placed it
//     (fitted-grid-policy.ts kickShiftedSegments). A fit that settles on
//     two-beat bars and was not folded to 4/4 (grid-fit.ts, THE TWO-BEAT
//     FOLD) would have half its bar lines mid-bar: its bars are held here.
// A held part is never guessed back: a wrong bar line is worse than none (a
// seam two beats off, where the safe transition was fine). A grid in the
// half-bar case has its bar line placed by its stored drop, or by its kicks;
// with neither its bars stay held and its seams take the safe transition
// until the drop-only Backfill run measures them.
//
// Hot Mix decides with every policy option on (HOT_MIX_GRID_OPTIONS): the
// bar line on the main segment and the bar line from the kicks. Those options
// exist for this reader (kickEvidenceDue already measures the kicks for a
// reader with both on), and a show that turns Hot Mix on gets the whole rule
// set, never a weaker subset behind further switches. Every other reader (the
// report, the grid-timed transitions) keeps the policy's defaults.
//
// The stored grid is read through the same gate as every other on-air use of
// it (whole-beat-grid.ts cachedWholeBeatGridEvidence: the operator's
// whole-track grid switch, a ready grid of this very recording), and fitted
// through fitted-grid.ts fittedGridForRow, whose memo checks the stored bytes:
// a drop or kicks written onto a row keep its revision and are read at once.

import { cachedWholeBeatGridEvidence, wholeBeatGridEnabled } from './whole-beat-grid.js';
import { fitStoredGrid, fittedGridForRow, type FittedGridResult } from './fitted-grid.js';
import { fittedGridDecision, kickShiftedSegments, type FittedGridPolicyOptions } from './fitted-grid-policy.js';
import type { SeamSide } from './hot-mix-seam.js';

// The fewest beats a bar Hot Mix plans on (header: a two-beat bar is held).
export const MIN_BEATS_PER_BAR = 3;

// The policy options every Hot Mix decision passes (header).
export const HOT_MIX_GRID_OPTIONS: Readonly<Required<FittedGridPolicyOptions>> = Object.freeze({
  barsOnMainSegment: true,
  barsFromKicks: true,
});

export type HotMixGridSide =
  | { ok: true; side: SeamSide; bars: boolean; held: string[] }
  | { ok: false; reason: string };

// One side from its fit (null: no stored grid) and its head tempo
// (tracks.bpm, the policy's optional reference). Pure.
export function hotMixSideOf(fit: FittedGridResult | null, headBpm?: number | null): HotMixGridSide {
  if (!fit) return { ok: false, reason: 'no beat grid measured' };
  if (!fit.ok) return { ok: false, reason: `no beat grid fitted (${fit.reason})` };
  const d = fittedGridDecision(fit.grid, headBpm, HOT_MIX_GRID_OPTIONS);
  if (!d.bpm) return { ok: false, reason: `beat grid tempo not trusted (${d.held.join('; ')})` };
  const g = fit.grid;
  const wholeBar = g.beatsPerBar != null && g.beatsPerBar >= MIN_BEATS_PER_BAR;
  const bars = d.bars && wholeBar;
  const held = d.bars && !wholeBar ? [...d.held, `bars: ${g.beatsPerBar} beats a bar, a half-bar reading`] : d.held;
  const placed = bars ? kickShiftedSegments(g.segments, d.kick?.shift ?? 0) : g.segments;
  return {
    ok: true,
    bars,
    held,
    side: {
      bpm: g.bpm,
      beatsPerBar: g.beatsPerBar,
      residualMs: g.residualMs,
      segments: placed.map((s) => (bars ? { ...s } : { ...s, downbeatMs: null })),
    },
  };
}

// The side for a library track, read now. Never throws.
export function hotMixGridFor(trackId: string, headBpm?: number | null): HotMixGridSide {
  if (!wholeBeatGridEnabled()) return { ok: false, reason: 'no beat grid measured (whole-track beat grids are off)' };
  let evidence: ReturnType<typeof cachedWholeBeatGridEvidence> = null;
  try {
    evidence = cachedWholeBeatGridEvidence(trackId);
  } catch {
    evidence = null;
  }
  if (!evidence) return hotMixSideOf(null, headBpm);
  const fit = evidence.stored ? fittedGridForRow(evidence.stored) : fitStoredGrid(evidence.grid);
  return hotMixSideOf(fit, headBpm);
}
