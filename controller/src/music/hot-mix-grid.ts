// What DJ Hot Mix alone reads of a track's beat grid. The trusted side, its
// bars and their one read are shared (grid-side.ts, track-bars.ts); this module
// holds the two readings that are Hot Mix's own:
//
//   - the safe transition's bar (safeSideOf). A seam that cannot be
//     beat-matched still cuts and enters on the fitted line, held or not: it
//     matches no bar against another, and a line that may be half a bar off is
//     on a beat, where a cut counted back from the track's end is on none.
//     Beat matches, picks and bar structures never read a held line;
//   - the picks' facts (hotMixPickFactsFor). A Hot Mix show's tempo window
//     judges each candidate on the tempo the seam planner trusts
//     (hot-mix-policy.ts mixTempoOf of the same side), never on the stored
//     head tempo, so a pick and the seam into it read one number.
//
// The picks read a few hundred candidates, so their answer is memoised on
// everything the side depends on: the row's revision, a digest of its stored
// bytes, the recording's sizes and the reference tempo
// (library-db/reference-tempo.ts). Once fitted, a candidate costs small row
// reads.

import { gridEvidenceOf, gridEvidenceRowFor, headBpmOf, type GridEvidenceRow } from './whole-beat-grid.js';
import { storedBytes } from './fitted-grid.js';
import { mixTempoOf } from './hot-mix-policy.js';
import { MIN_BEATS_PER_BAR, type GridSide, type GridTiming } from './grid-side.js';
import { trustedSegments } from './hot-mix-seam.js';
import { sideOfEvidence } from './track-bars.js';
import { barStructureRow } from './library-db/bar-structure.js';

// What the safe transition times a side's bar from (music/safe-out-policy.ts):
// the fitted bar line wherever the tempo is trusted, held bars included
// (header), a two-beat bar read as the half of a 4/4 one it is; else only the
// track's own stored tempo, which the safe transition folds into one bar and
// never matches against anything. A held tempo times nothing.
export function safeSideOf(g: GridSide, trackBpm: unknown): GridTiming | { bpm: number | null } {
  if (!g.ok) return { bpm: Number(trackBpm) || null };
  const { beatsPerBar } = g.side;
  return { ...g.side, segments: g.line, beatsPerBar: beatsPerBar != null && beatsPerBar < MIN_BEATS_PER_BAR ? 4 : beatsPerBar };
}

function factsKey(row: GridEvidenceRow, referenceBpm: number | null): string {
  return [row.revision ?? '', row.bytes ?? '', row.sourceBytes ?? '', referenceBpm ?? '', storedBytes(row)].join('\u0000');
}

// Everything the measured bars of a track depend on (track-bars.ts), from
// small row reads, or null while it has no grid or no measured bars at all:
// the key a reader of many tracks remembers its own answer on.
export function hotMixStructureKey(trackId: string): string | null {
  const row = gridEvidenceRowFor(trackId);
  const bars = row?.revision ? barStructureRow(trackId) : undefined;
  return row && bars ? `${factsKey(row, headBpmOf(trackId))}\u0000${bars.stamp}\u0000${bars.status}` : null;
}

// What a pick judges a track on: its tempo (null for unknown), and whether the
// seam planner can match its bars at all (hot-mix-seam.ts trustedSegments). A
// track with a tempo and no such bars airs a safe transition on both its sides.
export interface HotMixPickFacts { bpm: number | null; synced: boolean }
const UNKNOWN: HotMixPickFacts = Object.freeze({ bpm: null, synced: false });

// Track id -> the key it was decided on and its facts. Bounded, oldest first out.
export const FACTS_MEMO_MAX = 100_000;
const factsMemo = new Map<string, { key: string; facts: HotMixPickFacts }>();

// What a Hot Mix pick judges this library track on. Never throws.
export function hotMixPickFactsFor(trackId: string): HotMixPickFacts {
  try {
    const row = gridEvidenceRowFor(trackId);
    if (!row?.revision) return UNKNOWN;
    const referenceBpm = headBpmOf(trackId);
    const key = factsKey(row, referenceBpm);
    const hit = factsMemo.get(trackId);
    if (hit?.key === key) return hit.facts;
    let facts = UNKNOWN;
    try {
      const side = sideOfEvidence(gridEvidenceOf(trackId, row), referenceBpm);
      facts = { bpm: mixTempoOf(side), synced: side.ok && trustedSegments(side.side).length > 0 };
    } catch { /* an unreadable grid is unknown until its row changes */ }
    factsMemo.delete(trackId);
    factsMemo.set(trackId, { key, facts });
    if (factsMemo.size > FACTS_MEMO_MAX) factsMemo.delete(factsMemo.keys().next().value!);
    return facts;
  } catch {
    return UNKNOWN;
  }
}

// For tests.
export function clearHotMixFactsMemo(): void {
  factsMemo.clear();
}
