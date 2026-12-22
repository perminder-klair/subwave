// Per-facet analysis status: which parts of a track's acoustic analysis exist,
// at which version, and why a missing one is missing. A shadow of the analysis
// columns on `tracks` and explicit unmeasurable answers — every status here is
// DERIVED from those facts (deriveFacetRows), so the two can't disagree.
//
// Why a separate table: one ANALYSIS_VERSION on `tracks` marks a track done for
// every feature at once, so a track whose download was too large to reach its
// tail is never retried, and bumping the version to fix one feature redoes all
// of them. Here each facet has its own version and status, so bumping one
// facet's version re-targets exactly that facet.
//
// Facets (what each one writes on `tracks`):
//   head      bpm, key, key ranges, intro, lead silence, sections, pace, grid
//   loudness  loudness_lufs, peak_db (+ sample_peak_db, loudness_range_lu at v2)
//   tail      outro_json, tail_silence_ms, tail_start_ms (+ tail_version from v2;
//             outro_json carries the loudness curve from v3)
//   clap      the CLAP audio vector (track_audio_vectors)
//   vocal     vocal_ranges_json (+ the outro's tail vocal ranges)
//   stems     stems_at (the stem-cache attempt stamp)
//   edges     edge_lead_ms, edge_tail_ms, decoded_duration_ms
//   year      original_year from MusicBrainz, for era-suspect tracks only. Not
//             an analyzer facet: no audio, one MusicBrainz lookup per track
//             (music/original-year-policy.ts). A trusted year needs no lookup
//             and reads 'ok / not-needed'; a miss is 'unmeasurable / not-found';
//             a failed lookup is 'failed' with its own attempt count, which is
//             a stored fact (nothing on `tracks` records it) and so survives
//             every re-derive, like an explicit unmeasurable answer.
//
// Status: 'ok' = measured; 'unmeasurable' = attempted, and this version can't
// measure it for this file (terminal until the version is bumped, except a
// year's, which expires: original-year-policy.yearDue); 'failed' =
// the track's analysis failed without a retained measurement. On every status,
// `attempts` mirrors analyze_fail_count. No row = never attempted.
//
// The table lives OUTSIDE the PRAGMA user_version chain on purpose: it is
// created idempotently on every open (like track_audio_vectors), so it never
// takes a migration number from upstream's sequence. A one-row companion,
// track_facet_meta, records the ANALYSIS_VERSION and FACET_VERSIONS the rows
// were last derived under; when either constant changes, the next open
// re-derives every track (ensureFacetStatus), because head/loudness/tail are
// read off analysis_version and would otherwise drift without any write.

import type Database from 'better-sqlite3';
import { ANALYSIS_VERSION, requireDb } from './handle.js';
import { MAX_ANALYSIS_FAILURES, analysisFailureExclusion } from '../analyze-capability.js';
import { YEAR_DUE_ORDER, YEAR_MAX_ATTEMPTS, yearDue, type YearDue, type YearRowFacts } from '../original-year-policy.js';
import { eraSuspectSql } from '../era-suspect.js';
import { parseLoudnessCurve } from '../loudness-curve.js';

export const FACETS = ['head', 'loudness', 'tail', 'clap', 'vocal', 'stems', 'edges', 'year'] as const;
export type Facet = (typeof FACETS)[number];
// The facets the audio analyzer produces. An analysis failure (analyze_fail_count,
// analyze_error) counts against these only: it says nothing about a MusicBrainz
// lookup, and a lookup failure says nothing about the audio.
export type AnalysisFacet = Exclude<Facet, 'year'>;
export const ANALYSIS_FACETS = FACETS.filter((f): f is AnalysisFacet => f !== 'year');
export function isAnalysisFacet(f: Facet): f is AnalysisFacet {
  return f !== 'year';
}
export type FacetStatus = 'ok' | 'unmeasurable' | 'failed';

// Bump ONE entry to re-target exactly that facet. Rows written by an older
// version keep their version, so facetNeedsIds() picks them up again.
// vocal v1 = head AND tail vocal ranges; a head-only row is stored one below
// current. v2 (#2237) = the head measured with separation that is the same on
// every run (Demucs shifts=0) and its own mix floor, 0.15 against v1's 0.06,
// which read Demucs bleed on loud instrumentals as singing. Nothing re-measures
// a v1 row on its own: `npm run analyze -- --facets vocal` does, one Demucs
// pass per window per track, and marks the vector where the verdict moves.
// loudness v2 = measured over the WHOLE file at its native rate (integrated
// loudness, true peak, sample peak, LRA); v1 = the analysis window's figure,
// which every head analysis still writes. The stored version is the
// measurement's own (`loudness_version`, NULL = 1), never assumed.
// v3 = the same figures with the pass's 25 ms levels beside them (#2691,
// fine-levels.ts). A v2 figure is just as good for gain and stays in use
// (MIN_WHOLE_FILE_LOUDNESS_VERSION); it is due once more for the levels, on an
// analyzer that says it gives them (`no-fine`).
// edges = silence at both ends against the absolute floor + the decoded length,
// from the same whole-file decode.
// tail v3 = a placed window (v2) whose outro carries the short-term loudness
// curve the audible-end cut of a fade reads (music/loudness-curve.ts); v2 = a
// window ending where the music stops (placed from the stored edges), without
// the curve; v1 = the file's last ANALYZE_OUTRO_SECONDS. Read off the columns
// (tailVersionOf), never assumed: `tail_version` holds the analyzer-confirmed
// 2 or 3 (placedTailVersion). Rows at v2 are due again for `--facets tail`
// and the regular run's tail retake (analyze.ts tailRetakePlan).
export const FACET_VERSIONS: Readonly<Record<Facet, number>> = {
  head: 1,
  loudness: 3,
  tail: 3,
  clap: 1,
  vocal: 2,
  stems: 1,
  edges: 1,
  year: 1,
};

// An end-of-file tail window counts as placed (v2) when the stored edges show
// at most this much trailing silence: the window then held the same music,
// give or take this, and re-measuring it would change nothing a transition
// uses. Past it the silence starts to read as a fade (the operator's choice,
// 21 Oct: re-measure only those).
export const TAIL_PLACEMENT_TOLERANCE_MS = 3000;

// The placed-tail stamp (`tracks.tail_version`), defined once. Two questions,
// kept apart on purpose:
//   - "did the analyzer place these stored columns?" is the raw stamp:
//     isPlacedTailStamp / SQL_PLACED_TAIL_STAMP. The keep rules read it (an
//     end-of-file write never replaces a placed tail; a --re-analyze clear
//     keeps one), and so does the re-plan on moved edges. A NULL stamp the
//     tolerance covers is still the end-of-file window's columns: an
//     end-of-file answer may replace it, and a clear drops it as before.
//   - "which window does the tail sit on?" is tailVersionOf, which adds the
//     tolerance; the same-window rule for tail vocals reads it
//     (tailEndsAtMusic), because that window held the same music.
// A threshold, the FIRST placed version: it stays 2 when FACET_VERSIONS.tail
// moves past it. What the analyzer's placed answer is stamped with is
// FACET_VERSIONS.tail (PLACED_TAIL_STAMP).
// The stamp a placed answer actually stores is placedTailVersion (3 when its
// outro carries the loudness curve, else 2, due again); PLACED_TAIL_STAMP is
// the "placed" marker the same-window rule for tail vocals passes along.
export const MIN_PLACED_TAIL_VERSION = 2;
export const PLACED_TAIL_STAMP = FACET_VERSIONS.tail;
export function isPlacedTailStamp(version: number | null | undefined): version is number {
  return (version ?? 1) >= MIN_PLACED_TAIL_VERSION;
}
export const SQL_PLACED_TAIL_STAMP = `(COALESCE(tail_version, 1) >= ${MIN_PLACED_TAIL_VERSION})`;

// Which window a stored tail was measured on: the analyzer's own stamp (2, or
// 3 with the loudness curve), else v2 when the edges show the end-of-file
// window already ended at the music (that window carries no curve stamp, so
// it is re-read once for v3), else v1. A stamp of 1 is a tail placed for an end the re-measured edges have
// since moved (tailPlacementMoved): v1, due again, whatever the edges say now,
// because the stored window is neither the old placement nor the file's end.
export function tailVersionOf(row: Pick<FacetSourceRow, 'tail_version' | 'has_edges' | 'edge_tail_ms'>): number {
  if (isPlacedTailStamp(row.tail_version)) return row.tail_version;
  if (row.tail_version === 1) return 1;
  if (row.has_edges && row.edge_tail_ms != null && row.edge_tail_ms <= TAIL_PLACEMENT_TOLERANCE_MS) return MIN_PLACED_TAIL_VERSION;
  return 1;
}

// The `tail_version` stamp for a tail the analyzer confirmed it PLACED: 3 when
// its outro carries a valid loudness curve (an analyzer with pyloudnorm), else
// 2 (an older analyzer, or one without pyloudnorm: due again). A placed answer
// with no outro has no curve to carry, so it is complete at 3, and so is one
// whose analyzer could make the curve and said it had none to give
// (`curveUnavailable`: the meter failed, or the curve was rejected; a window
// too short for a reading gives an empty curve, which is a curve): asking
// again would only re-read the file, on every `--facets tail` pass. Mark the answer, not the request: an unplaced tail
// gets no stamp at all.
export function placedTailVersion(outro: { loudnessCurve?: unknown } | null | undefined, curveUnavailable?: string | null): number {
  if (outro == null) return 3;
  if (parseLoudnessCurve(outro.loudnessCurve)) return 3;
  return curveUnavailable ? 3 : 2;
}

// Does a tail with this stamp sit on the window that ends where the music
// stops? Placed by the analyzer, or an end-of-file window the edges show
// already ended there (the tolerance). The same-window rule for tail vocals
// compares the stored tail and the new evidence with this, on the same edges.
export function tailEndsAtMusic(
  stamp: number | null | undefined,
  edges: { has_edges: number | boolean; edge_tail_ms: number | null },
): boolean {
  return tailVersionOf({ tail_version: stamp ?? null, has_edges: edges.has_edges ? 1 : 0, edge_tail_ms: edges.edge_tail_ms })
    >= MIN_PLACED_TAIL_VERSION;
}

// Did re-measured edges move where the music stops by more than the
// placement tolerance? Compared on the end (decoded length minus trailing
// silence), which is what a placed tail window ends at. Unknown on either side
// is no move: there is nothing to compare.
export function tailPlacementMoved(
  before: { edge_tail_ms: number | null; decoded_duration_ms: number | null },
  after: { edge_tail_ms: number | null; decoded_duration_ms: number | null },
): boolean {
  const end = (e: typeof before) =>
    e.edge_tail_ms != null && e.decoded_duration_ms != null ? e.decoded_duration_ms - e.edge_tail_ms : null;
  const a = end(before);
  const b = end(after);
  return a != null && b != null && Math.abs(a - b) > TAIL_PLACEMENT_TOLERANCE_MS;
}

// Did re-measured edges move a tail the analyzer placed (the raw stamp) off
// the music's end? Then the stored window is neither the new placement nor the
// file's end: the edges write re-plans it (tail_version 1), and the
// same-window rule for tail vocals reads it that way in the same write.
export function placedTailMovedBy(
  row: { tail_version: number | null; edge_tail_ms: number | null; decoded_duration_ms: number | null },
  edges: { edge_tail_ms: number | null; decoded_duration_ms: number | null },
): boolean {
  return isPlacedTailStamp(row.tail_version) && tailPlacementMoved(row, edges);
}

// The facets read off one whole-file decode rather than the analysis windows.
export const WHOLE_FILE_FACETS: readonly Facet[] = ['loudness', 'edges'];

// THE rule for "are this track's loudness figures the whole-file measurement",
// which nothing measuring less may overwrite. From this loudness_version up,
// loudness_lufs/peak_db are integrated loudness and true peak over the whole
// file, stored with the extras below; NULL or 1 is the analysis window's
// figure. SQL_WHOLE_FILE_LOUDNESS asks a stored row (a figure must be there),
// isWholeFileLoudnessVersion an answer's or a row's version. A threshold, the
// FIRST whole-file version: it stays 2 when FACET_VERSIONS.loudness (the
// version the analyzer stamps today) moves past it.
export const MIN_WHOLE_FILE_LOUDNESS_VERSION = 2;
export const SQL_WHOLE_FILE_LOUDNESS =
  `(loudness_lufs IS NOT NULL AND COALESCE(loudness_version, 1) >= ${MIN_WHOLE_FILE_LOUDNESS_VERSION})`;
export function isWholeFileLoudnessVersion(version: number | null | undefined): version is number {
  return (version ?? 1) >= MIN_WHOLE_FILE_LOUDNESS_VERSION;
}
// Written only with a whole-file figure, and dropped with it: a window figure
// (or none) in its place leaves them all NULL.
export const WHOLE_FILE_LOUDNESS_EXTRAS = ['loudness_version', 'sample_peak_db', 'loudness_range_lu', 'loudness_curve_json', 'fine_levels'] as const;

export const FACET_MAX_ATTEMPTS = MAX_ANALYSIS_FAILURES;

// Where the analysed audio came from, as far as the controller knows; or, for
// the year row, which lookup host gave the answer (original-year-policy.ts).
export type FacetSource = 'seed' | 'full' | 'capped' | 'unknown' | 'url' | 'analyzer' | 'musicbrainz' | 'discogs' | 'legacy';

// What a facet status is derived from: the `tracks` columns, reduced to flags
// in SQL (FACET_SOURCE_SELECT) so the seed never loads the JSON payloads (or,
// asked for its type alone, the levels BLOB).
export interface FacetSourceRow {
  analysis_version: number | null;
  has_loudness: number;      // loudness_lufs IS NOT NULL
  has_tail_silence: number;  // tail_silence_ms IS NOT NULL
  has_outro: number;         // outro_json IS NOT NULL
  outro_has_vocals: number;  // outro_json carries a "vocalRanges" key
  has_vocal: number;         // vocal_ranges_json IS NOT NULL ('[]' is measured, counts)
  has_stems: number;         // stems_at IS NOT NULL
  loudness_version: number;  // COALESCE(loudness_version, 1): which measurement loudness_lufs is
  has_loudness_curve?: number; // loudness_curve_json IS NOT NULL (the whole-file pass's curve, or its unavailable marker)
  has_fine_levels?: number;  // fine_levels is set (the same pass's 25 ms levels, or their unavailable marker)
  has_edges: number;         // decoded_duration_ms IS NOT NULL
  edge_tail_ms: number | null;
  tail_version: number | null; // 2 = a tail window the analyzer placed from the edges, 3 = with the loudness curve; 1 = placed for an end that has moved
  analyze_fail_count: number | null;
  analyze_error: string | null;
  year_suspect: number;      // era-suspect.eraSuspectSql
  has_original_year: number; // original_year IS NOT NULL
  original_year_source: string | null;
  year_checked: number;      // original_year_checked_at IS NOT NULL
}

export const FACET_SOURCE_SELECT =
  `analysis_version,
   loudness_lufs IS NOT NULL                          AS has_loudness,
   tail_silence_ms IS NOT NULL                        AS has_tail_silence,
   outro_json IS NOT NULL                             AS has_outro,
   COALESCE(instr(outro_json, '"vocalRanges"'), 0) > 0 AS outro_has_vocals,
   vocal_ranges_json IS NOT NULL                      AS has_vocal,
   stems_at IS NOT NULL                               AS has_stems,
   COALESCE(loudness_version, 1)                      AS loudness_version,
   loudness_curve_json IS NOT NULL                    AS has_loudness_curve,
   typeof(fine_levels) <> 'null'                      AS has_fine_levels,
   decoded_duration_ms IS NOT NULL                    AS has_edges,
   edge_tail_ms, tail_version,
   analyze_fail_count, analyze_error,
   COALESCE(${eraSuspectSql()}, 0) AS year_suspect,
   original_year IS NOT NULL                          AS has_original_year,
   original_year_source,
   original_year_checked_at IS NOT NULL               AS year_checked`;

export interface DerivedFacet {
  facet: Facet;
  status: FacetStatus;
  version: number;
  reason: string | null;
  attempts: number;
  // The version was READ from the measurement's own column, not assumed from
  // FACET_VERSIONS — a re-derive takes it as is instead of keeping the lower.
  measuredVersion?: boolean;
}

export interface DeriveOpts {
  // How an unmeasured tail is explained (a capped download can't reach it).
  tailReason?: string;
  // A facet-only attempt need not have a head-analysis stamp to explain it.
  unmeasurable?: Partial<Record<Facet, string>>;
  // This write's tail attempt read the end-of-file window (no placement was
  // sent, or the analyzer did not place it): an unmeasurable answer from it
  // says nothing about the placed window, so it stays one version below.
  tailUnplaced?: boolean;
  // The year lookup's own failure history: no column holds it, so the caller
  // passes the stored row's (or the new failure's) attempts and reason.
  yearFailure?: { attempts: number; reason: string } | null;
}

// The one place a facet status is decided. Pure: same row in, same rows out —
// shared by the seed, every live write and the consistency check.
export function deriveFacetRows(
  row: FacetSourceRow,
  hasClap: boolean,
  opts: DeriveOpts = {},
): DerivedFacet[] {
  const out: DerivedFacet[] = [];
  // A failed retry can keep a valid older measurement. Its status describes
  // that measurement; attempts still reflect the track's failure history.
  const fails = row.analyze_fail_count ?? 0;
  const ok = (facet: Facet, reason: string | null = null, version = FACET_VERSIONS[facet]) =>
    out.push({ facet, status: 'ok', version, reason, attempts: fails });
  // An unmeasurable tail settles only when it was the PLACED window's answer.
  // Without edges, from an unplaced attempt, or 'capped-download' (a placed
  // window is read from the stream, never refused for the cap) it was the
  // end-of-file window's: one version below, so it is retried once placed.
  // A file the edges scan found silent has no music end to place a window
  // at: whatever the end-of-file window gave is final.
  const silentFile = opts.unmeasurable?.edges === 'silent-file';
  const unmeasurableVersion = (facet: Facet, reason: string) =>
    facet === 'tail' && !silentFile && (!row.has_edges || opts.tailUnplaced || reason === 'capped-download')
      ? FACET_VERSIONS.tail - 1 : FACET_VERSIONS[facet];
  const unmeasurable = (facet: Facet, reason: string) =>
    out.push({ facet, status: 'unmeasurable', version: unmeasurableVersion(facet, reason), reason, attempts: fails });

  // The head pass is what stamps analysis_version; an older stamp means the
  // head features predate the current shape and are due again.
  const analysed = row.analysis_version === ANALYSIS_VERSION;
  if (analysed) ok('head');

  // A window figure stays at v1 (due for the whole-file pass); the whole-file
  // one carries its own version.
  if (row.has_loudness) {
    // A whole-file figure stored without its curve (an analyzer that predates
    // it) stays one version below: re-planned for the curve, but only on an
    // analyzer that reports one (acoustics-plan, `no-curve`). A pass that ran
    // and had no curve to give stored the unavailable marker instead, which
    // counts as the curve column set: settled, never re-read for nothing.
    const v = row.loudness_version || 1;
    if (isWholeFileLoudnessVersion(v) && !row.has_loudness_curve) ok('loudness', 'no-curve', v - 1);
    // The same rule for the 25 ms levels (loudness v3): one version below
    // until an analyzer that gives them has read the file once.
    else if (isWholeFileLoudnessVersion(v) && !row.has_fine_levels) ok('loudness', 'no-fine', Math.min(v, FACET_VERSIONS.loudness - 1));
    else ok('loudness', null, v);
    out[out.length - 1]!.measuredVersion = true;
  }
  else if (analysed) unmeasurable('loudness', 'not-measured');

  // An outro proves the tail was decoded, even when its window held no
  // silence edge (tail_silence_ms is then NULL by design).
  if (row.has_tail_silence || row.has_outro) {
    // A tail on the placed window without the loudness curve (v2) stays one
    // version below: re-planned for the curve, but only on an analyzer that
    // says it can add one (acoustics-plan, `no-curve`), like loudness above.
    const v = silentFile ? FACET_VERSIONS.tail : tailVersionOf(row);
    ok('tail', v === FACET_VERSIONS.tail - 1 && isPlacedTailStamp(v) ? 'no-curve' : null, v);
    out[out.length - 1]!.measuredVersion = true;
  }
  else if (analysed) unmeasurable('tail', opts.tailReason ?? 'tail-not-measured');

  if (hasClap) ok('clap');

  if (row.has_vocal) {
    // Mirrors needsVocalIds(includeTailMissing): an outro without tail vocal
    // ranges is head-only — stored one version below current so it stays due.
    const headOnly = !!row.has_outro && !row.outro_has_vocals;
    if (headOnly) ok('vocal', 'head-only', FACET_VERSIONS.vocal - 1);
    else ok('vocal');
  }

  if (row.has_stems) ok('stems');

  if (row.has_edges) ok('edges');

  // Year. Its rows never take the analysis failure count.
  if (!row.year_suspect) {
    out.push({ facet: 'year', status: 'ok', version: FACET_VERSIONS.year, reason: 'not-needed', attempts: 0 });
  } else if (row.has_original_year) {
    out.push({ facet: 'year', status: 'ok', version: FACET_VERSIONS.year, reason: row.original_year_source ?? null, attempts: 0 });
  } else if (row.year_checked) {
    out.push({ facet: 'year', status: 'unmeasurable', version: FACET_VERSIONS.year, reason: 'not-found', attempts: 0 });
  } else if (opts.yearFailure && opts.yearFailure.attempts > 0) {
    out.push({
      facet: 'year',
      status: 'failed',
      version: FACET_VERSIONS.year,
      reason: opts.yearFailure.reason.slice(0, 500),
      attempts: opts.yearFailure.attempts,
    });
  }

  for (const facet of ANALYSIS_FACETS) {
    const reason = opts.unmeasurable?.[facet];
    if (reason == null) continue;
    const prior = out.find(r => r.facet === facet);
    if (!prior) unmeasurable(facet, reason);
    else if (prior.status === 'unmeasurable') {
      prior.reason = reason;
      if (facet === 'tail') prior.version = unmeasurableVersion(facet, reason);
    }
    // A settled-by-silence tail is re-decided by the edges, like a placed one.
    if (facet === 'tail' && silentFile) out.find(r => r.facet === 'tail')!.measuredVersion = true;
  }

  // A failed analysis counts against every facet it would have produced.
  // A facet-protocol failure also names its facets ("tail: …"); a named facet
  // is failed even where the columns alone read 'unmeasurable' (an analysed
  // track without a tail). Otherwise a tail that keeps failing stays
  // 'unmeasurable / tail-not-measured': invisible as a failure, and planned
  // again by every `--where unmeasurable:tail-not-measured` run.
  if (fails > 0) {
    const named = failedFacetsOf(row.analyze_error);
    const failed = (facet: Facet): DerivedFacet => ({
      facet,
      status: 'failed',
      version: FACET_VERSIONS[facet],
      reason: (row.analyze_error || 'analysis failed').slice(0, 500),
      attempts: fails,
    });
    for (let i = 0; i < out.length; i++) {
      if (out[i].status === 'unmeasurable' && named.has(out[i].facet)) out[i] = failed(out[i].facet);
    }
    const have = new Set(out.map(r => r.facet));
    for (const facet of ANALYSIS_FACETS) {
      if (!have.has(facet)) out.push(failed(facet));
    }
  }
  return out;
}

// How a facet-protocol pass words one facet's failure in analyze_error
// ("tail: window starts …"; several are joined by '; '), and the reverse.
// Both live here so the writer and deriveFacetRows can't drift apart.
export function facetFailure(facet: string, reason: string | null | undefined): string {
  return `${facet}: ${reason ?? 'failed'}`;
}

export function failedFacetsOf(error: string | null | undefined): Set<Facet> {
  const named = new Set<Facet>();
  if (!error) return named;
  for (const part of error.split('; ')) {
    const facet = part.slice(0, part.indexOf(': '));
    if ((FACETS as readonly string[]).includes(facet)) named.add(facet as Facet);
  }
  return named;
}

interface StoredFacet {
  facet: Facet;
  status: FacetStatus;
  version: number;
  reason: string | null;
  attempts: number;
  source: string | null;
  // The terminal attempt is a fact even when no measurement column exists.
  unmeasurable_reason: string | null;
  at: string;
}

export interface SyncOpts extends DeriveOpts {
  // A year lookup that failed in this write: one more attempt on top of the
  // stored failure count. (DeriveOpts.yearFailure is the resolved history.)
  yearFailed?: string;
  // Facets this write actually (re)measured: they take the current version.
  // Any other facet keeps the version it was measured at, so a re-sync never
  // promotes old data past a version bump.
  fresh?: readonly Facet[];
  // Facets this write ATTEMPTED without necessarily storing a result (a tail
  // the pass decoded but could not measure, or could not reach on a capped
  // download). When the derived status is 'unmeasurable' the attempt itself is
  // the answer at the current version, so it counts as fresh; when it is 'ok'
  // (an earlier measurement kept by COALESCE) the row keeps its own version.
  // Without this a version bump never settles for a still-unmeasurable track.
  tried?: readonly Facet[];
  source?: FacetSource;
  // A whole-table re-derive (resyncAllFacets): a version read from the
  // measurement's own column is taken as is. A live write keeps the lower one.
  rederive?: boolean;
}

// Re-derive one track's facet rows from its columns and store the difference.
// Unchanged rows are left alone. `at` is when a row's answer last changed, so a
// row that only mirrors a failure (`attempts` on a kept measurement) keeps it:
// nothing was measured, and lastMeasuredAt() compares `at` with the file's date.
// A failed row has no measurement to keep, and its `at` is the latest attempt.
// Callers run it inside the same transaction as the column write it mirrors.
export function syncTrackFacets(id: string, opts: SyncOpts = {}): void {
  syncTrackFacetsOn(requireDb(), id, opts);
}

function syncTrackFacetsOn(d: Database.Database, id: string, opts: SyncOpts): void {
  const row = d.prepare(`SELECT ${FACET_SOURCE_SELECT} FROM tracks WHERE id = ?`).get(id) as
    | FacetSourceRow
    | undefined;
  if (!row) {
    d.prepare('DELETE FROM track_facet_status WHERE track_id = ?').run(id);
    return;
  }
  const hasClap = !!d.prepare('SELECT 1 FROM track_audio_vectors WHERE id = ? LIMIT 1').get(id);
  const stored = new Map(
    (d
      .prepare('SELECT facet, status, version, reason, attempts, source, unmeasurable_reason, at FROM track_facet_status WHERE track_id = ?')
      .all(id) as StoredFacet[]).map(r => [r.facet, r]),
  );
  const unmeasurable: Partial<Record<Facet, string>> = {};
  for (const r of stored.values()) {
    if (r.unmeasurable_reason != null) unmeasurable[r.facet] = r.unmeasurable_reason;
  }
  Object.assign(unmeasurable, opts.unmeasurable);
  if (opts.tailReason != null) unmeasurable.tail = opts.tailReason;
  for (const facet of opts.fresh ?? []) delete unmeasurable[facet];
  const yearFailure = yearFailureFor(stored.get('year'), opts);
  const derived = deriveFacetRows(row, hasClap, { ...opts, unmeasurable, yearFailure });
  const fresh = new Set(opts.fresh ?? []);
  const tried = new Set(opts.tried ?? []);
  const now = new Date().toISOString();
  const upsert = d.prepare(
    `INSERT INTO track_facet_status (track_id, facet, version, status, reason, attempts, source, at, unmeasurable_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(track_id, facet) DO UPDATE SET
       version = excluded.version, status = excluded.status, reason = excluded.reason,
       attempts = excluded.attempts, source = excluded.source, at = excluded.at,
       unmeasurable_reason = excluded.unmeasurable_reason`,
  );
  for (const r of derived) {
    const prev = stored.get(r.facet);
    stored.delete(r.facet);
    const isFresh = fresh.has(r.facet) || (tried.has(r.facet) && r.status === 'unmeasurable');
    // An unmeasurable/ok row's reason describes the pass that measured it
    // ('capped-download' vs 'tail-not-measured'); a re-sync that didn't
    // re-measure the facet keeps it. Vocal reasons describe the current
    // columns instead, so a previously lost tail cannot retain a stale null
    // reason. A failure's reason is the latest error.
    // An ok loudness or tail row's reason (`no-curve`, `no-fine`) describes the columns too.
    if (!isFresh && prev && prev.status === r.status && r.status !== 'failed' && r.facet !== 'vocal' && r.facet !== 'year' &&
      !((r.facet === 'loudness' || r.facet === 'tail') && r.status === 'ok')) r.reason = prev.reason;
    // Measuring edges re-decides which window a stored tail sits on (the
    // tolerance in tailVersionOf), so that is taken as is too: otherwise every
    // track whose edges arrive after this table was derived stays planned for
    // a tail re-read it does not need.
    const promoted = r.measuredVersion &&
      (opts.rederive || (r.facet === 'tail' && (fresh.has('edges') || tried.has('edges'))));
    // A year lookup that failed again was asked under the current version: kept
    // at the older one, it would be due at once on every pass, with no backoff.
    const failedNow = r.facet === 'year' && opts.yearFailed != null;
    // Loudness v3 adds levels to a figure. An "unmeasurable" the whole-file
    // version already gave (a silent file) has no figure and no levels, so it is
    // final at v3 too, instead of one more read of each such file.
    const settled = !!opts.rederive && r.facet === 'loudness' && r.status === 'unmeasurable' &&
      prev?.status === r.status && isWholeFileLoudnessVersion(prev.version);
    const version =
      isFresh || promoted || failedNow || settled || !prev || (prev.status !== r.status && unmeasurable[r.facet] == null)
        ? r.version : Math.min(prev.version, r.version);
    // 'seed' is reserved for rows the seed wrote; a live write that creates a
    // row without measuring it (a failure, a re-derive) records what it knows.
    const source = isFresh ? (opts.source ?? 'unknown') : (prev?.source ?? opts.source ?? null);
    if (
      prev &&
      !isFresh &&
      prev.status === r.status &&
      prev.version === version &&
      prev.reason === r.reason &&
      prev.attempts === r.attempts &&
      prev.unmeasurable_reason === (unmeasurable[r.facet] ?? null)
    ) {
      continue;
    }
    const answerHeld = prev && !isFresh && prev.status === r.status && r.status !== 'failed' && (settled || prev.version === version);
    upsert.run(id, r.facet, version, r.status, r.reason, r.attempts, source, answerHeld ? prev.at : now, unmeasurable[r.facet] ?? null);
  }
  // Whatever the columns no longer support (cleared, or a failure wiped by a
  // success) goes: no row = not done.
  const del = d.prepare('DELETE FROM track_facet_status WHERE track_id = ? AND facet = ?');
  for (const facet of stored.keys()) del.run(id, facet);
}

// The failure history the year row is derived with: a new failure adds one
// attempt to it, otherwise the stored failed row is carried as it is. An answer
// (found / not found) ends it by itself: the stamped columns outrank a failure
// in deriveFacetRows.
export function yearFailureFor(
  prev: { status: string; attempts: number; reason: string | null } | undefined,
  opts: { yearFailed?: string } = {},
): { attempts: number; reason: string } | null {
  const before = prev?.status === 'failed' ? prev.attempts : 0;
  if (opts.yearFailed != null) return { attempts: before + 1, reason: opts.yearFailed };
  return before > 0 ? { attempts: before, reason: prev?.reason ?? 'lookup failed' } : null;
}

// The versions the stored rows were derived under. A change to either one
// re-derives the table on the next open.
export function facetDerivationStamp(): string {
  // Revision 1 mirrors failure counts on kept measurements and repairs vocal
  // reasons from the columns. Re-derive earlier tables once, without promoting
  // their measurement versions. Revision 2 takes a version read from the
  // measurement's own column (loudness_version) as is, so a whole-file figure
  // stored before its facet row knew about it is promoted once. Revision 3
  // reads the tail's version off its columns (tailVersionOf). Revision 4
  // re-opens a 'capped-download' tail an earlier derivation had settled.
  // Revision 5 settles the tail of a file the edges scan found silent.
  // Revision 6 marks a placed tail without its loudness curve `no-curve`.
  // Loudness v3 changes FACET_VERSIONS, so it needed no revision of its own.
  // Adding a facet changes FACET_VERSIONS, so the year facet's rows were
  // derived for every track on the first open after it landed.
  return JSON.stringify({ revision: 6, analysis: ANALYSIS_VERSION, facets: FACET_VERSIONS });
}

function readFacetStamp(d: Database.Database): string | null {
  const row = d.prepare('SELECT stamp FROM track_facet_meta WHERE pk = 1').get() as { stamp: string } | undefined;
  return row?.stamp ?? null;
}

function writeFacetStamp(d: Database.Database): void {
  d.prepare(
    `INSERT INTO track_facet_meta (pk, stamp) VALUES (1, ?)
     ON CONFLICT(pk) DO UPDATE SET stamp = excluded.stamp`,
  ).run(facetDerivationStamp());
}

// Re-derive every track's rows through the same path a live write uses, so
// reasons, sources and per-facet versions survive (a drop-and-reseed would
// lose them). Rows whose track is gone are dropped first. Returns tracks synced.
export function resyncAllFacets(d: Database.Database): number {
  let synced = 0;
  d.transaction(() => {
    d.prepare('DELETE FROM track_facet_status WHERE track_id NOT IN (SELECT id FROM tracks)').run();
    const ids = (d.prepare('SELECT id FROM tracks').all() as Array<{ id: string }>).map(r => r.id);
    for (const id of ids) {
      syncTrackFacetsOn(d, id, { rederive: true });
      synced += 1;
    }
    writeFacetStamp(d);
  })();
  return synced;
}

// Create the table if absent and seed it from the columns the first time; on
// an existing table, re-derive it when ANALYSIS_VERSION or FACET_VERSIONS have
// changed since it was last derived. Idempotent; called on every open from
// migrate(). Returns rows seeded (0 when the table already existed).
export function ensureFacetStatus(d: Database.Database): number {
  d.exec(`CREATE TABLE IF NOT EXISTS track_facet_meta (
    pk    INTEGER PRIMARY KEY CHECK (pk = 1),
    stamp TEXT NOT NULL
  )`);
  const exists = d
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='track_facet_status'`)
    .get();
  if (exists) {
    const columns = d.pragma('table_info(track_facet_status)') as Array<{ name: string }>;
    if (!columns.some(c => c.name === 'unmeasurable_reason')) {
      d.exec('ALTER TABLE track_facet_status ADD COLUMN unmeasurable_reason TEXT');
    }
    // An unchanged stamp means every row is still derived under the current
    // versions: nothing to do, and no per-open scan of the table. A missing
    // stamp (a table created before the meta row existed) re-derives once.
    if (readFacetStamp(d) === facetDerivationStamp()) return 0;
    const t0 = Date.now();
    const n = resyncAllFacets(d);
    console.log(`[library-db] track_facet_status re-derived for ${n} tracks (facet derivation changed, ${Date.now() - t0} ms)`);
    return 0;
  }
  let seeded = 0;
  d.transaction(() => {
    d.exec(`
      CREATE TABLE track_facet_status (
        track_id  TEXT    NOT NULL,
        facet     TEXT    NOT NULL,
        version   INTEGER NOT NULL,
        status    TEXT    NOT NULL CHECK (status IN ('ok','unmeasurable','failed')),
        reason    TEXT,
        attempts  INTEGER NOT NULL DEFAULT 0,
        source    TEXT,
        at        TEXT    NOT NULL,
        unmeasurable_reason TEXT,
        PRIMARY KEY (track_id, facet)
      ) WITHOUT ROWID;
      CREATE INDEX idx_facet_status ON track_facet_status(facet, status, version);
    `);
    const hasAudioVec = !!d
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='track_audio_vectors'`)
      .get();
    const clapIds = new Set(
      hasAudioVec
        ? (d.prepare('SELECT id FROM track_audio_vectors').all() as Array<{ id: string }>).map(r => r.id)
        : [],
    );
    const insert = d.prepare(
      `INSERT INTO track_facet_status (track_id, facet, version, status, reason, attempts, source, at)
       VALUES (?, ?, ?, ?, ?, ?, 'seed', ?)`,
    );
    const now = new Date().toISOString();
    // .all(), not .iterate(): better-sqlite3 refuses writes on a connection
    // with an open iterator. The flags keep this to a few MB on 80k tracks.
    const rows = d.prepare(`SELECT id, ${FACET_SOURCE_SELECT} FROM tracks`).all() as Array<
      FacetSourceRow & { id: string }
    >;
    for (const row of rows) {
      for (const r of deriveFacetRows(row, clapIds.has(row.id))) {
        insert.run(row.id, r.facet, r.version, r.status, r.reason, r.attempts, now);
        seeded += 1;
      }
    }
    writeFacetStamp(d);
  })();
  console.log(`[library-db] track_facet_status created and seeded (${seeded} rows)`);
  return seeded;
}

// Move a rotated id's rows onto its new id (id adoption). The new id's own rows
// win; the caller re-derives afterwards from the merged columns.
export function moveFacetRows(oldId: string, newId: string): void {
  const d = requireDb();
  d.prepare(
    `INSERT OR IGNORE INTO track_facet_status (track_id, facet, version, status, reason, attempts, source, at, unmeasurable_reason)
     SELECT ?, facet, version, status, reason, attempts, source, at, unmeasurable_reason
       FROM track_facet_status WHERE track_id = ?`,
  ).run(newId, oldId);
  d.prepare('DELETE FROM track_facet_status WHERE track_id = ?').run(oldId);
}

export function deleteFacetRows(id: string): void {
  requireDb().prepare('DELETE FROM track_facet_status WHERE track_id = ?').run(id);
}

// The measurements stand for the file as it is now (tracks.acceptReplacedFiles):
// they date from `at`, or the next walk would find the same file stale again.
// The year row is no measurement of the file: its `at` is the last lookup,
// which the retry schedule counts from, so a restamp leaves it alone.
export function restampFacetRows(id: string, at: string): void {
  requireDb().prepare(`UPDATE track_facet_status SET at = ? WHERE track_id = ? AND facet <> 'year'`).run(at, id);
}

// Mirror of clearAnalysis(): drop what it clears, plus every failure. The
// whole-file facets survive it like their columns do: a loudness row measured
// over the whole file (v2) and every edges row. Under keepVocal a measured tail
// survives with the vocal rows, because its columns do (#2255), and a head-only
// vocal row still describes an outro without tail vocal ranges, so it stays due.
// An unmeasured tail's row goes: only the analysis it explained is cleared.
// Without keepVocal a placed tail (v2) survives too, its columns kept by
// clearAnalysis; an end-of-file one goes with its columns.
export function clearFacetRows(opts: { keepVocal?: boolean; clearStems?: boolean } = {}): void {
  const facets: Facet[] = ['head', 'clap'];
  if (!opts.keepVocal) facets.push('vocal');
  if (opts.clearStems) facets.push('stems');
  const d = requireDb();
  d.prepare(
    `DELETE FROM track_facet_status
      WHERE facet IN (${facets.map(() => '?').join(',')})`,
  ).run(...facets);
  if (opts.keepVocal) {
    d.prepare(`DELETE FROM track_facet_status WHERE facet = 'tail' AND status <> 'ok'`).run();
  } else {
    // Without keepVocal the tail columns go, except a placed tail's
    // (SQL_PLACED_TAIL_STAMP), which clearAnalysis keeps like whole-file loudness.
    d.prepare(
      `DELETE FROM track_facet_status
        WHERE facet = 'tail' AND track_id NOT IN (SELECT id FROM tracks WHERE ${SQL_PLACED_TAIL_STAMP})`,
    ).run();
  }
  d.prepare(
    `DELETE FROM track_facet_status
      WHERE facet = 'loudness' AND track_id NOT IN
        (SELECT id FROM tracks WHERE ${SQL_WHOLE_FILE_LOUDNESS})`,
  ).run();
  clearFacetFailures();
}

// Mirror of clearAnalysisFailures(), called after it cleared the columns: a
// cleared history means "not attempted". Re-derived rather than deleted, so a
// facet the columns still explain (an analysed track's unmeasured tail or
// loudness) goes back to that row instead of to no row at all.
export function clearFacetFailures(id?: string): void {
  const d = requireDb();
  // Re-derive rather than delete: a failure-history clear changes `attempts`
  // on every row of the track (each status mirrors analyze_fail_count), and a
  // named-facet failure may sit on a facet the columns read as unmeasurable.
  const ids = (id
    ? d.prepare(`SELECT DISTINCT track_id FROM track_facet_status WHERE (status = 'failed' OR attempts > 0) AND track_id = ?`).all(id)
    : d.prepare(`SELECT DISTINCT track_id FROM track_facet_status WHERE status = 'failed' OR attempts > 0`).all()
  ) as Array<{ track_id: string }>;
  d.transaction(() => {
    for (const r of ids) syncTrackFacetsOn(d, r.track_id, {});
  })();
}

// Tracks with work for `facet`: never attempted, measured by an older version,
// or failed fewer than FACET_MAX_ATTEMPTS times. Ordered for stable resumption.
// The year facet has its own retry rule (yearLookupDueIds).
export function facetNeedsIds(facet: Facet, limit?: number): string[] {
  if (facet === 'year') return yearLookupDueIds(Date.now(), { limit });
  const sql =
    `SELECT t.id FROM tracks t
       LEFT JOIN track_facet_status s ON s.track_id = t.id AND s.facet = ?
      WHERE (s.track_id IS NULL
         OR s.version < ?
         OR s.status = 'failed')
        AND ${analysisFailureExclusion('t')}
      ORDER BY t.id` + (limit && limit > 0 ? ` LIMIT ${Math.floor(limit)}` : '');
  return (
    requireDb().prepare(sql).all(facet, FACET_VERSIONS[facet]) as Array<{ id: string }>
  ).map(r => r.id);
}

// Era-suspect tracks with no year and what they are owed at `now`
// (original-year-policy.yearDue is the whole rule). A track just found suspect
// has no row, which reads as never asked. A manual year is resolved, so it
// never appears here.
const YEAR_OWED_SQL =
  `SELECT t.id, s.status, s.version, s.attempts, s.at, s.source, t.original_year_checked_at AS checkedAt
     FROM tracks t LEFT JOIN track_facet_status s ON s.track_id = t.id AND s.facet = 'year'
    WHERE ${eraSuspectSql('t.')} AND t.original_year IS NULL`;
type YearOwedRow = Omit<YearRowFacts, 'status'> & { id: string; status: string | null };
const dueOf = (r: YearOwedRow, now: number, retryDays: number): YearDue | null =>
  yearDue(r.status == null ? null : { ...r, status: r.status }, { now, retryDays, version: FACET_VERSIONS.year });

// The due tracks in the order they are asked: never asked, failed, then the
// answers asked again, oldest first so a capped pass works through all of them.
// `retryDays` is the operator's setting (0 or absent: nothing expires);
// `reaskLimit` caps the last group, `limit` the whole list.
export function yearLookupDueIds(
  now: number,
  opts: { retryDays?: number; reaskLimit?: number; limit?: number } = {},
): string[] {
  const rows = requireDb().prepare(`${YEAR_OWED_SQL} ORDER BY t.id`).all() as YearOwedRow[];
  const groups: Record<YearDue, YearOwedRow[]> = { new: [], failed: [], reask: [] };
  for (const r of rows) {
    const due = dueOf(r, now, opts.retryDays ?? 0);
    if (due) groups[due].push(r);
  }
  // Array.sort is stable, so equal stamps keep the id order.
  const asked = (r: YearOwedRow) => Date.parse(r.checkedAt ?? r.at ?? '') || 0;
  groups.reask.sort((x, y) => asked(x) - asked(y));
  if (opts.reaskLimit != null) groups.reask = groups.reask.slice(0, Math.max(0, opts.reaskLimit));
  const ids = YEAR_DUE_ORDER.flatMap(k => groups[k]).map(r => r.id);
  return opts.limit && opts.limit > 0 ? ids.slice(0, Math.floor(opts.limit)) : ids;
}

// What one track is owed, by the same rule; null when nothing.
export function yearDueFor(id: string, now: number, retryDays = 0): YearDue | null {
  const r = requireDb().prepare(`${YEAR_OWED_SQL} AND t.id = ?`).get(id) as YearOwedRow | undefined;
  return r ? dueOf(r, now, retryDays) : null;
}

export interface FacetCount {
  facet: Facet;
  total: number;
  ok: number;
  unmeasurable: number;
  failed: number;
  missing: number;
  outdated: number;
  needs: number;
}

// Per-facet counts for the coverage preview and the consistency check.
export function facetCounts(): FacetCount[] {
  const d = requireDb();
  const total = (d.prepare('SELECT COUNT(*) AS n FROM tracks').get() as { n: number }).n;
  const stmt = d.prepare(
    `SELECT
       SUM(status = 'ok')           AS ok,
       SUM(status = 'unmeasurable') AS unmeasurable,
       SUM(status = 'failed')       AS failed,
       SUM(version < ?)             AS outdated,
       SUM(attempts < ? AND (version < ? OR status = 'failed')) AS dueRows,
       COUNT(*)                     AS rows
     FROM track_facet_status WHERE facet = ?`,
  );
  return FACETS.map((facet) => {
    const v = FACET_VERSIONS[facet];
    const r = stmt.get(v, facet === 'year' ? YEAR_MAX_ATTEMPTS : FACET_MAX_ATTEMPTS, v, facet) as Record<string, number | null>;
    const rows = r.rows ?? 0;
    const missing = total - rows;
    return {
      facet,
      total,
      ok: r.ok ?? 0,
      unmeasurable: r.unmeasurable ?? 0,
      failed: r.failed ?? 0,
      missing,
      outdated: r.outdated ?? 0,
      needs: missing + (r.dueRows ?? 0),
    };
  });
}

// One stored facet row, as the planner (music/acoustics-plan.ts) reads it.
export interface FacetCell {
  status: FacetStatus;
  version: number;
  attempts: number;
  reason: string | null;
  // When the row last changed; the year facet's retry delay counts from it.
  at?: string | null;
  // Year rows only (original-year-policy.yearDue): who answered, and the
  // track's own checked stamp, which a miss's age counts from.
  source?: string | null;
  checkedAt?: string | null;
}

// Stored rows for `facets`, keyed by track then facet. Tracks with no row for
// a facet are simply absent from that inner map (= never attempted).
export function loadFacetState(facets: readonly Facet[]): Map<string, Map<Facet, FacetCell>> {
  const out = new Map<string, Map<Facet, FacetCell>>();
  if (facets.length === 0) return out;
  const rows = requireDb()
    .prepare(
      `SELECT track_id, facet, status, version, attempts, reason, at, source,
              CASE WHEN facet = 'year'
                THEN (SELECT original_year_checked_at FROM tracks WHERE id = track_id) END AS checkedAt
         FROM track_facet_status
        WHERE facet IN (${facets.map(() => '?').join(',')})`,
    )
    .all(...facets) as Array<FacetCell & { track_id: string; facet: Facet }>;
  for (const r of rows) {
    let m = out.get(r.track_id);
    if (!m) out.set(r.track_id, (m = new Map()));
    m.set(r.facet, {
      status: r.status, version: r.version, attempts: r.attempts, reason: r.reason, at: r.at ?? null,
      ...(r.facet === 'year' ? { source: r.source, checkedAt: r.checkedAt } : {}),
    });
  }
  return out;
}

// One track's stored facet rows, for the Observatory dossier: what each pass
// made of this track, in FACETS order. A facet with no row was never attempted.
export interface TrackFacetRow extends FacetCell {
  facet: Facet;
  unmeasurableReason: string | null;
}

export function trackFacetRows(id: string): TrackFacetRow[] {
  const rows = requireDb()
    .prepare('SELECT facet, status, version, attempts, reason, unmeasurable_reason, at FROM track_facet_status WHERE track_id = ?')
    .all(id) as Array<{ facet: Facet; status: FacetStatus; version: number; attempts: number; reason: string | null; unmeasurable_reason: string | null; at: string | null }>;
  return rows
    .map((r) => ({
      facet: r.facet,
      status: r.status,
      version: r.version,
      attempts: r.attempts,
      reason: r.reason,
      unmeasurableReason: r.unmeasurable_reason,
      at: r.at,
    }))
    .sort((a, b) => FACETS.indexOf(a.facet) - FACETS.indexOf(b.facet));
}

// Every catalogued track id, in the stable order the passes resume in.
export function allTrackIdsOrdered(): string[] {
  return (requireDb().prepare('SELECT id FROM tracks ORDER BY id').all() as Array<{ id: string }>).map(r => r.id);
}
