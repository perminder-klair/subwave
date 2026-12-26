// The one read of a library track's bars for anything that plans a transition:
// the trusted bar line (grid-side.ts), the per-bar structure measured on it with
// its percussion phase (bar-structure.ts), and where its main part starts and
// ends (structure-policy.ts). All from one read of the grid row, so the bars are
// always counted from the side's own line. Stem mixes can read it as it is:
// nothing here needs a show, a setting of its own or a mixer capability.
//
// Every "no" carries its reason, and a caller keeps the transition it has
// today. Behind the same gate as every other on-air use of a stored grid
// (whole-beat-grid.ts cachedWholeBeatGridEvidence: the operator's whole-track
// grid switch, a ready grid of this very recording). Never throws.

import { cachedWholeBeatGridEvidence, headBpmOf, wholeBeatGridEnabled } from './whole-beat-grid.js';
import { fitStoredGrid } from './fitted-grid.js';
import { gridSideOf, type GridSide } from './grid-side.js';
import { readBarStructure, type BarStructureRead } from './bar-structure.js';
import { structurePoints, type StructurePoints } from './structure-policy.js';

export interface TrackBars { side: GridSide; structure: BarStructureRead; points: StructurePoints | null }

export function trackBarsFor(trackId: string): TrackBars {
  const none = (reason: string): TrackBars => ({ side: { ok: false, reason }, structure: { ok: false, reason }, points: null });
  try {
    if (!wholeBeatGridEnabled()) return none('whole-track beat grids are off');
    const evidence = cachedWholeBeatGridEvidence(trackId);
    const side = gridSideOf(evidence && fitStoredGrid(evidence.grid), headBpmOf(trackId));
    const structure = readBarStructure(trackId, evidence?.revision ?? '', side);
    return { side, structure, points: structure.ok ? structurePoints(structure.bars) : null };
  } catch {
    return none('beat grid unreadable');
  }
}
