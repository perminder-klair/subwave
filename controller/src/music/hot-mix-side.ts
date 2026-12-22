// One side of a DJ Hot Mix seam from its fitted grid, pure: the rule in
// hot-mix-grid.ts's header, in a module of its own so the bar structure
// (bar-structure.ts) is measured and read on the very line a seam plans on
// without importing the stored-grid readers.

import type { FittedGridResult } from './fitted-grid.js';
import { fittedGridDecision, kickShiftedSegments, type FittedGridPolicyOptions } from './fitted-grid-policy.js';
import type { SeamSegment, SeamSide } from './hot-mix-seam.js';

// The fewest beats a bar Hot Mix plans on (header: a two-beat bar is held).
export const MIN_BEATS_PER_BAR = 3;

// The policy options every Hot Mix decision passes (header).
export const HOT_MIX_GRID_OPTIONS: Readonly<Required<FittedGridPolicyOptions>> = Object.freeze({
  barsOnMainSegment: true,
  barsFromKicks: true,
});

// `side` is what a beat match may read: no downbeat while the bars are held.
// `line` is the fitted bar line, held or not, for the safe transition alone
// (hot-mix-grid.ts safeSideOf).
export type HotMixGridSide =
  | { ok: true; side: SeamSide; bars: boolean; held: string[]; line: SeamSegment[] }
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
    line: placed,
    side: {
      bpm: g.bpm,
      beatsPerBar: g.beatsPerBar,
      residualMs: g.residualMs,
      segments: placed.map((s) => (bars ? { ...s } : { ...s, downbeatMs: null })),
    },
  };
}
