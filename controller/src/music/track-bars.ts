// The one read of a library track's bars for anything that plans a transition:
// the trusted bar line (grid-side.ts), the per-bar structure measured on it with
// its percussion phase (bar-structure.ts), and where its main part starts and
// ends (structure-policy.ts). All from one read of the grid row, so the bars are
// always counted from the side's own line. Stem mixes can read it as it is:
// nothing here needs a show, a setting of its own or a mixer capability.
//
// Every "no" carries its reason, and a caller keeps the transition it has
// today. Behind the same gate as every other on-air use of a stored grid
// (whole-beat-grid.ts gridEvidenceOf: the operator's whole-track grid switch, a
// ready grid of this very recording). Never throws.
//
// The fit goes through fitted-grid.ts fittedGridForRow, whose memo checks the
// stored bytes: a drop or kicks written onto a row are read at once.

import { gridEvidenceOf, gridEvidenceRowFor, headBpmOf, wholeBeatGridEnabled, type GridEvidence } from './whole-beat-grid.js';
import { fitStoredGrid, fittedGridForRow } from './fitted-grid.js';
import { gridSideOf, type GridSide } from './grid-side.js';
import { readBarStructure, type BarStructureRead } from './bar-structure.js';
import { structurePoints, type StructurePoints } from './structure-policy.js';

export interface TrackBars { side: GridSide; structure: BarStructureRead; points: StructurePoints | null }

const no = (reason: string) => ({ ok: false as const, reason });

/** The side of a track's grid evidence (null: no ready grid of this recording). */
export function sideOfEvidence(evidence: Pick<GridEvidence, 'grid' | 'stored'> | null, referenceBpm: number | null): GridSide {
  if (!evidence) return gridSideOf(null, referenceBpm);
  return gridSideOf(evidence.stored ? fittedGridForRow(evidence.stored) : fitStoredGrid(evidence.grid), referenceBpm);
}

/** The trusted side alone, for a reader that needs no bars. */
export function gridSideFor(trackId: string): GridSide {
  try {
    if (!wholeBeatGridEnabled()) return no('whole-track beat grids are off');
    return sideOfEvidence(gridEvidenceOf(trackId, gridEvidenceRowFor(trackId)), headBpmOf(trackId));
  } catch {
    return no('beat grid unreadable');
  }
}

export function trackBarsFor(trackId: string): TrackBars {
  const none = (reason: string): TrackBars => ({ side: no(reason), structure: no(reason), points: null });
  try {
    if (!wholeBeatGridEnabled()) return none('whole-track beat grids are off');
    const evidence = gridEvidenceOf(trackId, gridEvidenceRowFor(trackId));
    const side = sideOfEvidence(evidence, headBpmOf(trackId));
    const structure = readBarStructure(trackId, evidence?.revision ?? '', side);
    return { side, structure, points: structure.ok ? structurePoints(structure.bars) : null };
  } catch {
    return none('beat grid unreadable');
  }
}
