// The tempo a fitted whole-track grid is judged against (fitted-grid-policy.ts,
// its optional reference), from what the library row stores. The one rule for
// every reader: the bar-line measurements, the picks, the seams and the coast.
//
// The reference vouches for a grid that covers too little of its track, so it
// must never come from a grid. `tracks.bpm` normally does not: it is a Librosa
// reading or the operator's own figure. Two things write a grid's tempo there:
//
//   - a saved Hybrid tempo (hybrid-upgrade.ts), stamped
//     `track_bpm_estimate = 'hybrid'` whoever saved it, a scan, a pick or the
//     operator;
//   - an accepted BPM review (bpm-review.ts), which stamps something else or
//     nothing: a suggestion that was itself read off a grid (origin `grid`,
//     which no scan makes any more), and one built on a saved Hybrid tempo
//     (`fallback.source` `hybrid`), whose half or double is that tempo scaled.
//     A figure typed over such a suggestion counts as grid-derived too: no
//     reference is the safe side of not knowing.
//
// Read as they are, the grid would agree with itself and every refusal for low
// coverage would pass. For those rows the reference is the stored Librosa
// opening tempo (`head_bpm`), which no grid writes, or none. One path puts the
// replaced tempo in `head_bpm`: a review keeps it as the opening when there was
// none, and may halve or double it, so on a Hybrid-based review such a head is
// no reference either.

import { statementFor } from './handle.js';

export interface ReferenceTempoRow {
  bpm: number | null;
  headBpm: number | null;
  estimate: string | null;
  // The accepted review that chose `bpm`, all null without one.
  reviewOrigin?: string | null;
  reviewSource?: string | null;
  reviewReplaced?: number | null;
}

const usable = (v: number | null | undefined): number | null => (v != null && Number.isFinite(v) && v > 0 ? v : null);

// The tempo a review replaced, or the half or double it offers of it.
const isReplaced = (head: number | null, replaced: number | null | undefined): boolean =>
  head != null && usable(replaced) != null && [0.5, 1, 2].some((k) => head === replaced! * k);

export function referenceTempoOf(row: ReferenceTempoRow | null | undefined): number | null {
  if (!row) return null;
  const head = usable(row.headBpm);
  // First: such a review may keep the `hybrid` stamp, and its head may be the grid's.
  if (row.reviewSource === 'hybrid') return isReplaced(head, row.reviewReplaced) ? null : head;
  if (row.estimate === 'hybrid' || row.reviewOrigin === 'grid') return head;
  return usable(row.bpm);
}

const REFERENCE_SQL = `SELECT t.bpm, t.head_bpm AS headBpm, t.track_bpm_estimate AS estimate,
    r.origin AS reviewOrigin, r.original_bpm AS reviewReplaced,
    CASE WHEN json_valid(r.preview_json) THEN json_extract(r.preview_json, '$.fallback.source') END AS reviewSource
  FROM tracks t LEFT JOIN bpm_review r
    ON r.track_id = t.id AND r.decision = 'accept' AND r.chosen_bpm = t.bpm
  WHERE t.id = ?`;

// One track's reference, null for none or an unknown track. A small read, made
// once per candidate of a pick. Never throws: with no library open, or one
// whose review table is missing, there is no reference.
export function referenceTempoFor(trackId: string): number | null {
  try {
    return referenceTempoOf(statementFor(REFERENCE_SQL).get(trackId) as ReferenceTempoRow | undefined);
  } catch {
    return null;
  }
}
