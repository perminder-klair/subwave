// Per-track reads and writes: metadata, tags, enrichment, analysis and vectors.
// The write path every ingest pass (tagger, analyzer, enricher) goes through.

import { acceptBlendRetag } from './blend-retag.js';
import { reviewedEdgeSql, trackTempoSql } from './playback-tempos.js';
import { edgeCorrection } from '../bpm-trust.js';
import { restoreReviewedEdges, reviewedBpm } from './bpm-review.js';
import { parseBeatGridProvenance, type BeatGridProvenance } from '../../schemas/beat-grid.js';
import { ANALYSIS_VERSION, AUDIO_EMBEDDING_DIM, SQL_HAS_MOODS, SQL_TAIL_VOCAL_RANGES, TAGGER_VERSION, getDb, getEmbeddingDim, requireDb, wideTrackColumns } from './handle.js';
import {
  FACETS, FACET_VERSIONS, SQL_WHOLE_FILE_LOUDNESS, WHOLE_FILE_LOUDNESS_EXTRAS, clearFacetFailures, clearFacetRows,
  PLACED_TAIL_STAMP, SQL_PLACED_TAIL_STAMP, isPlacedTailStamp, isWholeFileLoudnessVersion, placedTailMovedBy,
  restampFacetRows, syncTrackFacets, tailEndsAtMusic, type Facet, type FacetSource,
} from './facets.js';
import type { FileInfo, TagWrite, TrackEnrichment, TrackKeyRange, TrackMeta, TrackOutro, TrackPaceSpan, TrackRecord, TrackRow, TrackSection } from './types.js';
import { normaliseExplicitStatus, normaliseYear, rowToTrack, safeParseArray } from './rows.js';
import { RELEASE_GROUP_YEAR_SOURCE, SQL_KEPT_YEAR_SOURCES, releaseGroupYearApplies, type OriginalYearOutcome, type YearSource } from '../original-year-policy.js';
import { runDdl, stemBeatsCuesReady } from './schema.js';
import { touchGenreInputs } from './genre-inputs.js';
import { resolveEraYear } from '../era-year.js';
import { ERA_ALBUM_KEY_SQL } from '../era-album-key.js';
import { keepStoredTags } from '../lastfm-tag-policy.js';
import type { DiscogsVia } from '../discogs-tags-policy.js';
import { eraSuspectSql, storedYearUntrusted } from '../era-suspect.js';
import { MAX_ANALYSIS_FAILURES, analysisFailureExclusion } from '../analyze-capability.js';
import { acceptedAt, fileReplaced } from '../replaced-file-policy.js';
import { parseTailVocalRangesJson, parseVocalRangesJson } from '../lyric-vocal.js';
import { soundWords, type SoundPart, type SoundWords } from '../sound-line.js';
import { fineLevelsBlob, unavailableFineLevelsBlob, type FineLevels } from '../fine-levels.js';
import { unavailableCurveJson, type WholeLoudnessCurve } from '../whole-loudness-curve.js';

export { MAX_ANALYSIS_FAILURES, analysisFailureExclusion } from '../analyze-capability.js';

export function getTrack(id: string): TrackRecord | null {
  const d = requireDb();
  const row = d
    .prepare(`SELECT ${wideTrackColumns(d)} FROM tracks WHERE id = ?`)
    .get(id) as TrackRow | undefined;
  return row ? rowToTrack(row) : null;
}

// A page of tracks by id, in the order asked (IN () answers in storage order).
// For the Library's album and artist pages: a few hundred wide rows at most,
// the same bound the browse page reads (#1937). Ids the mirror lacks are left out.
export function getTracksByIds(ids: readonly string[]): TrackRecord[] {
  const d = requireDb();
  const byId = new Map<string, TrackRow>();
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    for (const row of d.prepare(`SELECT ${wideTrackColumns(d)} FROM tracks WHERE id IN (${part.map(() => '?').join(', ')})`)
      .all(...part) as TrackRow[]) byId.set(row.id, row);
  }
  return ids.map(id => byId.get(id)).filter((r): r is TrackRow => r !== undefined).map(rowToTrack);
}

// Which of these ids have a row at all: the primary key alone, no row read.
export function existingTrackIds(ids: readonly string[]): Set<string> {
  const d = requireDb();
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    for (const r of d.prepare(`SELECT id FROM tracks WHERE id IN (${part.map(() => '?').join(', ')})`).all(...part) as Array<{ id: string }>) out.add(r.id);
  }
  return out;
}

// The raw whole-file loudness curve (loudness_curve_json), or null. Read on
// its own so rowToTrack never carries it: a DJ set's runs to ~120 KB.
export function getLoudnessCurveJson(id: string): string | null {
  const row = requireDb()
    .prepare(`SELECT loudness_curve_json FROM tracks WHERE id = ?`)
    .get(id) as { loudness_curve_json: string | null } | undefined;
  return row?.loudness_curve_json ?? null;
}

// What the Library's peaks read needs of one row (music/track-peaks.ts): the
// raw curve and the decoded length beside it. null = no such row.
export function trackPeaksSource(id: string): { curveJson: string | null; decodedDurationMs: number | null } | null {
  const row = requireDb()
    .prepare(`SELECT loudness_curve_json, decoded_duration_ms FROM tracks WHERE id = ?`)
    .get(id) as { loudness_curve_json: string | null; decoded_duration_ms: number | null } | undefined;
  return row ? { curveJson: row.loudness_curve_json, decodedDurationMs: row.decoded_duration_ms } : null;
}

// The stored 25 ms levels column (music/fine-levels.ts reads it), or null. On
// its own because it is the row's largest: only the admin's peaks read asks.
export function getFineLevels(id: string): Buffer | null {
  const row = requireDb()
    .prepare(`SELECT fine_levels FROM tracks WHERE id = ?`)
    .get(id) as { fine_levels: Buffer | null } | undefined;
  return row?.fine_levels ?? null;
}

// Whether a row exists for this id, without reading the row itself.
export function trackExists(id: string): boolean {
  return requireDb().prepare('SELECT 1 FROM tracks WHERE id = ?').get(id) !== undefined;
}

// The decoded length the whole-file `edges` facet stored, or null (no such
// row, or never measured). One column, for the length ladder
// (music/track-duration.ts), which asks it for every queue row it times.
export function decodedDurationMsOf(id: string): number | null {
  const row = requireDb()
    .prepare('SELECT decoded_duration_ms FROM tracks WHERE id = ?')
    .get(id) as { decoded_duration_ms: number | null } | undefined;
  return row?.decoded_duration_ms ?? null;
}

// Every track's name fields and length, for matching a stored snapshot back to
// its row after a file comes back under a new id (music/heart-follow.ts). A full
// scan, about a second on a 70k-track library: run it only when something is
// owed a match, never on a read path.
export function trackNameRows(): Array<{ id: string; title: string | null; artist: string | null; album: string | null; durationSec: number | null }> {
  return (requireDb()
    .prepare('SELECT id, title, artist, album, duration_sec FROM tracks')
    .all() as Array<{ id: string; title: string | null; artist: string | null; album: string | null; duration_sec: number | null }>)
    .map((r) => ({ id: r.id, title: r.title, artist: r.artist, album: r.album, durationSec: r.duration_sec }));
}

export function getTaggedAt(id: string): string | null {
  const row = requireDb()
    .prepare<[string], Pick<TrackRow, 'tagged_at'>>('SELECT tagged_at FROM tracks WHERE id = ?')
    .get(id);
  return row?.tagged_at ?? null;
}

export interface TrackLite {
  genres: string[];
  genre: string | null;
  bpm: number | null;
  musicalKey: string | null;
  moods: string[];
  energy: string | null;
  year: number | null;
  // Era resolution reads the composed `yearUntrusted` (#842, #1418);
  // `isCompilation` is the raw Navidrome fact beside it.
  originalYear: number | null;
  isCompilation: boolean | null;
  yearUntrusted: boolean | null;
  durationSec: number | null;
  // Edge dead air (music/silence-trim.ts).
  leadSilenceMs: number | null;
  tailSilenceMs: number | null;
  tailStartMs: number | null;
}

// Lean read for the /now-playing hot path (polled every ~5s per listener).
// Scalar columns only: a full getTrack() JSON.parses the fat acoustic *_json
// blobs on better-sqlite3's single synchronous thread (#723).
export function getTrackLite(id: string): TrackLite | null {
  const row = requireDb()
    .prepare(`SELECT genres, genre, bpm, musical_key, moods, energy, year, original_year, is_compilation, era_untrusted, duration_sec, lead_silence_ms, tail_silence_ms, tail_start_ms FROM tracks WHERE id = ?`)
    .get(id) as Pick<TrackRow, 'genres' | 'genre' | 'bpm' | 'musical_key' | 'moods' | 'energy' | 'year' | 'original_year' | 'is_compilation' | 'era_untrusted' | 'duration_sec' | 'lead_silence_ms' | 'tail_silence_ms' | 'tail_start_ms'> | undefined;
  if (!row) return null;
  return {
    genres: row.genres ? safeParseArray(row.genres) : [],
    genre: row.genre ?? null,
    bpm: row.bpm ?? null,
    musicalKey: row.musical_key ?? null,
    moods: row.moods ? safeParseArray(row.moods) : [],
    energy: row.energy ?? null,
    year: row.year ?? null,
    originalYear: row.original_year ?? null,
    isCompilation: row.is_compilation == null ? null : !!row.is_compilation,
    // Same composition as rowToTrack; era consumers read this, not the raw flag.
    yearUntrusted: storedYearUntrusted(row.is_compilation, row.era_untrusted),
    durationSec: row.duration_sec ?? null,
    // Edge dead air: an auto-playlist play has no queue item carrying the
    // stamped cue points, so /now-playing resolves the trim from the row.
    leadSilenceMs: row.lead_silence_ms ?? null,
    tailSilenceMs: row.tail_silence_ms ?? null,
    tailStartMs: row.tail_start_ms ?? null,
  };
}

// The two era/compilation columns only. A third lean read rather than
// getTrackLite: the album cooldown (#1485 FR 3) resolves this per candidate and
// per play in its window, and getTrackLite would JSON.parse genres and moods for
// each. null = no such row (a Subsonic-only track), meaning "no evidence",
// never "not a compilation".
export function getAlbumFacts(id: string): { isCompilation: boolean | null; yearUntrusted: boolean | null } | null {
  const row = requireDb()
    .prepare(`SELECT is_compilation, era_untrusted FROM tracks WHERE id = ?`)
    .get(id) as Pick<TrackRow, 'is_compilation' | 'era_untrusted'> | undefined;
  if (!row) return null;
  return {
    isCompilation: row.is_compilation == null ? null : !!row.is_compilation,
    // Same composition as rowToTrack/getTrackLite.
    yearUntrusted: storedYearUntrusted(row.is_compilation, row.era_untrusted),
  };
}

// Coverage meter's "tagged" tally. Keep this aligned with allTaggedIds() and
// the rest of the tagged-library reads: empty mood arrays are uncertainty
// results, not completed tags.
export function countTagged(): number {
  return (
    requireDb().prepare(`SELECT COUNT(*) AS n FROM tracks WHERE ${SQL_HAS_MOODS}`).get() as {
      n: number;
    }
  ).n;
}

export function hasTags(id: string): boolean {
  const row = requireDb()
    .prepare(`SELECT 1 FROM tracks WHERE id = ? AND ${SQL_HAS_MOODS}`)
    .get(id);
  return !!row;
}

export function hasVector(id: string): boolean {
  const row = requireDb().prepare(`SELECT 1 FROM track_vectors WHERE id = ?`).get(id);
  return !!row;
}

interface StoredEra {
  year: number | null;
  original_year: number | null;
  is_compilation: number | null;
  era_untrusted: number | null;
}

function storedEra(id: string): StoredEra | null {
  return (requireDb()
    .prepare(`SELECT year, original_year, is_compilation, era_untrusted FROM tracks WHERE id = ?`)
    .get(id) as StoredEra | undefined) ?? null;
}

function resolvedStoredEra(row: StoredEra): number | null {
  const untrusted = storedYearUntrusted(row.is_compilation, row.era_untrusted) === true;
  return resolveEraYear(row.year, row.original_year, untrusted);
}

export function resolvedEraYearForTrack(id: string): number | null {
  const row = storedEra(id);
  return row ? resolvedStoredEra(row) : null;
}

// The year facet row reads the era columns, so a write that changes them (or
// creates the track) re-derives it. A walk that changes nothing era-related
// costs no facet work.
function syncYearIfEraChanged(id: string, before: StoredEra | null): void {
  const after = storedEra(id);
  if (!after) return;
  const suspect = (r: StoredEra) => storedYearUntrusted(r.is_compilation, r.era_untrusted) === true;
  if (before && suspect(before) === suspect(after) && before.original_year === after.original_year) return;
  syncTrackFacets(id);
}

function markTextVectorDirty(id: string): void {
  requireDb()
    .prepare(
      `UPDATE tracks SET text_vector_dirty = 1
        WHERE id = ? AND EXISTS (SELECT 1 FROM track_vectors WHERE id = tracks.id)`,
    )
    .run(id);
}

function markTextVectorDirtyIfEraChanged(id: string, before: StoredEra | null): void {
  if (!before) return;
  const after = storedEra(id);
  if (!after || resolvedStoredEra(before) === resolvedStoredEra(after)) return;
  markTextVectorDirty(id);
}

// A write made of several era steps (an album decision: verdict flip, year
// write or restore) compares the track's era once, across all of them: each
// step judged alone reads the state between two steps, which can be unknown,
// and marks a vector whose `Era:` line reads the same before and after (#2319).
// The steps take `{ markVector: false }`, and the caller snapshots before them
// and marks after them through the one rule above.
export type EraSnapshot = Map<string, StoredEra>;

export function eraSnapshot(ids: Iterable<string>): EraSnapshot {
  const snap: EraSnapshot = new Map();
  for (const id of ids) {
    const row = storedEra(id);
    if (row) snap.set(id, row);
  }
  return snap;
}

export function markTextVectorDirtyIfEraMoved(snap: EraSnapshot): void {
  for (const [id, before] of snap) markTextVectorDirtyIfEraChanged(id, before);
}

/** The text vector option of the era writers below: `false` leaves the mark to
 *  a caller holding an eraSnapshot. */
export interface EraWriteOpts { markVector?: boolean }

// text_vector_sound, the Sound: words the vector was built from (migration 36),
// by part. A null part is one a relabel-all forgot (forgetVectorSoundIfMoved).
// Anything unreadable is unknown, like NULL.
type BuiltSound = { [P in SoundPart]: string[] | null };
function parseVectorSound(json: string | null): BuiltSound | null {
  if (json == null) return null;
  try {
    const v = JSON.parse(json);
    const part = (x: unknown) => (Array.isArray(x) ? x.map(String) : x === null ? null : undefined);
    const moods = part(v?.moods);
    const measured = part(v?.measured);
    if (moods !== undefined && measured !== undefined) return { moods, measured };
  } catch { /* unknown */ }
  return null;
}

const sameWords = (a: string[], b: string[]) => a.length === b.length && a.every((w, i) => w === b[i]);

// The row's Sound: words now, beside the words its vector was built from. Null
// when the row is gone or the vector's words are unknown. The row is read as
// getTrack() would see it, with the tail through SQL_TAIL_VOCAL_RANGES, never
// outro_json.
function soundAgainstVector(id: string): { now: SoundWords; built: BuiltSound } | null {
  const row = requireDb()
    .prepare(
      `SELECT bpm, musical_key, audio_moods, vocal_ranges_json,
              ${SQL_TAIL_VOCAL_RANGES} AS tail_vocal_ranges_json, text_vector_sound
         FROM tracks WHERE id = ?`,
    )
    .get(id) as (Pick<TrackRow, 'bpm' | 'musical_key' | 'audio_moods' | 'vocal_ranges_json' | 'text_vector_sound'> & {
      tail_vocal_ranges_json: string | null;
    }) | undefined;
  const built = parseVectorSound(row?.text_vector_sound ?? null);
  if (!row || !built) return null;
  const now = soundWords({
    bpm: row.bpm, musicalKey: row.musical_key,
    audioMoods: row.audio_moods ? safeParseArray(row.audio_moods) : [],
    ...parseVocalRangesJson(row.vocal_ranges_json),
    ...parseTailVocalRangesJson(row.tail_vocal_ranges_json),
  });
  return { now, built };
}

// A measurement that lands after its vector (#2236): a new track is embedded in
// phase 1 and analysed in phase 5, so its first vector has no Sound: line. The
// one rule: a write marks the vector when the words of a part it writes now
// differ from the words the vector was built from. Against the vector, never the
// row before the write: a re-analyze clears the row first, so a before/after
// compare would call every row changed. By part, because the parts land at
// different times (sound-line.ts). Unknown (NULL, or a part a relabel-all forgot)
// never marks, so a vector from before the upgrade stays on manual Re-embed.
// One-way, like the era mark: equal words never clear a flag another writer set.
export function markTextVectorDirtyIfSoundChanged(id: string, parts: readonly SoundPart[]): void {
  const s = soundAgainstVector(id);
  if (!s) return;
  if (parts.every(p => s.built[p] == null || sameWords(s.now[p], s.built[p]))) return;
  markTextVectorDirty(id);
}

// A relabel-all (a vocabulary or calibration change, or crossing the floor) moves
// a part's words on every row at once and marks nothing, or it would re-embed the
// whole library. The vectors still hold the old words, though, and an identical
// --re-analyze relabels every row again through the incremental branch, which
// would find each one changed and mark it: the same whole library, one re-analyze
// later. So the relabel forgets the part where it moved the vector's words, and
// that part stays unknown until the vector is rebuilt.
export function forgetVectorSoundIfMoved(id: string, part: SoundPart): void {
  forgetMoved(id, soundAgainstVector(id), part);
}

function forgetMoved(id: string, s: ReturnType<typeof soundAgainstVector>, part: SoundPart): void {
  if (!s || s.built[part] == null || sameWords(s.now[part], s.built[part])) return;
  requireDb()
    .prepare(`UPDATE tracks SET text_vector_sound = ? WHERE id = ?`)
    .run(JSON.stringify({ ...s.built, [part]: null }), id);
}

// A relabel-all's write for a row that had no mood labels before the pass (#2313):
// a new track scored for the first time by a pass that relabels the library (a
// first pass, a vocabulary edit, crossing the floor, or any pass below it). Its
// vector was built before it had moods, so they landed late, exactly as on the
// incremental branch, and mark it. Only a vector built with no mood words counts:
// one that carries some (labels cleared by a re-analyze or a replaced file) holds
// words the relabel moved like any other row's, and forgets, or a vocabulary edit
// followed by a re-analyze would mark the whole library.
export function markVectorIfMoodsLandedElseForget(id: string): void {
  const s = soundAgainstVector(id);
  if (s?.built.moods?.length === 0) {
    if (s.now.moods.length > 0) markTextVectorDirty(id);
    return;
  }
  forgetMoved(id, s, 'moods');
}

// A vector with a forgotten Sound: part (forgetVectorSoundIfMoved): a relabel-all
// moved words it was built from, so its Sound: line carries the old ones (#2313).
// NULL (a vector from before migration 36) is not counted: that is every vector on
// an upgraded station, and the upgrade must not raise a notice. CASE, so an
// unreadable value never reaches json_type.
const FORGOTTEN_SOUND_SQL = `CASE WHEN json_valid(t.text_vector_sound)
  THEN json_type(t.text_vector_sound, '$.moods') = 'null' OR json_type(t.text_vector_sound, '$.measured') = 'null'
  ELSE 0 END`;

export interface VectorFreshnessCounts {
  // Vectors with a forgotten Sound: part, and how many of them are already marked.
  forgottenSound: number;
  forgottenSoundQueued: number;
  // Every vector marked for the next phaseEmbed, for whatever reason.
  dirty: number;
}

// One scan of the vector-carrying rows. Library coverage counts this only in
// refresh(), never on the read path (#1570).
export function vectorFreshnessCounts(): VectorFreshnessCounts {
  const row = requireDb()
    .prepare(
      `SELECT COALESCE(SUM(${FORGOTTEN_SOUND_SQL}), 0) AS forgotten,
              COALESCE(SUM((${FORGOTTEN_SOUND_SQL}) AND t.text_vector_dirty = 1), 0) AS queued,
              COALESCE(SUM(t.text_vector_dirty = 1), 0) AS dirty
         FROM tracks t JOIN track_vectors v ON v.id = t.id`,
    )
    .get() as { forgotten: number; queued: number; dirty: number };
  return { forgottenSound: row.forgotten, forgottenSoundQueued: row.queued, dirty: row.dirty };
}

// The operator's answer to that notice: mark just those vectors, so the next
// phaseEmbed (a tag run, or an Analyse run that re-embeds) rebuilds them from the
// row's words now. Returns how many it marked.
export function markForgottenSoundVectorsDirty(): number {
  return requireDb()
    .prepare(
      `UPDATE tracks AS t SET text_vector_dirty = 1
        WHERE t.text_vector_dirty = 0 AND (${FORGOTTEN_SOUND_SQL})
          AND EXISTS (SELECT 1 FROM track_vectors WHERE id = t.id)`,
    )
    .run().changes;
}

// Existing vectors whose source text changed: an era edit, (opt-in) the track's
// Last.fm tags, a measurement that moved its Sound: words, or migration 32's tail
// verdict. They remain in the KNN index until phaseEmbed successfully replaces them.
export function textVectorDirtyIds(): string[] {
  return (requireDb()
    .prepare(
      `SELECT t.id FROM tracks t
        JOIN track_vectors v ON v.id = t.id
        WHERE t.text_vector_dirty = 1`,
    )
    .all() as Array<{ id: string }>).map(r => r.id);
}

// Rounds before it checks, so the test is on the value that gets stored: a stored
// 0 is not NULL, and it would overwrite a good value through the COALESCE.
function positiveInt(v: unknown): number | null {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// The one cleaning rule for a track's file facts. Anything it nulls counts as not
// reported, so COALESCE keeps what is stored. Running it twice changes nothing.
export function cleanFileInfo(raw: { [K in keyof FileInfo]?: unknown }): FileInfo {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null);
  return {
    filePath: text(raw.filePath),
    fileSuffix: text(raw.fileSuffix)?.toLowerCase() ?? null,
    fileSize: positiveInt(raw.fileSize),
    bitRate: positiveInt(raw.bitRate),
  };
}

// When the whole track was last measured: its OLDEST analysis facet row, the
// time every answer has stood since. NULL = never measured. Not the newest
// row: a write of one facet (the CLAP-only fast path, a facet plan) re-measures
// that facet alone, and would pass the rest off as measured after a replacement.
// Caveat: the seed dates every row of a track from when the facet table was
// created, so a file replaced before that reads as measured after its change
// and is left to the size signal. The year row is not a measurement.
export function lastMeasuredAt(id: string): string | null {
  const r = requireDb()
    .prepare(`SELECT MIN(at) AS at FROM track_facet_status WHERE track_id = ? AND facet <> 'year'`)
    .get(id) as { at: string | null } | undefined;
  return r?.at ?? null;
}

// The oldest measurement in the library: a file Navidrome last changed before
// it cannot be stale for any track (file-changes.changedFiles' first floor).
export function earliestMeasuredAt(): string | null {
  const r = requireDb()
    .prepare(`SELECT MIN(at) AS at FROM track_facet_status WHERE facet <> 'year'`)
    .get() as { at: string | null } | undefined;
  return r?.at ?? null;
}

// Everything the analyzer measured from a track's audio, for one track: the
// head analysis and its loudness, the whole-file loudness (its curve too) and
// edges, the tail, vocal ranges, the saved-stems stamp, CLAP and the audio moods and
// descriptors derived from it, the map position derived from CLAP, and the
// failure history that described the old file. Unlike clearAnalysis() nothing
// is kept: every figure was measured on a file that is gone, and a whole-file
// column left set would have syncTrackFacets() mark its facet measured again. Metadata,
// tags, years, lyrics and plays are not audio measurements and stay. The stem
// files themselves are the caller's (stem-cache.forgetStems), since this runs
// inside the walk's sync write. `fileSize`, from the walk's size signal, is
// stored here with the clear: upsertTrackMeta keeps the old size until then, so
// a held clear is found again by the next walk.
// An analysis pass runs in its own process: one that read the old file before
// the walk cleared it can still write that measurement afterwards, and then the
// replacement is not revisited (a narrow window; a later edit re-triggers it).
export function clearTrackAudio(id: string, fileSize?: number | null): void {
  const d = requireDb();
  d.transaction(() => {
    const size = positiveInt(fileSize);
    if (size != null) d.prepare('UPDATE tracks SET file_size = ? WHERE id = ?').run(size, id);
    d.prepare(
      `UPDATE tracks SET bpm = NULL, head_bpm = NULL, track_bpm = NULL, track_bpm_estimate = NULL, musical_key = NULL, intro_ms = NULL, analysis_confidence = NULL,
         analysis_version = NULL, loudness_lufs = NULL, peak_db = NULL, ${CLEAR_WHOLE_FILE_EXTRAS},
         structure_json = NULL, vocal_ranges_json = NULL, pace_json = NULL, beats_json = NULL,
         bars_json = NULL, grid_provenance_json = NULL, key_ranges_json = NULL, audio_moods = NULL, audio_mood_scores_json = NULL,
         audio_descriptors = NULL, audio_descriptor_scores_json = NULL,
         tail_bpm = NULL, outro_json = NULL, tail_silence_ms = NULL, tail_start_ms = NULL, tail_version = NULL, lead_silence_ms = NULL,
         edge_lead_ms = NULL, edge_tail_ms = NULL, decoded_duration_ms = NULL,
         stems_at = NULL, map_x = NULL, map_y = NULL,
         analyze_error = NULL, analyze_failed_at = NULL, analyze_fail_count = NULL
       WHERE id = ?`,
    ).run(id);
    d.prepare('DELETE FROM track_audio_vectors WHERE id = ?').run(id);
    d.prepare('DELETE FROM whole_track_beat_grids WHERE track_id = ?').run(id);
    d.prepare('DELETE FROM bpm_upgrade WHERE track_id = ?').run(id);
    d.prepare('DELETE FROM bpm_review WHERE track_id = ?').run(id);
    d.prepare('DELETE FROM bpm_listening_evidence WHERE track_id = ?').run(id);
    if (stemBeatsCuesReady(d)) d.prepare('DELETE FROM stem_beats_cues WHERE track_id = ?').run(id);
    // The analysis rows (and the unmeasurable answers they carry) described the
    // old file; the year row is not an audio measurement (a failed lookup's
    // attempt count lives only there).
    d.prepare(`DELETE FROM track_facet_status WHERE track_id = ? AND facet <> 'year'`).run(id);
    syncTrackFacets(id);
  })();
}

// The operator's other answer to a replaced file: the audio did not change (a
// tag editor's "save all", a restore that reset file dates), so nothing is
// cleared and every measurement stands for the file as it is now. `files` is
// the walk's candidates: id -> the walked size, or null from the change-time
// signal. `changedAt` is what Navidrome dated each, where it said (acceptedAt).
// One transaction, so a walk that dies here asks again in full.
export function acceptReplacedFiles(
  files: ReadonlyMap<string, number | null>,
  changedAt: ReadonlyMap<string, string> = new Map(),
): void {
  const d = requireDb();
  const setSize = d.prepare('UPDATE tracks SET file_size = ? WHERE id = ?');
  const markTransitionRefresh = d.prepare('UPDATE tracks SET transition_refresh_due = 1 WHERE id = ?');
  d.transaction(() => {
    for (const [id, fileSize] of files) {
      const size = positiveInt(fileSize);
      if (size != null) {
        acceptBlendRetag(id, size);
        setSize.run(size, id);
        markTransitionRefresh.run(id);
      }
      restampFacetRows(id, acceptedAt(changedAt.get(id)));
      if (size != null) syncTrackFacets(id);
    }
  })();
}

/** Accepted retag/container rewrites awaiting New Style transition refresh. */
export function transitionRefreshDueIds(limit = 5000): string[] {
  const db = getDb();
  if (!db) return [];
  const query = limit > 0
    ? db.prepare('SELECT id FROM tracks WHERE transition_refresh_due = 1 ORDER BY rowid LIMIT ?').pluck().all(limit)
    : db.prepare('SELECT id FROM tracks WHERE transition_refresh_due = 1 ORDER BY rowid').pluck().all();
  return query as string[];
}

export function transitionRefreshDueCount(): number {
  const db = getDb();
  return db ? (db.prepare('SELECT COUNT(*) AS n FROM tracks WHERE transition_refresh_due = 1').get() as { n: number }).n : 0;
}

export function clearTransitionRefreshDue(id: string): void {
  requireDb().prepare('UPDATE tracks SET transition_refresh_due = 0 WHERE id = ?').run(id);
}

// Returns true when the walk found the file replaced (replaced-file-policy
// fileReplaced: its size changed). Nothing is cleared here: the walk gathers
// every candidate and clears them at its end, behind a mass hold
// (replaced-file-policy.decideReplacedClear), with clearTrackAudio(id, size).
// Until then the stored size is kept, so a held candidate is found again.
export function upsertTrackMeta(id: string, meta: TrackMeta): boolean {
  const eraBefore = storedEra(id);
  const file = cleanFileInfo(meta);
  const walkedSize = file.fileSize;
  const storedSize = walkedSize == null ? null
    : (requireDb().prepare('SELECT file_size AS s FROM tracks WHERE id = ?').get(id) as { s: number | null } | undefined)?.s ?? null;
  const replaced = fileReplaced(storedSize, walkedSize);
  requireDb()
    .prepare(
      `
      INSERT INTO tracks (id, title, artist, album, album_id, artist_id, album_mbid, album_release_group_id, year, original_year, original_year_source, is_compilation, era_untrusted, era_reason, album_kind, album_artist, genres, duration_sec,
                          file_path, file_suffix, file_size, bit_rate, explicit_status, album_artist_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title        = COALESCE(excluded.title, tracks.title),
        artist       = COALESCE(excluded.artist, tracks.artist),
        album        = COALESCE(excluded.album, tracks.album),
        -- COALESCE: the walk is the only writer that HAS these ids, so a manual
        -- edit or analyzer top-up passing undefined must not blank a walked row.
        album_id     = COALESCE(excluded.album_id, tracks.album_id),
        artist_id    = COALESCE(excluded.artist_id, tracks.artist_id),
        album_mbid   = COALESCE(excluded.album_mbid, tracks.album_mbid),
        album_release_group_id = COALESCE(excluded.album_release_group_id, tracks.album_release_group_id),
        year         = COALESCE(excluded.year, tracks.year),
        -- Walk-time 'album-tag' years never clobber a looked-up or typed one
        -- (original-year-policy.KEPT_YEAR_SOURCES: musicbrainz, discogs, manual).
        -- When an album turns era-suspect, discard an earlier album-tag answer:
        -- left in place it looks resolved and blocks the MB backfill.
        original_year = CASE
          WHEN tracks.original_year_source IN ${SQL_KEPT_YEAR_SOURCES}
            THEN tracks.original_year
          WHEN excluded.era_untrusted = 1
            AND excluded.original_year IS NULL
            AND tracks.original_year_source = 'album-tag'
            THEN NULL
          ELSE COALESCE(excluded.original_year, tracks.original_year)
        END,
        original_year_source = CASE
          WHEN tracks.original_year_source IN ${SQL_KEPT_YEAR_SOURCES}
            THEN tracks.original_year_source
          WHEN excluded.era_untrusted = 1
            AND excluded.original_year IS NULL
            AND tracks.original_year_source = 'album-tag'
            THEN NULL
          ELSE COALESCE(excluded.original_year_source, tracks.original_year_source)
        END,
        is_compilation = COALESCE(excluded.is_compilation, tracks.is_compilation),
        era_untrusted  = COALESCE(excluded.era_untrusted, tracks.era_untrusted),
        -- Era review: the reason travels WITH the verdict. A writer that
        -- passes a verdict (the walk) writes its reason too, NULL included, so
        -- an album the detector no longer flags drops its old reason; a writer
        -- without a verdict keeps both. NULL reason on a walked row = the walk
        -- found nothing, which is what a Reset restores (era-review.ts).
        era_reason     = CASE WHEN excluded.era_untrusted IS NULL THEN tracks.era_reason
                              ELSE excluded.era_reason END,
        -- The album's effective kind (era-review.eraWalkFields) rides the
        -- verdict the same way, so an album that stops being flagged and has
        -- no operator kind drops out of every show's excludedAlbumKinds.
        album_kind     = CASE WHEN excluded.era_untrusted IS NULL THEN tracks.album_kind
                              ELSE excluded.album_kind END,
        album_artist   = COALESCE(excluded.album_artist, tracks.album_artist),
        album_artist_id = COALESCE(excluded.album_artist_id, tracks.album_artist_id),
        genres       = COALESCE(excluded.genres, tracks.genres),
        duration_sec = COALESCE(excluded.duration_sec, tracks.duration_sec),
        -- File facts: only the library walks pass them; any other writer passes NULL.
        file_path    = COALESCE(excluded.file_path, tracks.file_path),
        file_suffix  = COALESCE(excluded.file_suffix, tracks.file_suffix),
        file_size    = COALESCE(excluded.file_size, tracks.file_size),
        bit_rate     = COALESCE(excluded.bit_rate, tracks.bit_rate),
        -- A CASE, not COALESCE: the walk must be able to clear a removed tag,
        -- and every other writer (undefined) must leave the walked value alone.
        explicit_status = CASE WHEN ? = 1 THEN excluded.explicit_status ELSE tracks.explicit_status END
    `,
    )
    .run(
      id,
      meta.title ?? null,
      meta.artist ?? null,
      meta.album ?? null,
      meta.albumId ?? null,
      meta.artistId ?? null,
      meta.albumMusicBrainzId ?? null,
      meta.albumReleaseGroupId ?? null,
      normaliseYear(meta.year),
      normaliseYear(meta.originalYear),
      normaliseYear(meta.originalYear) != null ? 'album-tag' : null,
      meta.isCompilation == null ? null : meta.isCompilation ? 1 : 0,
      meta.eraUntrusted == null ? null : meta.eraUntrusted ? 1 : 0,
      meta.eraReason ?? null,
      meta.albumKind ?? null,
      meta.albumArtist ?? null,
      meta.genres?.length ? JSON.stringify(meta.genres) : null,
      Number.isFinite(meta.duration as number) ? (meta.duration as number) : null,
      file.filePath,
      file.fileSuffix,
      replaced ? storedSize : walkedSize,
      file.bitRate,
      normaliseExplicitStatus(meta.explicitStatus),
      meta.albumArtistId ?? null,
      meta.explicitStatus === undefined ? 0 : 1,
    );
  markTextVectorDirtyIfEraChanged(id, eraBefore);
  syncYearIfEraChanged(id, eraBefore);
  return replaced;
}

// Era-suspect tracks with no year (#842): never checked, or also already-checked
// misses with `retryMisses`. The automatic passes plan from the year facet
// instead (facets.yearLookupDueIds, which also keeps a failed lookup off until
// its retry delay); this is the `--re-enrich` miss scope, intersected with the
// run's own tracks by the caller.
export function idsNeedingOriginalYear(retryMisses = false): string[] {
  const extra = retryMisses ? '' : 'AND original_year_checked_at IS NULL';
  return (
    requireDb()
      .prepare(
        // Era-suspect, not just flagged. SQL twin of
        // musicbrainz.needsOriginalYearLookup; the two must stay in agreement.
        `SELECT id FROM tracks
          WHERE ${eraSuspectSql()}
            AND original_year IS NULL ${extra}`,
      )
      .all() as Array<{ id: string }>
  ).map((r) => r.id);
}

// Record a per-track original-year lookup. `checked_at` is stamped on hit AND
// miss, so a resumed pass skips what it already asked MusicBrainz about.
export function setOriginalYear(id: string, year: number | null, source: YearSource = 'musicbrainz'): void {
  const eraBefore = storedEra(id);
  requireDb()
    .prepare(
      `UPDATE tracks SET
         original_year            = COALESCE(?, original_year),
         original_year_source     = CASE WHEN ? IS NOT NULL THEN ? ELSE original_year_source END,
         original_year_checked_at = ?
       -- Never touch a manual override, not even its checked_at stamp; the
       -- guard sits at the write so a new caller can't route around it.
       WHERE id = ? AND (original_year_source IS NULL OR original_year_source <> 'manual')`,
    )
    .run(year, year, source, new Date().toISOString(), id);
  markTextVectorDirtyIfEraChanged(id, eraBefore);
  syncTrackFacets(id, { fresh: ['year'], source });
}

// Album-level release-group year lookups (#2402). The walk stores each
// album's release-group / release MBIDs; one request per album answers the
// release group's first-release-date. The lookup table remembers every album
// already asked (found or not-found), so passes never re-ask it.
export interface AlbumYearCandidate {
  albumKey: string;
  releaseGroupId: string | null;
  releaseMbid: string | null;
}

export function albumYearCandidates(limit?: number): AlbumYearCandidate[] {
  const rows = requireDb()
    .prepare(
      `SELECT DISTINCT
         CASE WHEN TRIM(COALESCE(t.album_release_group_id, '')) <> ''
              THEN 'rg:' || TRIM(t.album_release_group_id)
              ELSE 'rel:' || TRIM(t.album_mbid) END AS k,
         TRIM(COALESCE(t.album_release_group_id, '')) AS rg,
         TRIM(COALESCE(t.album_mbid, '')) AS rel
       FROM tracks t
       LEFT JOIN album_year_lookup l
         ON l.album_key = CASE WHEN TRIM(COALESCE(t.album_release_group_id, '')) <> ''
              THEN 'rg:' || TRIM(t.album_release_group_id)
              ELSE 'rel:' || TRIM(t.album_mbid) END
       WHERE (TRIM(COALESCE(t.album_release_group_id, '')) <> '' OR TRIM(COALESCE(t.album_mbid, '')) <> '')
         AND (t.original_year IS NULL OR t.original_year_source = 'album-tag')
         AND l.album_key IS NULL
       ORDER BY k, rg, rel`,
    )
    .all() as Array<{ k: string; rg: string; rel: string }>;
  const seen = new Set<string>();
  const out: AlbumYearCandidate[] = [];
  for (const r of rows) {
    if (seen.has(r.k)) continue;
    seen.add(r.k);
    out.push({ albumKey: r.k, releaseGroupId: r.rg || null, releaseMbid: r.rel || null });
    if (limit && limit > 0 && out.length >= limit) break;
  }
  return out;
}

export function albumYearTrackRows(releaseGroupId: string | null, releaseMbid: string | null): Array<{
  id: string;
  year: number | null;
  originalYear: number | null;
  originalYearSource: string | null;
}> {
  const rg = (releaseGroupId ?? '').trim();
  const rel = (releaseMbid ?? '').trim();
  if (!rg && !rel) return [];
  return (requireDb()
    .prepare(
      `SELECT id, year, original_year, original_year_source FROM tracks
        WHERE (? <> '' AND TRIM(COALESCE(album_release_group_id, '')) = ?)
           OR (? <> '' AND TRIM(COALESCE(album_mbid, '')) = ?)`,
    )
    .all(rg, rg, rel, rel) as Array<{
    id: string;
    year: number | null;
    original_year: number | null;
    original_year_source: string | null;
  }>).map((r) => ({
    id: r.id,
    year: r.year,
    originalYear: r.original_year,
    originalYearSource: r.original_year_source,
  }));
}

// The release id lookup learned the album's release-group id: store it on the
// album's tracks so later passes and the era tab see one stable id.
export function setAlbumReleaseGroupId(releaseMbid: string, releaseGroupId: string): void {
  const rel = releaseMbid.trim();
  const rg = releaseGroupId.trim();
  if (!rel || !rg) return;
  requireDb()
    .prepare(
      `UPDATE tracks SET album_release_group_id = ?
        WHERE TRIM(COALESCE(album_mbid, '')) = ?
          AND TRIM(COALESCE(album_release_group_id, '')) = ''`,
    )
    .run(rg, rel);
}

// Record an album release-group answer. A found answer keeps the year and the
// compilation flag so a track added later can take it without a new request;
// a settled miss keeps only the checked stamp (a row with no year).
export function recordAlbumYearLookup(
  keys: readonly string[],
  answer: { firstYear: number | null; compilation: boolean } = { firstYear: null, compilation: false },
): void {
  if (!keys.length) return;
  const d = requireDb();
  const at = new Date().toISOString();
  const ins = d.prepare(
    `INSERT INTO album_year_lookup (album_key, checked_at, first_year, compilation)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(album_key) DO UPDATE SET
       checked_at = excluded.checked_at,
       first_year = COALESCE(excluded.first_year, album_year_lookup.first_year),
       compilation = COALESCE(excluded.compilation, album_year_lookup.compilation)`,
  );
  d.transaction(() => {
    for (const key of keys) ins.run(key, at, answer.firstYear, answer.firstYear == null ? null : (answer.compilation ? 1 : 0));
  })();
}

// An album's remembered release-group answer, for a track the walk adds later:
// null = never answered (or a miss).
export function albumYearLookupFor(albumKey: string): { firstYear: number; compilation: boolean } | null {
  const row = requireDb()
    .prepare('SELECT first_year, compilation FROM album_year_lookup WHERE album_key = ?')
    .get(albumKey) as { first_year: number | null; compilation: number | null } | undefined;
  if (!row || row.first_year == null) return null;
  return { firstYear: row.first_year, compilation: row.compilation === 1 };
}

// Apply an already-remembered album release-group answer to a newly walked
// track of that album (#2402): a track added after the album was answered
// takes the year without another request. Returns whether its year changed.
export function applyStoredAlbumYear(id: string, albumKey: string): boolean {
  const answer = albumYearLookupFor(albumKey);
  if (!answer || answer.compilation) return false;
  const row = requireDb()
    .prepare('SELECT year, original_year, original_year_source FROM tracks WHERE id = ?')
    .get(id) as { year: number | null; original_year: number | null; original_year_source: string | null } | undefined;
  if (!row) return false;
  if (row.original_year != null && row.original_year_source !== 'album-tag') return false;
  if (row.original_year_source != null && row.original_year_source !== 'album-tag') return false;
  if (!releaseGroupYearApplies({ firstYear: answer.firstYear, taggedYear: row.year })) return false;
  return setReleaseGroupOriginalYear(id, answer.firstYear);
}

// Store a release group's first year on a track, as the album-level lookup's
// answer. A manual or per-track lookup answer is never overwritten; an album
// tag's year is, since the release group is a real lookup.
export function setReleaseGroupOriginalYear(id: string, year: number): boolean {
  const eraBefore = storedEra(id);
  const res = requireDb()
    .prepare(
      `UPDATE tracks SET
         original_year            = ?,
         original_year_source     = ?,
         original_year_checked_at = ?
       WHERE id = ?
         AND (original_year IS NULL OR original_year_source = 'album-tag')
         AND (original_year_source IS NULL OR original_year_source = 'album-tag')`,
    )
    .run(year, RELEASE_GROUP_YEAR_SOURCE, new Date().toISOString(), id);
  if (!res.changes) return false;
  markTextVectorDirtyIfEraChanged(id, eraBefore);
  syncTrackFacets(id, { fresh: ['year'], source: RELEASE_GROUP_YEAR_SOURCE });
  return true;
}

// The one writer of a year lookup's outcome (original-year-policy.ts). A found /
// not-found answer is stamped on the track. An error adds a failed attempt to
// the year facet row, which spaces the next automatic retry; when it was a
// not-found being asked again, that old answer is withdrawn too (its stamp
// cleared), so the track is retried on the schedule instead of falling back
// into a "not found" the failed question never confirmed. A resolved or manual
// year is never touched (a manual override always carries its year).
export function recordOriginalYearOutcome(id: string, outcome: OriginalYearOutcome): void {
  requireDb().transaction(() => {
    if (outcome.kind === 'error') {
      requireDb()
        .prepare(
          `UPDATE tracks SET original_year_checked_at = NULL
            WHERE id = ? AND original_year IS NULL`,
        )
        .run(id);
      const source = outcome.source ?? 'musicbrainz';
      syncTrackFacets(id, { yearFailed: outcome.reason, source });
      // The failed row names the host that failed this time; a re-derive keeps
      // a row's earlier source, so it is set here rather than through the sync.
      requireDb()
        .prepare(`UPDATE track_facet_status SET source = ? WHERE track_id = ? AND facet = 'year' AND status = 'failed'`)
        .run(source, id);
      return;
    }
    setOriginalYear(id, outcome.kind === 'found' ? outcome.year : null, outcome.source ?? 'musicbrainz');
  })();
}

/** Ids of every track whose album has one of these kinds (Library → Era), for
 *  a show's excludedAlbumKinds. It runs once per pick, beside the
 *  excluded-playlist fetch it joins, so it reads idx_tracks_album_kind
 *  (stats.ts), never the wide rows. */
export function albumKindTrackIds(kinds: readonly string[]): Set<string> {
  if (!kinds.length) return new Set();
  const rows = requireDb()
    .prepare(`SELECT id FROM tracks WHERE album_kind IN (${kinds.map(() => '?').join(',')})`)
    .all(...kinds) as Array<{ id: string }>;
  return new Set(rows.map(r => r.id));
}

// The operator's own original year (#1418), highest-precedence of the three
// sources. `year: null` REMOVES the override rather than pinning "unknown": the
// track re-enters the automatic pipeline. The old embedding stays in the KNN
// index marked dirty, so the next tag pass replaces its stale `Era:` line.
// A year the operator types is theirs, so it also drops any album decision's
// record on the track (era_forced_from): removing the decision later must not
// take back a year the operator set since.
export function setManualOriginalYear(id: string, year: number | null): void {
  const eraBefore = storedEra(id);
  if (year != null) {
    requireDb()
      .prepare(
        `UPDATE tracks SET
           original_year            = ?,
           original_year_source     = 'manual',
           original_year_checked_at = ?,
           era_forced_from          = NULL
         WHERE id = ?`,
      )
      .run(year, new Date().toISOString(), id);
  } else {
    // Clearing removes an operator override or an album release-group answer
    // (#2402) the operator is undoing; a per-track lookup, album-tag or other
    // source is a resolution, not an override. The album lookup row becomes a
    // dismissed marker (never re-asked, never re-applied) so a later walk or
    // pass does not put the same year back.
    const row = requireDb()
      .prepare('SELECT album_mbid, album_release_group_id, original_year_source FROM tracks WHERE id = ?')
      .get(id) as { album_mbid: string | null; album_release_group_id: string | null; original_year_source: string | null } | undefined;
    if (!row) return;
    const clearable = row.original_year_source === 'manual' || row.original_year_source === 'musicbrainz-release-group';
    if (!clearable) return;
    const rg = String(row.album_release_group_id ?? '').trim();
    const rel = String(row.album_mbid ?? '').trim();
    const keys = [
      ...(rg ? [`rg:${rg}`] : []),
      ...(rel ? [`rel:${rel}`] : []),
    ];
    requireDb().transaction(() => {
      requireDb()
        .prepare(
          `UPDATE tracks SET
             original_year            = NULL,
             original_year_source     = NULL,
             original_year_checked_at = NULL,
             era_forced_from          = NULL
           WHERE id = ? AND original_year_source IN ('manual', 'musicbrainz-release-group')`,
        )
        .run(id);
      if (row.original_year_source === 'musicbrainz-release-group' && keys.length) {
        const dismiss = requireDb().prepare(
          `INSERT INTO album_year_lookup (album_key, checked_at, first_year, compilation)
           VALUES (?, ?, NULL, 1)
           ON CONFLICT(album_key) DO UPDATE SET checked_at = excluded.checked_at, first_year = NULL, compilation = 1`,
        );
        const at = new Date().toISOString();
        for (const key of keys) dismiss.run(key, at);
      }
    })();
  }
  markTextVectorDirtyIfEraChanged(id, eraBefore);
  syncTrackFacets(id);
}

// An album decision (Library → Era, music/era-review.ts) moves a track's
// stored verdict at once, without a walk. The text vector and the year facet
// follow it as they follow any era write: the vector is marked only where its
// `Era:` line really moves (markTextVectorDirtyIfEraChanged, which also leaves
// a track with no vector alone), never by a second copy of that rule.
export function setStoredEraVerdict(id: string, untrusted: boolean, { markVector = true }: EraWriteOpts = {}): void {
  const eraBefore = storedEra(id);
  requireDb().prepare(`UPDATE tracks SET era_untrusted = ? WHERE id = ?`).run(untrusted ? 1 : 0, id);
  if (markVector) markTextVectorDirtyIfEraChanged(id, eraBefore);
  syncTrackFacets(id);
}

// An album's one-year decision (Library → Era, music/era-review.ts) is the
// only writer of these two. It writes its year as the track's MANUAL original
// year, so no lookup or walk overwrites it, and records in era_forced_from what
// the track held before: its year, source and checked stamp, and a failed
// lookup's history (the year facet row's attempts, reason and time, a stored
// fact no tracks column holds), as JSON. Removing the decision puts exactly
// that back, so a looked-up year (MusicBrainz, Discogs), a settled "not
// found", an album-tag year or a failed lookup waiting out its retry delay
// returns as it was, and a track that had nothing is due for a lookup again.
//
// A year the operator typed (manual, with no record) is never the decision's:
// it is skipped, and keeps reading as its own year while the decision stands.
// A track whose own year already equals the decision's is written all the same
// (its record holds that year), so removing the decision gives it back.
//
// The record names the album whose decision wrote it (`albumKey`, the
// era-review.albumEraKey it was written under), so a track that has since left
// that album can be told apart from one still on it (#2319): the walk restores
// a track that left for an album with no year decision
// (era-review.applyWalkForcedYear). A track that reaches another album's year
// decision keeps its first record, which still holds its own year, and the
// record now names that album. A record written before the key was stored has
// none, and is left as it is.
// Returns whether the track's year was written.
interface YearFailureRecord { attempts: number; reason: string | null; at: string; source: string | null; version: number }
interface ForcedFromRecord {
  year: number | null;
  source: string | null;
  checkedAt: string | null;
  yearFailure: YearFailureRecord | null;
  /** The album key of the decision that holds the track; absent on a record
   *  written before #2319. */
  albumKey?: string;
}

export function setDecisionOriginalYear(id: string, year: number, albumKey: string, { markVector = true }: EraWriteOpts = {}): boolean {
  const d = requireDb();
  const eraBefore = storedEra(id);
  const own = d
    .prepare(`SELECT original_year AS y, original_year_source AS s, original_year_checked_at AS c, era_forced_from AS f FROM tracks WHERE id = ?`)
    .get(id) as { y: number | null; s: string | null; c: string | null; f: string | null } | undefined;
  if (!own) return false;
  const now = new Date().toISOString();
  if (own.f != null) {
    // The decision's already: keep the record (it holds the track's own year)
    // and let it name this album.
    rekeyForcedFrom(id, own.f, albumKey);
    if (own.y === year) return false;
    d.prepare(
      `UPDATE tracks SET original_year = ?, original_year_source = 'manual', original_year_checked_at = ? WHERE id = ?`,
    ).run(year, now, id);
  } else {
    if (own.s === 'manual') return false;
    const failed = d
      .prepare(`SELECT attempts, reason, at, source, version FROM track_facet_status WHERE track_id = ? AND facet = 'year' AND status = 'failed'`)
      .get(id) as YearFailureRecord | undefined;
    const record: ForcedFromRecord = {
      year: own.y, source: own.s, checkedAt: own.c,
      yearFailure: failed && failed.attempts > 0 ? { ...failed } : null,
      albumKey,
    };
    d.prepare(
      `UPDATE tracks SET
         era_forced_from          = ?,
         original_year            = ?,
         original_year_source     = 'manual',
         original_year_checked_at = ?
       WHERE id = ?`,
    ).run(JSON.stringify(record), year, now, id);
  }
  if (markVector) markTextVectorDirtyIfEraChanged(id, eraBefore);
  syncTrackFacets(id);
  return true;
}

// Point a keyed record at another album. A record with no key (written before
// #2319) or one that cannot be read is left exactly as stored.
function rekeyForcedFrom(id: string, raw: string, albumKey: string): void {
  const rec = readForcedFrom(raw);
  if (!rec || rec.albumKey === undefined || rec.albumKey === albumKey) return;
  requireDb().prepare(`UPDATE tracks SET era_forced_from = ? WHERE id = ?`).run(JSON.stringify({ ...rec, albumKey }), id);
}

/** Which album a track's decision record names (`heldBy`), beside the album
 *  key its row holds now (`current`, ERA_ALBUM_KEY_SQL: what a decision's
 *  removal looks the track up by). `heldBy` is null when the track holds no
 *  record, the record has no key (written before #2319), or it cannot be read;
 *  the whole answer is null for an unknown id. */
export function decisionRecordKeys(id: string): { heldBy: string | null; current: string } | null {
  const row = requireDb()
    .prepare(`SELECT era_forced_from AS f, ${ERA_ALBUM_KEY_SQL} AS k FROM tracks WHERE id = ?`)
    .get(id) as { f: string | null; k: string } | undefined;
  if (!row) return null;
  return { heldBy: readForcedFrom(row.f)?.albumKey ?? null, current: row.k };
}

// era_forced_from as stored, or null when it cannot be read as one (a
// hand-edited or corrupt value): the restore then leaves the track alone.
function readForcedFrom(raw: string | null): ForcedFromRecord | null {
  if (raw == null) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const str = (x: unknown) => (x == null ? null : typeof x === 'string' ? x : undefined);
  const year = r.year == null ? null : Number.isInteger(r.year) ? (r.year as number) : undefined;
  const source = str(r.source);
  const checkedAt = str(r.checkedAt);
  if (year === undefined || source === undefined || checkedAt === undefined) return null;
  const f = r.yearFailure as Record<string, unknown> | null | undefined;
  const yearFailure = f && typeof f === 'object' && Number.isInteger(f.attempts) && (f.attempts as number) > 0
    && typeof f.at === 'string' && Number.isInteger(f.version)
    ? { attempts: f.attempts as number, reason: str(f.reason) ?? null, at: f.at, source: str(f.source) ?? null, version: f.version as number }
    : null;
  const rec: ForcedFromRecord = { year, source, checkedAt, yearFailure };
  if (typeof r.albumKey === 'string') rec.albumKey = r.albumKey;
  return rec;
}

// Undo setDecisionOriginalYear: the track's own year, source and checked stamp
// come back from its record, with a failed lookup's history, and the record
// goes. A track the decision did not write (no record) is left alone, and so
// is one whose record cannot be read: it keeps the decision's year, which then
// reads as set by hand, and never a guessed one. Returns whether the track was
// restored.
export function restoreDecisionOriginalYear(id: string, { markVector = true }: EraWriteOpts = {}): boolean {
  const d = requireDb();
  const raw = (d.prepare(`SELECT era_forced_from AS f FROM tracks WHERE id = ?`).get(id) as { f: string | null } | undefined)?.f ?? null;
  if (raw == null) return false;
  const rec = readForcedFrom(raw);
  if (!rec) {
    console.warn(`[library-db] track ${id}: unreadable era_forced_from, the album decision's year is kept`);
    d.prepare(`UPDATE tracks SET era_forced_from = NULL WHERE id = ?`).run(id);
    return false;
  }
  const eraBefore = storedEra(id);
  d.prepare(
    `UPDATE tracks SET
       original_year            = ?,
       original_year_source     = ?,
       original_year_checked_at = ?,
       era_forced_from          = NULL
     WHERE id = ?`,
  ).run(rec.year, rec.source, rec.checkedAt, id);
  // The failed lookup's row, as it stood: the re-derive below carries a stored
  // failure (facets.yearFailureFor), and drops it if the columns now answer.
  if (rec.yearFailure) {
    const f = rec.yearFailure;
    d.prepare(
      `INSERT INTO track_facet_status (track_id, facet, version, status, reason, attempts, source, at, unmeasurable_reason)
       VALUES (?, 'year', ?, 'failed', ?, ?, ?, ?, NULL)
       ON CONFLICT(track_id, facet) DO UPDATE SET
         version = excluded.version, status = excluded.status, reason = excluded.reason,
         attempts = excluded.attempts, source = excluded.source, at = excluded.at,
         unmeasurable_reason = NULL`,
    ).run(id, f.version, f.reason, f.attempts, f.source, f.at);
  }
  if (markVector) markTextVectorDirtyIfEraChanged(id, eraBefore);
  syncTrackFacets(id);
  return true;
}

// The stamp describes the stored list, so a write that replaces the list clears
// it and the row is owed a lookup again: with the opt-in off, a re-enrich puts
// the artist-only list back, and turning it on later has to see that. A station
// that never turned it on has no stamps, so this changes nothing there.
export function upsertTrackEnrichment(id: string, enrich: TrackEnrichment): void {
  const lastfmTags = enrich.lastfmTags ? JSON.stringify(enrich.lastfmTags) : null;
  requireDb()
    .prepare(
      `UPDATE tracks SET
         lastfm_track_tags_at = CASE WHEN lastfm_tags IS ? THEN lastfm_track_tags_at END,
         lastfm_tags = ?, lyric_excerpt = ?, enriched_at = ?
       WHERE id = ?`,
    )
    .run(
      lastfmTags,
      lastfmTags,
      enrich.lyricExcerpt ?? null,
      new Date().toISOString(),
      id,
    );
}

// Tracks still owed a track.getTopTags lookup. Not scoped to the tagger's
// untagged/enriched sets, for the same reason as idsNeedingOriginalYear. A row
// with no artist or title can't be asked about, so it is never owed.
export function idsNeedingLastfmTrackTags(): string[] {
  return (
    requireDb()
      .prepare(
        `SELECT id FROM tracks
          WHERE lastfm_track_tags_at IS NULL
            AND TRIM(COALESCE(artist, '')) <> ''
            AND TRIM(COALESCE(title, '')) <> ''`,
      )
      .all() as Array<{ id: string }>
  ).map((r) => r.id);
}

// The one write of a track-aware Last.fm list, shared by the bulk pass and the
// retag route. A genuine answer stamps the row, hit or miss, and replaces the
// list if it has tags on it: one with none says nothing about a list that may
// have come from Navidrome. A row's first answer also keeps what the row already
// held (keepStoredTags): only a row that has been answered holds its own old
// tags, which are the ones to let go of. Anything else stamps nothing and never
// costs a row the list it has, so an outage leaves the library as it found it; a
// row with no list takes what did come back, so a new track isn't embedded bare.
// Only a real
// change touches the list or dirties the vector: `lastfm_tags` is in the search
// keys' trigger, and the embed text is built from this exact order. Returns the
// stored list.
export function recordLastfmTrackTags(
  id: string,
  lookup: { tags: string[]; answered: boolean },
): string[] | null {
  const d = requireDb();
  const row = d.prepare(`SELECT lastfm_tags, lastfm_track_tags_at FROM tracks WHERE id = ?`).get(id) as
    | Pick<TrackRow, 'lastfm_tags' | 'lastfm_track_tags_at'>
    | undefined;
  if (!row) return null;
  const stored = row.lastfm_tags ? safeParseArray(row.lastfm_tags) : [];
  const replaces = lookup.answered && lookup.tags.length > 0;
  const next = replaces && !row.lastfm_track_tags_at
    ? keepStoredTags(lookup.tags, stored)
    : replaces || stored.length === 0 ? lookup.tags : stored;
  if (JSON.stringify(next) !== JSON.stringify(stored)) {
    d.prepare(`UPDATE tracks SET lastfm_tags = ? WHERE id = ?`)
      .run(next.length ? JSON.stringify(next) : null, id);
    markTextVectorDirty(id);
  }
  if (lookup.answered) {
    d.prepare(`UPDATE tracks SET lastfm_track_tags_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
  }
  return next.length ? next : null;
}

// Every row with an album, as the Discogs album pass groups them
// (tag-library/discogs-tags-pass.ts): who, which album, whether the row is
// enriched already or owed a Discogs answer, and what it holds from Discogs.
// One narrow read for the whole pass.
export interface DiscogsAlbumRow {
  id: string;
  title: string | null;
  artist: string | null;
  albumArtist: string | null;
  album: string | null;
  // Navidrome's compilation flag (NULL = not walked: false here).
  isCompilation: boolean;
  // When the enrich step last fetched its details (null = never): the Discogs
  // pass's automatic scope is the run's tracks not enriched yet
  // (enrich-scope.enrichOwed).
  enrichedAt: string | null;
  // An earlier run took it into its Discogs scope and got no answer yet.
  discogsDue: boolean;
  discogsTags: string[] | null;
  discogsRef: string | null;
  discogsTagsAt: string | null;
  // Which search gave the stored answer (null: stamped before it was stored).
  discogsVia: DiscogsVia | null;
}
export function discogsAlbumRows(): DiscogsAlbumRow[] {
  return (
    requireDb()
      .prepare(
        `SELECT id, title, artist, album_artist, album, is_compilation, enriched_at, discogs_due, discogs_tags, discogs_ref, discogs_tags_at, discogs_via FROM tracks
          WHERE TRIM(COALESCE(album, '')) <> ''`,
      )
      .all() as Array<Record<string, any>>
  ).map((r) => ({
    id: r.id,
    title: r.title ?? null,
    artist: r.artist ?? null,
    albumArtist: r.album_artist ?? null,
    album: r.album ?? null,
    isCompilation: r.is_compilation === 1,
    enrichedAt: r.enriched_at ?? null,
    discogsDue: r.discogs_due === 1,
    discogsTags: r.discogs_tags ? safeParseArray(r.discogs_tags) : null,
    discogsRef: r.discogs_ref ?? null,
    discogsTagsAt: r.discogs_tags_at ?? null,
    discogsVia: r.discogs_via === 'album' || r.discogs_via === 'track' ? r.discogs_via : null,
  }));
}

// The one write of a Discogs answer, for the tracks of the album the pass
// asked about: the list (null for none), the record that answered (null on a
// miss), which search answered (`via`) and the stamp, which settles the row's due mark. Only an answer reaches here, a match or a settled miss; a
// failure writes nothing, so the album stays owed. The text vector is never
// marked dirty: the embed text leaves Discogs tags out
// (embeddings.formatTrackText), so a new list changes no vector. Returns how
// many rows' lists changed.
export function recordDiscogsTags(
  ids: readonly string[],
  answer: { tags: string[]; ref: string | null; via: DiscogsVia },
): number {
  const d = requireDb();
  const read = d.prepare(`SELECT discogs_tags FROM tracks WHERE id = ?`);
  const write = d.prepare(`UPDATE tracks SET discogs_tags = ?, discogs_ref = ?, discogs_tags_at = ?, discogs_via = ?, discogs_due = NULL WHERE id = ?`);
  const list = answer.tags.length ? JSON.stringify(answer.tags) : null;
  const at = new Date().toISOString();
  let changed = 0;
  d.transaction(() => {
    for (const id of ids) {
      const row = read.get(id) as { discogs_tags: string | null } | undefined;
      if (!row) continue;
      const before = row.discogs_tags ? safeParseArray(row.discogs_tags) : [];
      write.run(list, answer.ref, at, answer.via, id);
      if (JSON.stringify(before) !== JSON.stringify(answer.tags)) changed += 1;
    }
  })();
  return changed;
}

// Marks tracks a run took into its Discogs scope before anything is asked, so
// a failure, an early end or --limit leaves them owed to the next run (and
// only them: a track no run took in is never owed automatically).
export function markDiscogsDue(ids: readonly string[]): void {
  if (!ids.length) return;
  const d = requireDb();
  const mark = d.prepare(`UPDATE tracks SET discogs_due = 1 WHERE id = ? AND discogs_due IS NOT 1`);
  d.transaction(() => {
    for (const id of ids) mark.run(id);
  })();
}

export function upsertTrackTags(id: string, tags: TagWrite): void {
  requireDb()
    .prepare(
      `UPDATE tracks SET
        moods          = ?,
        energy         = ?,
        source         = ?,
        confidence     = ?,
        tagger_version = ?,
        prompt_hash    = ?,
        model          = ?,
        tagged_at      = ?,
        untaggable_key = NULL,
        tagged_measured = ?
      WHERE id = ?`,
    )
    .run(
      JSON.stringify(tags.moods),
      tags.energy,
      tags.source,
      tags.confidence ?? null,
      TAGGER_VERSION,
      tags.promptHash ?? null,
      tags.model ?? null,
      new Date().toISOString(),
      tags.taggedMeasured == null ? null : Number(tags.taggedMeasured),
      id,
    );
}

// Back to the untagged pool. NULL every tag column rather than writing
// moods='[]', so source/tagged_at don't go stale on an untagged row. The
// untaggable marker goes too: an operator's clear asks for a fresh answer.
export function clearTrackTags(id: string): void {
  markTrackUntaggable(id, null);
}

// The LLM had no mood for this track (#2283). The row stays untagged, like
// clearTrackTags, and `key` records what was asked (music/tag-library/tag-input.ts)
// so the next run does not ask the same thing again. null clears it.
export function markTrackUntaggable(id: string, key: string | null): void {
  requireDb()
    .prepare(
      `UPDATE tracks SET
        moods          = NULL,
        energy         = NULL,
        source         = NULL,
        confidence     = NULL,
        tagger_version = NULL,
        prompt_hash    = NULL,
        model          = NULL,
        tagged_at      = NULL,
        untaggable_key = ?,
        tagged_measured = NULL
      WHERE id = ?`,
    )
    .run(key, id);
}

interface TrackAnalysisWrite {
  preserveTempo?: boolean;
  trackBpm?: number | null;
  bpm?: number | null;
  musicalKey?: string | null;
  introMs?: number | null;
  confidence?: number | null;
  loudnessLufs?: number | null;
  peakDb?: number | null;
  sections?: TrackSection[] | null;
  // [] means measured with no vocal spans; isInstrumental owns classification.
  // null/undefined means not computed. Only a non-null array is written,
  // so a vocal-off pass leaves the column be.
  vocalRanges?: TrackSection[] | null;
  pace?: TrackPaceSpan[] | null;
  beats?: number[] | null;
  bars?: number[] | null;
  gridProvenance?: BeatGridProvenance | null;
  keyRanges?: TrackKeyRange[] | null;
  // null keeps the existing value (COALESCE): a pass that couldn't reach the
  // tail must not wipe a complete pass's measurement.
  outro?: TrackOutro | null;
  // A new outro without vocalRanges (vocals off, or a tail separation that
  // failed) keeps the outro's separate vocal measurement, just as COALESCE
  // keeps the head vocal ranges. The flat analysis always sets it (#2318).
  preserveTailVocal?: boolean;
  // Edge dead air (ms). The head is measurable on every pass and overwrites;
  // the tail follows the outro's COALESCE rule.
  leadSilenceMs?: number | null;
  tailSilenceMs?: number | null;
  tailStartMs?: number | null;
  // 2 = the analyzer placed the tail window from the stored edges, 3 = placed
  // with the loudness curve (facets.placedTailVersion); it then replaces
  // whatever tail is stored and is stamped as given. Absent = the end-of-file
  // window, which never replaces a placed tail.
  tailVersion?: number | null;
  // Where the audio came from — recorded on the facet rows this write
  // measures, and how an unmeasured tail is explained. Omitted = 'unknown'.
  source?: FacetSource;
}

// Tail vocal ranges describe one window. THE same-window rule, for every path
// that carries them onto a new outro or merges them into the stored one: the
// stored tail and the new evidence must both sit on the window that ends where
// the music stops (placed, or an end-of-file window the edges show ended there:
// facets.ts tailEndsAtMusic) or both on the file's last seconds.
function sameTailWindow(storedEndsAtMusic: boolean, newEndsAtMusic: boolean): boolean {
  return storedEndsAtMusic === newEndsAtMusic;
}

// Does new tail evidence (stamped `newStamp`: PLACED_TAIL_STAMP for a placed
// answer, null for an end-of-file one) sit on the stored tail's window? Both
// sides are judged on the same edges: this write's own when it measured them,
// else the stored ones. A placed tail those edges moved off the music's end
// (placedTailMovedBy) reads as the re-plan stamps it, 1: on neither window.
// `storedIsThisAnswer`: the stored tail was written by this same answer, so it
// was placed from these edges (its edge columns are not written yet).
function onStoredTailWindow(
  id: string, newStamp: number | null, newEdges?: { tailMs: number; durationMs: number } | null, storedIsThisAnswer = false,
): boolean {
  const row = requireDb().prepare(
    `SELECT tail_version, decoded_duration_ms IS NOT NULL AS has_edges, edge_tail_ms, decoded_duration_ms
       FROM tracks WHERE id = ?`,
  ).get(id) as { tail_version: number | null; has_edges: number; edge_tail_ms: number | null; decoded_duration_ms: number | null } | undefined;
  const measured = newEdges && Number.isFinite(newEdges.tailMs)
    ? { edge_tail_ms: Math.max(0, Math.round(newEdges.tailMs)), decoded_duration_ms: finite(newEdges.durationMs) != null ? Math.max(0, Math.round(newEdges.durationMs)) : null }
    : null;
  const edges = measured
    ? { has_edges: 1, edge_tail_ms: measured.edge_tail_ms }
    : { has_edges: row?.has_edges ?? 0, edge_tail_ms: row?.edge_tail_ms ?? null };
  const storedStamp = row && measured && !storedIsThisAnswer && placedTailMovedBy(row, measured) ? 1 : row?.tail_version;
  return sameTailWindow(tailEndsAtMusic(storedStamp, edges), tailEndsAtMusic(newStamp, edges));
}

// The stored outro's tail vocal ranges exactly as stored (SQL_TAIL_VOCAL_RANGES,
// the instrumental verdict's own read), bad spans included: the parsed outro
// drops a malformed span, which the verdict counts as singing.
function storedTailVocalRanges(id: string): unknown[] | null {
  const row = requireDb().prepare(`SELECT ${SQL_TAIL_VOCAL_RANGES} AS v FROM tracks WHERE id = ?`).get(id) as
    { v: string | null } | undefined;
  if (row?.v == null) return null;
  try {
    const v: unknown = JSON.parse(row.v);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// A new outro measured without tail vocals keeps the stored ones, so a write
// that did not listen for singing never moves the instrumental verdict toward
// instrumental ("the tail can only move a verdict toward vocal",
// lyric-vocal.ts). A tail measured with its vocals (outro.vocalRanges set)
// replaces them.
//   - Same window (sameTailWindow): carried as they are, `[]` included.
//   - Another window (a tail newly placed from the edges, or one moved back to
//     the file's end): only singing is carried. Its spans are absolute file
//     times, so they stay true of the file, and every reader takes them that
//     way: isInstrumental sums them, and mix.vocalTailFor asks whether one
//     reaches the wind-down, which a span from the later end-of-file window
//     does whenever the placed wind-down starts before it. An instrumental
//     reading (`[]`) of another window proves nothing about this one, and
//     carried it would read as a measured unsung ending: it is left out, the
//     vocal row turns head-only, and with vocal detection on the vocal
//     backfill measures this window. Leaving it out cannot move the verdict:
//     an empty tail and an absent one read the same in isInstrumental.
function preserveTailVocal(
  id: string, outro: TrackOutro, newStamp: number | null, newEdges?: { tailMs: number; durationMs: number } | null,
): TrackOutro {
  if (outro.vocalRanges != null) return outro;
  const prior = storedTailVocalRanges(id);
  if (prior == null) return outro;
  if (prior.length === 0 && !onStoredTailWindow(id, newStamp, newEdges)) return outro;
  return { ...outro, vocalRanges: prior as TrackOutro['vocalRanges'] };
}

// Stamps ANALYSIS_VERSION so resumable runs skip analysed rows and a bump
// re-targets stale ones. UPDATE on an existing meta row.
export function upsertTrackAnalysis(id: string, a: TrackAnalysisWrite): void {
  const d = requireDb();
  d.transaction(() => {
  const wholeFileLoudness = hasWholeFileLoudness(id);
  // `placedAnswer`: the analyzer used the placement, so even a tail it could
  // not measure is a settled answer (tailUnplaced below). `placed`: the v2
  // stamp, only with a tail measured on that window. Stamped over the stored
  // columns that a null outro keeps (COALESCE below), it would call an
  // end-of-file tail placed, and it would never be planned again.
  const placedAnswer = isPlacedTailStamp(finite(a.tailVersion) ?? null);
  const tailMeasured = a.outro != null || finite(a.tailSilenceMs) != null;
  const placed = placedAnswer && tailMeasured ? 1 : 0;
  let outro = a.outro;
  let carriedTailVocal = false;
  if (a.preserveTailVocal && outro) {
    const kept = preserveTailVocal(id, outro, placed === 1 ? PLACED_TAIL_STAMP : null);
    carriedTailVocal = kept !== outro;
    outro = kept;
  }
  d
    .prepare(
      `UPDATE tracks SET
        ${a.preserveTempo ? '' : 'bpm = COALESCE(?, ?, track_bpm, ?), track_bpm = COALESCE(?, track_bpm), head_bpm = ?,'}
        musical_key         = ?,
        intro_ms            = ?,
        analysis_confidence = ?,
        -- A whole-file loudness figure outranks the analysis window's: a head
        -- analysis never overwrites it, and a window figure written in its
        -- place carries none of its extras.
        loudness_lufs       = CASE WHEN ${SQL_WHOLE_FILE_LOUDNESS} THEN loudness_lufs ELSE ? END,
        peak_db             = CASE WHEN ${SQL_WHOLE_FILE_LOUDNESS} THEN peak_db ELSE ? END,
        ${KEEP_WHOLE_FILE_EXTRAS},
        structure_json      = ?,
        pace_json           = ?,
        beats_json          = ?,
        bars_json           = ?,
        grid_provenance_json = ?,
        key_ranges_json     = ?,
        lead_silence_ms     = ?,
        -- COALESCE: vocal activity is gated separately (ANALYZE_VOCAL_ACTIVITY),
        -- so a plain bpm/key pass passes null and must not wipe this.
        vocal_ranges_json   = COALESCE(?, vocal_ranges_json),
        -- Outro: only computable off a COMPLETE file, so a capped-download pass
        -- passes null and keeps what's there. The two tail columns ride the
        -- outro decode and share the rule. A tail placed from the edges
        -- (the raw stamp, SQL_PLACED_TAIL_STAMP) outranks an end-of-file
        -- window: kept, unless this answer was placed too (then it replaces
        -- it). A NULL stamp the tolerance covers is end-of-file columns, so an
        -- end-of-file answer still replaces it.
        tail_bpm            = CASE WHEN (${SQL_PLACED_TAIL_STAMP} AND ? = 0) OR ? = 0 THEN tail_bpm END,
        outro_json          = CASE WHEN ${SQL_PLACED_TAIL_STAMP} AND ? = 0 THEN outro_json ELSE COALESCE(?, outro_json) END,
        tail_silence_ms     = CASE WHEN ${SQL_PLACED_TAIL_STAMP} AND ? = 0 THEN tail_silence_ms ELSE COALESCE(?, tail_silence_ms) END,
        tail_start_ms       = CASE WHEN ${SQL_PLACED_TAIL_STAMP} AND ? = 0 THEN tail_start_ms ELSE COALESCE(?, tail_start_ms) END,
        -- An end-of-file outro written over a tail marked for re-planning (1)
        -- is the end-of-file window again: back to NULL.
        tail_version        = CASE WHEN ? = 1 THEN ?
                                   WHEN NOT ${SQL_PLACED_TAIL_STAMP} AND ? IS NOT NULL THEN NULL
                                   ELSE tail_version END,
        -- Success wipes the failure history: analyze_fail_count counts
        -- CONSECUTIVE failures.
        analyze_error       = NULL,
        analyze_failed_at   = NULL,
        analyze_fail_count  = NULL,
        analysis_version    = ?
      WHERE id = ?`,
    )
    .run(
      ...(a.preserveTempo ? [] : tempoBindings(id, a)),
      a.musicalKey ?? null,
      Number.isFinite(a.introMs as number) ? Math.round(a.introMs as number) : null,
      Number.isFinite(a.confidence as number) ? (a.confidence as number) : null,
      Number.isFinite(a.loudnessLufs as number) ? (a.loudnessLufs as number) : null,
      Number.isFinite(a.peakDb as number) ? (a.peakDb as number) : null,
      a.sections && a.sections.length ? JSON.stringify(a.sections) : null,
      a.pace && a.pace.length ? JSON.stringify(a.pace) : null,
      a.beats && a.beats.length ? JSON.stringify(a.beats) : null,
      a.bars && a.bars.length ? JSON.stringify(a.bars) : null,
      gridProvenanceJson(a.gridProvenance),
      a.keyRanges && a.keyRanges.length ? JSON.stringify(a.keyRanges) : null,
      Number.isFinite(a.leadSilenceMs as number) ? Math.max(0, Math.round(a.leadSilenceMs as number)) : null,
      a.vocalRanges != null ? JSON.stringify(a.vocalRanges) : null,
      placed, outro != null ? 1 : 0,
      placed, outro != null ? JSON.stringify(outro) : null,
      placed, Number.isFinite(a.tailSilenceMs as number) ? Math.max(0, Math.round(a.tailSilenceMs as number)) : null,
      placed, Number.isFinite(a.tailStartMs as number) ? Math.max(0, Math.round(a.tailStartMs as number)) : null,
      placed, placed ? Math.round(a.tailVersion as number) : null, outro != null ? 1 : null,
      ANALYSIS_VERSION,
      id,
    );
  if (outro && !a.preserveTempo) alignMeasuredEdges(id, a, outro, placed === 1);
  restoreReviewedEdges(id, true, !!outro);
  // Mirror into track_facet_status in the same transaction. Only what this
  // pass actually measured is "fresh"; a tail/vocal kept by COALESCE keeps the
  // version it was measured at. Every analysis pass decodes for the tail, so a
  // tail it could not measure is still an answer at the current version
  // (`tried`), while a tail kept from an earlier pass is not re-promoted.
  const fresh: Facet[] = ['head'];
  // The window loudness only counts as measured where it was written.
  if (!wholeFileLoudness) fresh.push('loudness');
  if (a.outro != null || Number.isFinite(a.tailSilenceMs as number)) fresh.push('tail');
  if (a.vocalRanges != null && !carriedTailVocal) fresh.push('vocal');
  syncTrackFacets(id, {
    fresh,
    tried: ['tail'],
    source: a.source ?? 'unknown',
    tailReason: a.source === 'capped' ? 'capped-download' : undefined,
    tailUnplaced: !placedAnswer,
  });
  markTextVectorDirtyIfSoundChanged(id, ['measured']);
  })();
}

// Whether this track's loudness figures come from the whole file (loudness
// v2), which nothing measuring less may overwrite (facets.ts, the one rule).
function hasWholeFileLoudness(id: string): boolean {
  const row = requireDb()
    .prepare<[string], { v: number }>(`SELECT ${SQL_WHOLE_FILE_LOUDNESS} AS v FROM tracks WHERE id = ?`)
    .get(id);
  return row?.v === 1;
}

// SET clauses for the columns only a whole-file figure carries: kept where the
// row's figure is the whole-file one, else NULL; or NULL outright.
const KEEP_WHOLE_FILE_EXTRAS = WHOLE_FILE_LOUDNESS_EXTRAS
  .map((c) => `${c} = CASE WHEN ${SQL_WHOLE_FILE_LOUDNESS} THEN ${c} END`).join(', ');
const CLEAR_WHOLE_FILE_EXTRAS = WHOLE_FILE_LOUDNESS_EXTRAS.map((c) => `${c} = NULL`).join(', ');

// One facet-protocol answer, already mapped to column values. A key is
// present for each facet the backend measured (ok) or proved unmeasurable;
// facets that came back unavailable are simply absent (nothing to record).
export interface FacetWrite {
  head?: {
    trackBpm?: number | null;
    bpm: number | null;
    musicalKey: string | null;
    introMs: number | null;
    confidence: number | null;
    sections: TrackSection[] | null;
    pace: TrackPaceSpan[] | null;
    beats: number[] | null;
    bars: number[] | null;
    gridProvenance?: BeatGridProvenance | null;
    keyRanges: TrackKeyRange[] | null;
    leadSilenceMs: number | null;
  };
  // `version` 2 = measured over the whole file (with sample peak + LRA); absent
  // = an older analyzer's window figure, which never replaces a v2 one.
  loudness?: {
    loudnessLufs: number | null;
    peakDb: number | null;
    samplePeakDb?: number | null;
    loudnessRangeLu?: number | null;
    version?: number | null;
    // The same pass's short-term curve (whole-loudness-curve.ts); a v2 figure
    // stored without one stays one version below (facets.ts, `no-curve`)...
    curve?: WholeLoudnessCurve | null;
    // ...unless the analyzer ran and had none to give: stored as the
    // unavailable marker, which settles it (unavailableCurveJson).
    curveUnavailable?: string | null;
    // The same pass's 25 ms levels, and why it had none, by the same rule
    // (facets.ts `no-fine`, fine-levels.ts).
    fineLevels?: FineLevels | null;
    fineLevelsUnavailable?: string | null;
  } | { unmeasurable: string };
  // `version` 2 = the analyzer placed the window from the stored edges (3 with
  // the loudness curve, facets.placedTailVersion); absent = the end-of-file
  // window (an older analyzer, or no edges to place it).
  tail?: { outro: TrackOutro | null; tailSilenceMs: number | null; tailStartMs: number | null; version?: number | null }
    | { unmeasurable: string };
  clap?: number[];
  // `tailWindow` = where `tailVocalRanges` were measured: 'placed' (the
  // analyzer's tail_window "edges"), 'end' (the file's last seconds; also an
  // older analyzer, which says nothing) or 'stored' (read off the stored or
  // new outro itself: the lyric path).
  vocal?: { vocalRanges: TrackSection[]; tailVocalRanges: TrackSection[] | null; tailWindow?: 'placed' | 'end' | 'stored' };
  // Silence at both ends (absolute floor) and the decoded length, ms.
  edges?: { leadMs: number; tailMs: number; durationMs: number };
  unmeasurable?: Partial<Record<Facet, string>>;
  // Set when any requested facet failed: counts one failed attempt for the
  // track, exactly like a failed flat analysis. Absent = every facet answered,
  // which clears the failure history like a flat success.
  failed?: string;
  source: FacetSource;
  // The tail was asked for without a placement (no edges stored): an
  // unmeasurable answer then stays due (deriveFacetRows).
  tailUnplaced?: boolean;
  preserveTailTempo?: boolean;
}

// A tail retaken to match the grid of `gridSha256` came back as another
// recording. Kept on the outro it left in place, so a new outro drops it and
// a new grid (another hash) makes the retake due again.
export function markTailRetakeTried(id: string, gridSha256: string): void {
  requireDb().prepare(`UPDATE tracks SET outro_json = json_set(outro_json, '$.retakeTriedFor', ?)
    WHERE id = ? AND json_valid(outro_json)`).run(gridSha256, id);
}

function gridProvenanceJson(value: unknown): string | null {
  const parsed = parseBeatGridProvenance(value);
  return parsed ? JSON.stringify(parsed) : null;
}

const finite = (v: unknown): number | null => (Number.isFinite(v as number) ? (v as number) : null);
const jsonOrNull = (v: unknown[] | null | undefined): string | null => (v && v.length ? JSON.stringify(v) : null);

// Per-facet column writes for a facet-protocol answer, plus the facet rows,
// in one transaction. Only the columns of the facets that answered are
// touched — a tail-only answer never rewrites BPM, key or loudness.
export function writeFacetResults(id: string, w: FacetWrite): void {
  const d = requireDb();
  d.transaction(() => {
    const fresh: Facet[] = [];
    const tried: Facet[] = FACETS.filter(f => w.unmeasurable?.[f] != null);
    const unmeasurable: Partial<Record<Facet, string>> = { ...w.unmeasurable };
    let carriedTailVocal = false;
    if (w.head) {
      const h = w.head;
      d.prepare(
        `UPDATE tracks SET bpm = COALESCE(?, ?, track_bpm, ?), track_bpm = COALESCE(?, track_bpm), head_bpm = ?, musical_key = ?, intro_ms = ?, analysis_confidence = ?,
           structure_json = ?, pace_json = ?, beats_json = ?, bars_json = ?, grid_provenance_json = ?, key_ranges_json = ?,
           lead_silence_ms = ?, analysis_version = ?
         WHERE id = ?`,
      ).run(
        ...tempoBindings(id, h), h.musicalKey ?? null,
        finite(h.introMs) != null ? Math.round(h.introMs as number) : null,
        finite(h.confidence),
        jsonOrNull(h.sections), jsonOrNull(h.pace), jsonOrNull(h.beats), jsonOrNull(h.bars), gridProvenanceJson(h.gridProvenance), jsonOrNull(h.keyRanges),
        finite(h.leadSilenceMs) != null ? Math.max(0, Math.round(h.leadSilenceMs as number)) : null,
        ANALYSIS_VERSION, id,
      );
      fresh.push('head');
    }
    if (w.loudness) {
      if (!('unmeasurable' in w.loudness)) {
        const l = w.loudness;
        const version = finite(l.version);
        if (isWholeFileLoudnessVersion(version)) {
          // One measurement: the four figures (with the curve and the levels) written together.
          d.prepare(
            `UPDATE tracks SET loudness_lufs = ?, peak_db = ?, sample_peak_db = ?, loudness_range_lu = ?,
               loudness_version = ?, loudness_curve_json = ?, fine_levels = ? WHERE id = ?`,
          ).run(finite(l.loudnessLufs), finite(l.peakDb), finite(l.samplePeakDb), finite(l.loudnessRangeLu),
            Math.round(version),
            l.curve ? JSON.stringify(l.curve) : l.curveUnavailable ? unavailableCurveJson(l.curveUnavailable) : null,
            l.fineLevels ? fineLevelsBlob(l.fineLevels)
              : l.fineLevelsUnavailable ? unavailableFineLevelsBlob(l.fineLevelsUnavailable) : null, id);
          fresh.push('loudness');
        } else if (!hasWholeFileLoudness(id)) {
          d.prepare(`UPDATE tracks SET loudness_lufs = ?, peak_db = ?, ${CLEAR_WHOLE_FILE_EXTRAS} WHERE id = ?`)
            .run(finite(l.loudnessLufs), finite(l.peakDb), id);
          fresh.push('loudness');
        }
      } else {
        tried.push('loudness');
        unmeasurable.loudness = w.loudness.unmeasurable;
      }
    }
    if (w.tail) {
      if ('unmeasurable' in w.tail) {
        unmeasurable.tail = w.tail.unmeasurable;
        tried.push('tail');
      } else {
        let outro = w.tail.outro;
        const tailVersion = finite(w.tail.version);
        if (outro && w.vocal?.tailVocalRanges == null) {
          const kept = preserveTailVocal(id, outro, isPlacedTailStamp(tailVersion) ? PLACED_TAIL_STAMP : null, w.edges);
          carriedTailVocal = kept !== outro;
          outro = kept;
        }
        // A fresh measurement off a proven end: overwrite, never COALESCE.
        const tempoUpdate = w.preserveTailTempo
          ? "outro_json = json_set(?, '$.bpm', json_extract(outro_json, '$.bpm'))"
          : 'tail_bpm = NULL, outro_json = ?';
        d.prepare(`UPDATE tracks SET ${tempoUpdate}, tail_silence_ms = ?, tail_start_ms = ?, tail_version = ? WHERE id = ?`).run(
          outro ? JSON.stringify(outro) : null,
          finite(w.tail.tailSilenceMs) != null ? Math.max(0, Math.round(w.tail.tailSilenceMs as number)) : null,
          finite(w.tail.tailStartMs) != null ? Math.max(0, Math.round(w.tail.tailStartMs as number)) : null,
          isPlacedTailStamp(tailVersion) ? Math.round(tailVersion) : null,
          id,
        );
        if (w.head && outro) alignMeasuredEdges(id, w.head, outro, isPlacedTailStamp(tailVersion));
        fresh.push('tail');
        if (w.tail.outro?.vocalRanges != null) {
          // Tail vocals complete a head-only row, which then counts as measured
          // now only if its head was: a head-only row measured under the current
          // vocal rule is stored one below current. An older one (#2237: a head
          // judged at the old mix floor, with shifted separation) completes but
          // keeps its older version, so it stays due for a re-measure.
          const prior = d.prepare<[string], { reason: string | null; version: number }>(
            "SELECT reason, version FROM track_facet_status WHERE track_id = ? AND facet = 'vocal'",
          ).get(id);
          if (prior?.reason === 'head-only' && prior.version >= FACET_VERSIONS.vocal - 1) fresh.push('vocal');
        }
      }
    }
    if (w.vocal) {
      d.prepare('UPDATE tracks SET vocal_ranges_json = ? WHERE id = ?').run(JSON.stringify(w.vocal.vocalRanges), id);
      // Merged only into an outro on the window they were measured on
      // (sameTailWindow): a vocal-only answer measured on the placed window,
      // over a stored end-of-file outro, would describe music the outro does
      // not hold. Left out, the vocal row stays head-only and the tail backfill
      // places the tail, which measures them again. A stored end-of-file
      // outro the edges show already ended at the music (the tolerance) is
      // the placed window's music, so they merge: otherwise its vocal row
      // stayed head-only with no tail ever due, and every vocal run
      // separated it again.
      const vocalOnStored = w.vocal.tailWindow === 'stored' ||
        onStoredTailWindow(id, w.vocal.tailWindow === 'placed' ? PLACED_TAIL_STAMP : null, w.edges, fresh.includes('tail'));
      if (w.vocal.tailVocalRanges && vocalOnStored) {
        const row = d.prepare('SELECT outro_json FROM tracks WHERE id = ?').get(id) as { outro_json: string | null } | undefined;
        if (row?.outro_json) {
          try {
            const outro = JSON.parse(row.outro_json);
            outro.vocalRanges = w.vocal.tailVocalRanges;
            d.prepare('UPDATE tracks SET outro_json = ? WHERE id = ?').run(JSON.stringify(outro), id);
          } catch { /* a corrupt outro keeps its old value */ }
        }
      }
      if (!carriedTailVocal) fresh.push('vocal');
    }
    if (w.edges) {
      const ms = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.round(v)) : null);
      const before = d.prepare('SELECT edge_tail_ms, decoded_duration_ms, tail_version FROM tracks WHERE id = ?').get(id) as
        { edge_tail_ms: number | null; decoded_duration_ms: number | null; tail_version: number | null } | undefined;
      d.prepare('UPDATE tracks SET edge_lead_ms = ?, edge_tail_ms = ?, decoded_duration_ms = ? WHERE id = ?')
        .run(ms(w.edges.leadMs), ms(w.edges.tailMs), ms(w.edges.durationMs), id);
      fresh.push('edges');
      // A tail placed for where the music stopped before: when the re-measured
      // edges move that end by more than the placement tolerance, the stored
      // tail sits on a window that no longer ends at the music, so it is due
      // again (tail_version 1, tailPlacementMoved). A tail placed in this same
      // answer was placed from these edges.
      // The raw stamp on purpose: only a tail the analyzer placed sits on a
      // window these edges can move. A NULL stamp is re-judged from the new
      // edges by tailVersionOf on its own.
      if (before && !fresh.includes('tail') &&
        placedTailMovedBy(before, { edge_tail_ms: ms(w.edges.tailMs), decoded_duration_ms: ms(w.edges.durationMs) })) {
        d.prepare('UPDATE tracks SET tail_version = 1 WHERE id = ?').run(id);
      }
    }
    if (w.head || w.tail) restoreReviewedEdges(id, !!w.head, !!w.tail);
    if (w.failed) {
      d.prepare(
        `UPDATE tracks SET analyze_error = ?, analyze_failed_at = ?,
           analyze_fail_count = COALESCE(analyze_fail_count, 0) + 1 WHERE id = ?`,
      ).run(w.failed.slice(0, 500), new Date().toISOString(), id);
    } else {
      d.prepare(
        'UPDATE tracks SET analyze_error = NULL, analyze_failed_at = NULL, analyze_fail_count = NULL WHERE id = ?',
      ).run(id);
    }
    syncTrackFacets(id, { fresh, tried, source: w.source, unmeasurable, tailUnplaced: w.tailUnplaced });
    if (w.clap) upsertTrackAudioVector(id, w.clap);
    // Only the facets that write a measured word's columns: a
    // loudness-only answer moved none, so it never marks.
    if (w.head || w.vocal || (w.tail && !('unmeasurable' in w.tail))) {
      markTextVectorDirtyIfSoundChanged(id, ['measured']);
    }
  })();
}

// Never analysed, or analysed by an older ANALYSIS_VERSION, minus the ones
// judged unanalysable. Ordered for stable resumption.
export function needsAnalysisIds(limit?: number): string[] {
  const sql =
    `SELECT id FROM tracks
       WHERE (analysis_version IS NULL OR analysis_version < ?)
         AND ${analysisFailureExclusion()}
       ORDER BY id` + (limit && limit > 0 ? ` LIMIT ${Math.floor(limit)}` : '');
  const rows = requireDb().prepare(sql).all(ANALYSIS_VERSION) as Array<{ id: string }>;
  return rows.map(r => r.id);
}

// Stamp a failed attempt; `error` is trimmed for the admin panel.
export function recordAnalysisFailure(id: string, error: string): void {
  const d = requireDb();
  d.transaction(() => {
    d.prepare(
      `UPDATE tracks SET
         analyze_error      = ?,
         analyze_failed_at  = ?,
         analyze_fail_count = COALESCE(analyze_fail_count, 0) + 1
       WHERE id = ?`,
    ).run((error || 'analysis failed').slice(0, 500), new Date().toISOString(), id);
    // Every facet the track still lacks becomes 'failed' with this count.
    syncTrackFacets(id);
  })();
}

// Forget the failure history for one track (or all, id omitted) so the next pass
// picks it up again. Returns the number of rows cleared.
export function clearAnalysisFailures(id?: string): number {
  const d = requireDb();
  const set = `analyze_error = NULL, analyze_failed_at = NULL, analyze_fail_count = NULL`;
  // One transaction with its facet mirror, like every other write here.
  return d.transaction(() => {
    const res = id
      ? d.prepare(`UPDATE tracks SET ${set} WHERE id = ?`).run(id)
      : d.prepare(`UPDATE tracks SET ${set} WHERE analyze_fail_count IS NOT NULL`).run();
    clearFacetFailures(id);
    return res.changes;
  })();
}

// A file that decodes into garbage: corrupt frames (seen on MP3s) that the
// decoder turns into bursts far above full scale. No master peaks anywhere near
// +12 dBTP (a loud one overshoots by +2 to +4 on its inter-sample peaks), and
// no music is louder than -3 LUFS integrated; a burst gets past either. On one
// 72,938-track library that was 58 files, 11 of them with a burst long enough
// to push the integrated loudness to +10 LUFS, so they aired ~12 dB too quiet.
// Read off the stored whole-file measurement, so a replaced file (re-measured
// on its own) leaves the list. One condition, shared by the count, the
// Needs you CSV and the partial index that answers both (stats.ts): the
// index is chosen only while the query repeats its WHERE word for word.
export const DAMAGED_DECODE_SQL = 'peak_db > 12 OR loudness_lufs > -3';

export function damagedDecodeCount(): number {
  return (requireDb().prepare(
    `SELECT COUNT(*) AS n FROM tracks WHERE ${DAMAGED_DECODE_SQL}`,
  ).get() as { n: number }).n;
}

// How many tracks are out of scope for having failed too often (coverage badge).
// The bare comparison, not analysisFailureExclusion()'s COALESCE, so it reads
// idx_tracks_fail_count (#1937); same rows while MAX_ANALYSIS_FAILURES > 0,
// since a NULL count is a 0.
export function analysisFailedCount(): number {
  return (requireDb().prepare(
    `SELECT COUNT(*) AS n FROM tracks WHERE analyze_fail_count >= ${MAX_ANALYSIS_FAILURES}`,
  ).get() as { n: number }).n;
}

export interface AnalysisFailureRow {
  id: string;
  title: string | null;
  artist: string | null;
  error: string | null;
  failedAt: string | null;
  attempts: number;
  // Hit MAX_ANALYSIS_FAILURES and left every scope.
  excluded: boolean;
}

// Tracks that have failed analysis at least once, worst and most recent first.
export function analysisFailures(limit = 200): AnalysisFailureRow[] {
  const rows = requireDb()
    .prepare(
      `SELECT id, title, artist, analyze_error, analyze_failed_at, analyze_fail_count
         FROM tracks
        WHERE COALESCE(analyze_fail_count, 0) > 0
        ORDER BY analyze_fail_count DESC, analyze_failed_at DESC
        LIMIT ${Math.max(1, Math.floor(limit))}`,
    )
    .all() as Array<{
      id: string;
      title: string | null;
      artist: string | null;
      analyze_error: string | null;
      analyze_failed_at: string | null;
      analyze_fail_count: number | null;
    }>;
  return rows.map(r => ({
    id: r.id,
    title: r.title,
    artist: r.artist,
    error: r.analyze_error,
    failedAt: r.analyze_failed_at,
    attempts: r.analyze_fail_count || 0,
    excluded: (r.analyze_fail_count || 0) >= MAX_ANALYSIS_FAILURES,
  }));
}

// Drop the acoustic analysis so a --re-analyze can recompute it. `keepVocal`
// preserves vocal_ranges_json when the slow Demucs pass won't be rerun, and the
// tail measurement with it: outro_json carries the tail window's vocalRanges,
// the other half of the instrumental verdict (lyric-vocal.isInstrumental), so
// clearing it flipped every instrumental-head, sung-tail row to instrumental
// until a vocal-on pass measured it again (#2255). The pass overwrites the tail
// through upsertTrackAnalysis's COALESCE, carrying these ranges forward
// (preserveTailVocal); a row it hasn't reached keeps its old outro. The two tail
// columns ride the outro decode and share its rule.
export function clearAnalysis(opts: { keepVocal?: boolean; preserveBpm?: boolean } = {}): void {
  const d = requireDb();
  const vocalCol = opts.keepVocal ? '' : ' vocal_ranges_json = NULL,';
  // keepVocal keeps the tail with the vocal evidence it carries (#2255). A tail
  // placed from the edges (the raw stamp, SQL_PLACED_TAIL_STAMP) is kept either way, like
  // whole-file loudness: a flat analysis can only re-measure the end-of-file
  // window.
  const keepPlacedTail = (col: string) => ` ${col} = CASE WHEN ${SQL_PLACED_TAIL_STAMP} THEN ${col} END,`;
  const tailCols = opts.keepVocal || opts.preserveBpm ? '' : ['tail_bpm', 'outro_json', 'tail_silence_ms', 'tail_start_ms', 'tail_version'].map(keepPlacedTail).join('');
  d.transaction(() => {
  const bpmCols = opts.preserveBpm ? '' : ' bpm = NULL, head_bpm = NULL, track_bpm = NULL, track_bpm_estimate = NULL,';
  d.prepare(
    `UPDATE tracks SET${bpmCols} musical_key = NULL, intro_ms = NULL,
      analysis_confidence = NULL,
      -- Whole-file loudness (v2) is not the analysis being redone: kept, like
      -- the edges columns, which this clear does not touch.
      loudness_lufs = CASE WHEN ${SQL_WHOLE_FILE_LOUDNESS} THEN loudness_lufs END,
      peak_db = CASE WHEN ${SQL_WHOLE_FILE_LOUDNESS} THEN peak_db END,
      ${KEEP_WHOLE_FILE_EXTRAS},
      structure_json = NULL, pace_json = NULL, beats_json = NULL, bars_json = NULL, grid_provenance_json = NULL,
      key_ranges_json = NULL,
      lead_silence_ms = NULL,${tailCols}${vocalCol} analysis_version = NULL,
      audio_moods = NULL, audio_mood_scores_json = NULL,
      audio_descriptors = NULL, audio_descriptor_scores_json = NULL,
      -- The failure history goes with the analysis it describes, or the tracks
      -- most in need of a retry would be the only ones skipped.
      analyze_error = NULL, analyze_failed_at = NULL, analyze_fail_count = NULL`,
  ).run();
  // CLAP vectors are written in the same pass, and the audio moods and
  // descriptors cleared above are derived from them.
  d.prepare('DELETE FROM track_audio_vectors').run();
  clearFacetRows(opts);
  })();
}

// `builtSound` is the Sound: words the vector's text was built from
// (sound-line.soundWords), stored beside it for markTextVectorDirtyIfSoundChanged.
// Omitted = unknown (NULL), which no later measurement marks.
export function upsertTrackVector(
  id: string,
  vector: number[] | Float32Array,
  expectedEraYear: number | null,
  builtSound?: SoundWords | null,
): void {
  if (getEmbeddingDim() === null) {
    throw new Error('library-db opened without embedding dim');
  }
  if (vector.length !== getEmbeddingDim()) {
    throw new Error(
      `vector dim ${vector.length} != schema dim ${getEmbeddingDim()}; run --reseed if you changed embedding model`,
    );
  }
  const buf = Buffer.from(
    vector instanceof Float32Array ? vector.buffer : new Float32Array(vector).buffer,
  );
  // vec0 tables don't support INSERT OR REPLACE; delete + insert is the
  // documented upsert pattern.
  const d = requireDb();
  d.prepare(`DELETE FROM track_vectors WHERE id = ?`).run(id);
  d.prepare(`INSERT INTO track_vectors (id, embedding) VALUES (?, ?)`).run(id, buf);
  touchGenreInputs(d);
  // Embedding is an external await: compare the era this vector was built from
  // against the row at completion, so a stale writer can't clear the refresh
  // marker a concurrent metadata/manual edit set.
  d.transaction(() => {
    d.prepare(
      `UPDATE tracks
          SET text_vector_dirty = CASE
            WHEN (CASE
              WHEN original_year > 0 THEN original_year
              WHEN ${eraSuspectSql()} THEN NULL
              WHEN year > 0 THEN year
              ELSE NULL
            END) IS ? THEN 0 ELSE 1 END,
            text_vector_sound = ?
        WHERE id = ?`,
    ).run(expectedEraYear, builtSound ? JSON.stringify(builtSound) : null, id);
    // The same check for the Sound: words, after the era CASE, which would reset
    // its mark: a measurement written during the await was compared against the
    // old vector, or found no vector to mark.
    if (builtSound) markTextVectorDirtyIfSoundChanged(id, ['moods', 'measured']);
  })();
}

export function dropVectors(): void {
  if (getEmbeddingDim() === null) throw new Error('library-db not opened');
  const d = requireDb();
  runDdl(d, 'DROP TABLE IF EXISTS track_vectors');
  runDdl(d,
    `CREATE VIRTUAL TABLE track_vectors USING vec0(` +
      `id TEXT PRIMARY KEY, embedding FLOAT[${getEmbeddingDim()}] distance_metric=cosine)`,
  );
  touchGenreInputs(d);
  d.prepare(`UPDATE tracks SET text_vector_dirty = 0, text_vector_sound = NULL`).run();
}

// Independent of getEmbeddingDim() (that is the TEXT index): the audio space is
// fixed at AUDIO_EMBEDDING_DIM.
export function upsertTrackAudioVector(id: string, vector: number[] | Float32Array): void {
  if (vector.length !== AUDIO_EMBEDDING_DIM) {
    throw new Error(
      `audio vector dim ${vector.length} != ${AUDIO_EMBEDDING_DIM} (CLAP); ` +
        `check CLAP_MODEL / the analyzer's audio_embedding output`,
    );
  }
  const buf = Buffer.from(
    vector instanceof Float32Array ? vector.buffer : new Float32Array(vector).buffer,
  );
  const d = requireDb();
  d.transaction(() => {
    d.prepare(`DELETE FROM track_audio_vectors WHERE id = ?`).run(id);
    d.prepare(`INSERT INTO track_audio_vectors (id, embedding) VALUES (?, ?)`).run(id, buf);
    syncTrackFacets(id, { fresh: ['clap'], source: 'analyzer' });
  })();
}

// Only combine measurements returned together. An unplaced answer cannot
// contribute when the flat write preserved a previously placed tail. Keep
// the raw outro (including its beat positions) intact for future comparisons.
function alignMeasuredEdges(id: string, head: { bpm?: number | null; trackBpm?: number | null },
  outro: TrackOutro, placed: boolean) {
  const correction = edgeCorrection({ track: head.trackBpm ?? null, head: head.bpm ?? null, tail: outro.bpm });
  if (!correction || reviewedBpm(id) != null) return;
  const column = correction.edge === 'head' ? 'head_bpm' : 'tail_bpm';
  requireDb().prepare(`UPDATE tracks SET ${column} = ? WHERE id = ?
    AND (? = 1 OR NOT ${SQL_PLACED_TAIL_STAMP})
    AND NOT EXISTS (SELECT 1 FROM whole_track_beat_grids WHERE track_id = tracks.id AND status = 'ready')`)
    .run(correction.bpm, id, placed ? 1 : 0);
}

// Keep the most recent qualified whole-file reading across opening-only passes.
// Manual review governs the catalogue. Neither override changes the local pulse.
function tempoBindings(id: string, result: { bpm?: number | null; trackBpm?: number | null }) {
  const valid = (v?: number | null) => v != null && Number.isFinite(v) && v > 0 ? v : null;
  const track = valid(result.trackBpm);
  const head = valid(result.bpm);
  return [reviewedBpm(id), track, head, track, head];
}

// `stored_bpm` is the raw catalogue value, set beside a null `bpm` when a scan
// found no suitable beat and playback must not use it.
const queueTemposSql = `SELECT ${trackTempoSql()} AS bpm, t.bpm AS stored_bpm, t.musical_key,
  ${reviewedEdgeSql('head')} AS head_bpm, ${reviewedEdgeSql('tail')} AS tail
  FROM tracks t WHERE t.id = ?`;
let queueTemposStatement: ReturnType<ReturnType<typeof requireDb>['prepare']> | undefined;

export function getQueueTempos(id: string) {
  const db = requireDb();
  if (queueTemposStatement?.database !== db) queueTemposStatement = db.prepare(queueTemposSql);
  return queueTemposStatement.get(id) as {
    bpm: number | null; stored_bpm: number | null; head_bpm: number | null; musical_key: string | null; tail: number | null;
  } | undefined;
}
