import { z } from 'zod';
import { parseTailVocalRangesJson, parseVocalRangesJson } from '../lyric-vocal.js';
import { hasTaggerSoundWords } from '../sound-line.js';
import { preparationTrackSchema } from '../../schemas/show-preparation.js';
import { getTrack } from './tracks.js';
import { creditsArtist } from '../artist-credit.js';
// Mood- and tag-keyed reads, plus the per-genre embedding centroids.

import { SQL_HAS_MOODS, SQL_NO_MOODS, SQL_TAIL_VOCAL_RANGES, requireDb } from './handle.js';
import type { EnergyValue, ExplicitStatus, MoodPoolRecord, MoodPoolRow, EnergyPoolRecord, EnergyPoolRow } from './types.js';
import { rowToMoodPool, rowToEnergyPool, safeParseArray } from './rows.js';
import { eraSuspectSql, storedYearUntrusted } from '../era-suspect.js';

// Projected to exactly the fields blocklist-rules.ruleMatches reads. Not
// rowToTrack: GET /library/blocklist runs this over the whole library per request.
export function ruleMatchRows(): Array<{
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  genres: string[] | null;
  genre: string | null;
  moods: string[] | null;
  audioMoods: string[] | null;
  lastfmTags: string[] | null;
  discogsTags: string[] | null;
}> {
  const rows = requireDb()
    .prepare(`SELECT id, title, artist, album, genres, genre, moods, audio_moods, lastfm_tags, discogs_tags FROM tracks`)
    .all() as Array<Record<string, any>>;
  return rows.map((r) => ({
    id: r.id,
    title: r.title ?? null,
    artist: r.artist ?? null,
    album: r.album ?? null,
    genres: r.genres ? safeParseArray(r.genres) : null,
    genre: r.genre ?? null,
    moods: r.moods ? safeParseArray(r.moods) : null,
    audioMoods: r.audio_moods ? safeParseArray(r.audio_moods) : null,
    lastfmTags: r.lastfm_tags ? safeParseArray(r.lastfm_tags) : null,
    discogsTags: r.discogs_tags ? safeParseArray(r.discogs_tags) : null,
  }));
}

const MOOD_POOL_COLUMNS = `t.id, t.title, t.artist, t.album, t.album_id, t.artist_id,
  t.year, t.genres, t.genre, t.moods, t.energy, t.duration_sec, t.explicit_status`;

export interface LanguagePoolRecord {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  albumId: string | null;
  artistId: string | null;
  year: number | null;
  genres: string[];
  genre: string | null;
  moods: string[];
  energy: EnergyValue;
  language: string | null;
  languages: string[];
}

type LanguagePoolRow = {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  album_id: string | null;
  artist_id: string | null;
  year: number | null;
  genres: string | null;
  genre: string | null;
  moods: string | null;
  energy: EnergyValue;
  language_primary: string | null;
  languages: string | null;
};

function rowToLanguagePool(row: LanguagePoolRow): LanguagePoolRecord {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    albumId: row.album_id ?? null,
    artistId: row.artist_id ?? null,
    year: row.year,
    genres: row.genres ? safeParseArray(row.genres) : [],
    genre: row.genre,
    moods: row.moods ? safeParseArray(row.moods) : [],
    energy: row.energy ?? null,
    language: row.language_primary ?? null,
    languages: row.languages ? safeParseArray(row.languages) : [],
  };
}

// Language tagging is optional on older library databases. Keep this read
// seam defensive so a request resolver deployed before the language migration
// continues to behave exactly as before instead of failing the whole request.
export function songsByLanguage(language: string): LanguagePoolRecord[] {
  if (!language.trim()) return [];
  try {
    const rows = requireDb().prepare(`SELECT t.id, t.title, t.artist, t.album,
      t.album_id, t.artist_id, t.year, t.genres, t.genre, t.moods, t.energy,
      t.language_primary, t.languages
      FROM tracks t
      WHERE t.language_primary = ?
         OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(t.languages) THEN t.languages ELSE '[]' END) WHERE value = ?)
      ORDER BY t.rowid`).all(language, language) as LanguagePoolRow[];
    return rows.map(rowToLanguagePool);
  } catch {
    return [];
  }
}

export interface LanguageTagProjection {
  language: string | null;
  languages: string[];
}

// Decorate remote Navidrome search results with the local first-class language
// tag. This is batched because named requests commonly inspect more than one
// search page, and it remains an empty map when the optional columns are not
// present.
export function languagesByIds(ids: readonly string[]): Map<string, LanguageTagProjection> {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (!wanted.length) return new Map();
  try {
    const placeholders = wanted.map(() => '?').join(', ');
    const rows = requireDb().prepare(`SELECT id, language_primary, languages
      FROM tracks WHERE id IN (${placeholders})`).all(...wanted) as Array<{
        id: string;
        language_primary: string | null;
        languages: string | null;
      }>;
    return new Map(rows.map(row => [row.id, {
      language: row.language_primary ?? null,
      languages: row.languages ? safeParseArray(row.languages) : [],
    }]));
  } catch {
    return new Map();
  }
}

export function songsByMood(mood: string): MoodPoolRecord[] {
  // Start at the covering membership index, never scan tracks/json_each.
  // Sorting by rowid preserves the former full-scan bucket order.
  const rows = requireDb().prepare(`SELECT ${MOOD_POOL_COLUMNS}
    FROM track_moods m JOIN tracks t ON t.id = m.track_id
    WHERE m.mood = ? ORDER BY t.rowid`).all(mood) as MoodPoolRow[];
  return rows.map(rowToMoodPool);
}

export function songsByEnergy(energy: EnergyValue): EnergyPoolRecord[] {
  if (!energy) return [];
  const rows = requireDb().prepare(`SELECT ${MOOD_POOL_COLUMNS},
    t.original_year, t.is_compilation, t.era_untrusted, t.audio_moods,
    t.bpm, t.musical_key, t.intro_ms, t.loudness_lufs,
    t.structure_json, t.vocal_ranges_json, t.pace_json,
    ${SQL_TAIL_VOCAL_RANGES} AS tail_vocal_ranges_json
    FROM tracks t WHERE t.energy = ? AND ${SQL_HAS_MOODS} ORDER BY t.rowid`).all(energy) as EnergyPoolRow[];
  return rows.map(rowToEnergyPool);
}

export function allTaggedIds(): string[] {
  return (
    requireDb()
      .prepare(`SELECT id FROM tracks WHERE ${SQL_HAS_MOODS}`)
      .all() as Array<{ id: string }>
  ).map(r => r.id);
}

// Ids of one energy bucket, in table order (the same order songsByEnergy uses).
export function idsByEnergy(energy: EnergyValue): string[] {
  if (!energy) return [];
  // Same population as songsByEnergy (tagged rows only, #1732): the ids-only
  // read must not widen the bucket it replaces on the pick path.
  return (requireDb().prepare(`SELECT id FROM tracks WHERE energy = ? AND ${SQL_HAS_MOODS} ORDER BY rowid`).all(energy) as Array<{ id: string }>)
    .map((r) => r.id);
}

// Trusted sample for the propagation self-check: no 'propagated' rows (circular)
// and no vectorless rows (KNN can't run). Null source = legacy LLM import, counts.
export function trustedTaggedIds(): string[] {
  return (
    requireDb()
      .prepare(
        `SELECT id FROM tracks
          WHERE ${SQL_HAS_MOODS}
            AND (source IS NULL OR source != 'propagated')
            AND id IN (SELECT id FROM track_vectors)
          ORDER BY id`,
      )
      .all() as Array<{ id: string }>
  ).map(r => r.id);
}

// Rows whose prompt_hash or model differs from the current ones (NULL counts
// stale), for "Re-decide moods". Never source='manual': operator tags are ground
// truth. `IS NOT ?` is null-safe inequality.
export function staleTaggedIds(promptHash: string, model: string, limit?: number): string[] {
  const sql =
    `SELECT id FROM tracks
       WHERE ${SQL_HAS_MOODS}
         AND (source IS NULL OR source != 'manual')
         AND (prompt_hash IS NOT ? OR model IS NOT ?)
       ORDER BY id` + (limit && limit > 0 ? ` LIMIT ${Math.floor(limit)}` : '');
  const rows = requireDb().prepare(sql).all(promptHash, model) as Array<{ id: string }>;
  return rows.map(r => r.id);
}

// "Re-decide moods → blind rows only" scope (#2281): rows the LLM decided
// without measurements of their audio that have been measured since, so a
// re-decide now gives the model a Sound: line. A blind row that is still
// unmeasured stays out: re-tagging it would be blind again. Blind is
// tagged_measured = 0, or a NULL stamp on a model-decided row, which is every row
// tagged before the stamp existed (no earlier prompt carried measurements).
// Never manual or propagated: neither was decided by the LLM. "Measured since" is
// the stamp's own rule (hasTaggerSoundWords) run over the row, never a SQL copy
// of it; the WHERE only narrows to rows carrying one of its inputs.
export function blindTaggedIds(limit?: number): string[] {
  const rows = requireDb()
    .prepare(
      `SELECT id, bpm, musical_key, vocal_ranges_json,
              ${SQL_TAIL_VOCAL_RANGES} AS tail_vocal_ranges
         FROM tracks
        WHERE ${SQL_HAS_MOODS}
          AND (source IS NULL OR source NOT IN ('manual', 'propagated'))
          AND (tagged_measured IS NULL OR tagged_measured = 0)
          AND (bpm IS NOT NULL OR musical_key IS NOT NULL
               OR vocal_ranges_json IS NOT NULL OR outro_json IS NOT NULL)
        ORDER BY id`,
    )
    .iterate() as IterableIterator<{
      id: string;
      bpm: number | null;
      musical_key: string | null;
      vocal_ranges_json: string | null;
      tail_vocal_ranges: string | null;
    }>;
  const cap = limit && limit > 0 ? Math.floor(limit) : Infinity;
  const ids: string[] = [];
  for (const r of rows) {
    const measured = hasTaggerSoundWords({
      bpm: r.bpm,
      musicalKey: r.musical_key,
      ...parseVocalRangesJson(r.vocal_ranges_json),
      ...parseTailVocalRangesJson(r.tail_vocal_ranges),
    });
    if (measured) ids.push(r.id);
    // Leaving the loop closes the statement's iterator.
    if (ids.length >= cap) break;
  }
  return ids;
}

// "Re-enrich" scope: only what was already enriched. Distinct from --re-enrich,
// which spans the full live catalogue (#531).
export function enrichedIds(): string[] {
  return (
    requireDb()
      .prepare('SELECT id FROM tracks WHERE enriched_at IS NOT NULL')
      .all() as Array<{ id: string }>
  ).map(r => r.id);
}

export function untaggedIds(): string[] {
  const rows = requireDb()
    .prepare(`SELECT id FROM tracks WHERE ${SQL_NO_MOODS}`)
    .all() as Array<{ id: string }>;
  return rows.map(r => r.id);
}

// Untagged rows the tagger marked untaggable, with the key each was marked
// under. Whether a marker still holds is tag-library's call (tag-input.ts).
export function untaggableMarks(): Array<{ id: string; key: string }> {
  return requireDb()
    .prepare(`SELECT id, untaggable_key AS key FROM tracks WHERE ${SQL_NO_MOODS} AND untaggable_key IS NOT NULL`)
    .all() as Array<{ id: string; key: string }>;
}

export function unembeddedIds(): string[] {
  const rows = requireDb()
    .prepare(`SELECT t.id FROM tracks t LEFT JOIN track_vectors v ON v.id = t.id WHERE v.id IS NULL`)
    .all() as Array<{ id: string }>;
  return rows.map(r => r.id);
}

// "Re-embed" scope. Capture BEFORE dropVectors(), after which every track looks
// unembedded, then rebuild exactly these.
export function embeddedIds(): string[] {
  return (
    requireDb()
      .prepare('SELECT id FROM track_vectors')
      .all() as Array<{ id: string }>
  ).map(r => r.id);
}

// Buckets untagged tracks by (genre, decade) so seed-selector can stratify. The
// CASE is the SQL twin of era-year.resolveEraYear.
export function trackIdsByGenreDecade(): Map<string, string[]> {
  const rows = requireDb()
    .prepare(
      `SELECT id, COALESCE(genre, '') AS g,
              CASE
                WHEN original_year > 0 THEN (original_year / 10) * 10
                WHEN ${eraSuspectSql()} THEN 0
                WHEN year > 0 THEN (year / 10) * 10
                ELSE 0
              END AS decade
       FROM tracks WHERE ${SQL_NO_MOODS}`,
    )
    .all() as Array<{ id: string; g: string; decade: number }>;
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const key = `${r.g}|${r.decade}`;
    const list = out.get(key) ?? [];
    list.push(r.id);
    out.set(key, list);
  }
  return out;
}

// Mean text vector per genre, for music/genre-suggest.ts. Streamed with running
// sums so the library is never held at once.
export interface GenreCentroid {
  genre: string;
  count: number;
  centroid: Float32Array;
}

export interface GenreVectorSums {
  dim: number;
  sums: Map<string, { sum: Float64Array; count: number }>;
}

// Below every rowid SQLite assigns on its own.
export const GENRE_WALK_START = Number.MIN_SAFE_INTEGER;

// json_each: a track contributes to every genre it carries, not just the primary.
// Rowid order is what lets a walk stop and resume. The rowid range must drive
// the outer loop: if the planner sorted instead, the first step of every slice
// would read the whole library (#1976).
const GENRE_VECTORS_SQL = `SELECT t.rowid AS rid, je.value AS genre, v.embedding AS embedding
       FROM tracks t
       JOIN track_vectors v ON v.id = t.id, json_each(t.genres) je
      WHERE t.rowid > ? AND je.value IS NOT NULL AND TRIM(je.value) != ''
      ORDER BY t.rowid`;

export function newGenreVectorSums(): GenreVectorSums {
  return { dim: 0, sums: new Map() };
}

// One slice of the centroid walk: adds tracks after `afterRowid`, in rowid
// order, until `budgetMs` has passed. It stops on a track boundary so no track
// is half-counted, and closes its statement before returning, so the caller can
// yield the event loop between slices. At 150k tracks the whole walk is
// seconds, which in one call stalls every other request (#1976). Returns the
// rowid to resume after, or null once the library is exhausted.
export function addGenreVectors(acc: GenreVectorSums, afterRowid: number, budgetMs = Infinity): number | null {
  const stmt = requireDb().prepare(GENRE_VECTORS_SQL);
  const deadline = performance.now() + budgetMs;
  let cut: number | null = null;
  for (const row of stmt.iterate(afterRowid) as Iterable<{ rid: number; genre: string; embedding: Buffer }>) {
    if (cut !== null && row.rid !== cut) return cut;
    const b = row.embedding;
    const vec = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4));
    if (!acc.dim) acc.dim = vec.length;
    if (vec.length === acc.dim) { // defensive: skip any stray off-dim rows
      let sum = acc.sums.get(row.genre);
      if (!sum) {
        sum = { sum: new Float64Array(acc.dim), count: 0 };
        acc.sums.set(row.genre, sum);
      }
      for (let i = 0; i < acc.dim; i++) sum.sum[i] += vec[i];
      sum.count++;
    }
    if (cut === null && performance.now() >= deadline) cut = row.rid;
  }
  return null;
}

export function centroidsOf(acc: GenreVectorSums): GenreCentroid[] {
  const out: GenreCentroid[] = [];
  for (const [genre, { sum, count }] of acc.sums) {
    if (!count) continue;
    const centroid = new Float32Array(acc.dim);
    for (let i = 0; i < acc.dim; i++) centroid[i] = sum[i] / count;
    out.push({ genre, count, centroid });
  }
  return out;
}

// The whole walk in one call. The request path uses genre-suggest.ts's sliced walk.
export function genreCentroids(): GenreCentroid[] {
  const acc = newGenreVectorSums();
  addGenreVectors(acc, GENRE_WALK_START);
  return centroidsOf(acc);
}
type CandidateFilterRow = {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  album_id: string | null;
  artist_id: string | null;
  lastfm_tags: string | null;
  year: number | null;
  original_year: number | null;
  is_compilation: number | null;
  era_untrusted: number | null;
  genres: string | null;
  genre: string | null;
  moods: string | null;
  audio_moods: string | null;
  energy: EnergyValue;
  vocal_ranges_json: string | null;
  tail_vocal_ranges_json: string | null;
  duration_sec: number | null;
  explicit_status: ExplicitStatus | null;
};

// Whole-library projection for the Show-editor candidate diagnostic: the fields
// the strict show locks use, none of the heavy analysis JSON.
export function candidateFilterTracks(): Array<{
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  albumId: string | null;
  artistId: string | null;
  lastfmTags: string[] | null;
  year: number | null;
  originalYear: number | null;
  isCompilation: boolean | null;
  yearUntrusted: boolean | null;
  genres: string[];
  genre: string | null;
  moods: string[];
  audioMoods: string[];
  energy: EnergyValue;
  vocalRanges: unknown[] | null;
  vocalRangesInvalid: boolean;
  tailVocalRanges: unknown[] | null;
  tailVocalRangesInvalid: boolean;
  // For the minimum-track-length floor (#1573); without this column every row
  // reads as unknown length and the funnel over-counts.
  durationSec: number | null;
  // Carried, so a clean show's walk over this whole projection is no per-row read.
  explicitStatus: ExplicitStatus | null;
}> {
  const rows = requireDb().prepare(`SELECT id, title, artist, album, album_id, artist_id, lastfm_tags, year, original_year,
    is_compilation, era_untrusted, genres, genre, moods, audio_moods, energy, duration_sec,
    vocal_ranges_json, ${SQL_TAIL_VOCAL_RANGES} AS tail_vocal_ranges_json, explicit_status
    FROM tracks`).all() as CandidateFilterRow[];
  return rows.map(candidateFilterTrack);
}

// The same rows for a bounded set of ids (a pinned playlist), by primary key.
export function candidateFilterTracksByIds(ids: readonly string[]): ReturnType<typeof candidateFilterTracks> {
  const rows = requireDb().prepare(`SELECT id, title, artist, year, original_year,
    is_compilation, era_untrusted, genres, genre, moods, audio_moods, energy, duration_sec,
    vocal_ranges_json, ${SQL_TAIL_VOCAL_RANGES} AS tail_vocal_ranges_json, explicit_status
    FROM tracks WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as CandidateFilterRow[];
  return rows.map(candidateFilterTrack);
}

function candidateFilterTrack(row: CandidateFilterRow): ReturnType<typeof candidateFilterTracks>[number] {
  return {
    id: row.id,
    title: row.title ?? null,
    artist: row.artist ?? null,
    album: row.album ?? null,
    albumId: row.album_id ?? null,
    artistId: row.artist_id ?? null,
    lastfmTags: row.lastfm_tags ? safeParseArray(row.lastfm_tags) : null,
    year: row.year ?? null,
    originalYear: row.original_year ?? null,
    isCompilation: row.is_compilation == null ? null : !!row.is_compilation,
    yearUntrusted: storedYearUntrusted(row.is_compilation, row.era_untrusted),
    genres: row.genres ? safeParseArray(row.genres) : [],
    genre: row.genre ?? null,
    moods: row.moods ? safeParseArray(row.moods) : [],
    audioMoods: row.audio_moods ? safeParseArray(row.audio_moods) : [],
    energy: row.energy ?? null,
    ...parseVocalRangesJson(row.vocal_ranges_json),
    ...parseTailVocalRangesJson(row.tail_vocal_ranges_json),
    durationSec: row.duration_sec ?? null,
    explicitStatus: row.explicit_status ?? null,
  };
}

// Every track's id, title and artist, for the request route's near-title
// lookup (request-match.ts nearTitleMatchesInSlices): the same rows as
// candidateFilterTracks, without the JSON columns it parses for every row.
export function trackTitles(): Array<{ id: string; title: string | null; artist: string | null }> {
  return requireDb().prepare('SELECT id, title, artist FROM tracks').all() as Array<{ id: string; title: string | null; artist: string | null }>;
}

// Rows per page of the paged strict-show scan: small enough that one page's
// read and row mapping is a short slice of the event loop, large enough that a
// 50k-track library is ~100 pages rather than thousands of setImmediate hops.
export const CANDIDATE_FILTER_PAGE_ROWS = 500;

// candidateFilterTracks()'s projection, read in rowid pages with a yield
// between them, so a strict-show pool build doesn't block the controller for
// the whole catalogue. Pages are not one snapshot. A restore or reset between
// pages swaps or closes the handle, and the next page throws rather than read
// a closed statement or splice two libraries: the caller falls back to the
// whole synchronous read (strictShowCatalogueSliced).
export async function* candidateFilterTrackBatches(): AsyncGenerator<ReturnType<typeof candidateFilterTracks>> {
  const handle = requireDb();
  const stmt = handle.prepare(`SELECT rowid AS candidate_rowid, id, title, artist, year, original_year,
    is_compilation, era_untrusted, genres, genre, moods, audio_moods, energy, duration_sec,
    vocal_ranges_json, ${SQL_TAIL_VOCAL_RANGES} AS tail_vocal_ranges_json, explicit_status
    FROM tracks WHERE rowid > ? ORDER BY rowid LIMIT ?`);
  let after = 0;
  while (true) {
    if (requireDb() !== handle) throw new Error('library-db reopened during a paged candidate scan');
    const rows = stmt.all(after, CANDIDATE_FILTER_PAGE_ROWS) as Array<CandidateFilterRow & { candidate_rowid: number }>;
    if (!rows.length) return;
    after = rows.at(-1)!.candidate_rowid;
    yield rows.map(candidateFilterTrack);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

export interface TrackName {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationSec: number | null;
}

// Every track's names and length, for POST /library/match (track-match.ts), in
// pages with a yield between them as candidateFilterTrackBatches reads its own.
// These columns sit before the analysis JSON, so no overflow page is read.
export async function* trackNameBatches(): AsyncGenerator<TrackName[]> {
  const handle = requireDb();
  const stmt = handle.prepare(`SELECT rowid AS name_rowid, id, title, artist, album, duration_sec AS durationSec
    FROM tracks WHERE rowid > ? ORDER BY rowid LIMIT ?`);
  let after = 0;
  while (true) {
    if (requireDb() !== handle) throw new Error('library-db reopened during a paged name scan');
    const rows = stmt.all(after, CANDIDATE_FILTER_PAGE_ROWS) as Array<TrackName & { name_rowid: number }>;
    if (!rows.length) return;
    after = rows.at(-1)!.name_rowid;
    yield rows;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

// The files' bit rates, for the ids that have one.
export function bitRatesByIds(ids: readonly string[]): Map<string, number> {
  if (!ids.length) return new Map();
  const rows = requireDb().prepare('SELECT id, bit_rate FROM tracks WHERE bit_rate IS NOT NULL AND id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(ids)) as Array<{ id: string; bit_rate: number }>;
  return new Map(rows.map((r) => [r.id, r.bit_rate]));
}

// A prepared artist episode's catalogue as the mirror holds it (#2333): every
// row artist-credit.creditsArtist keeps (the track artist, or the first album
// artist), and how much of the artist's albums the mirror covers, so
// episode-source can tell a complete mirror from one it must not trust.
//   onAlbums: rows on `albumIds` (getArtist's albums), every artist's: the same
//     set Navidrome's songCount totals.
//   unwalked: rows on those albums or credited to the artist that carry no
//     album_artist_id yet, so the mirror cannot judge their credit.
export function artistCatalogue(artistId: string, albumIds: string[]) {
  const d = requireDb();
  const rows = z.array(z.object({ id: z.string(), artist_id: z.string().nullable(), album_artist_id: z.string().nullable() }))
    .parse(d.prepare('SELECT id, artist_id, album_artist_id FROM tracks WHERE artist_id = ? OR album_artist_id = ?').all(artistId, artistId));
  const coverage = z.object({ n: z.number(), unwalked: z.number() }).parse(d.prepare(`
    SELECT COUNT(*) AS n, COUNT(*) - COUNT(album_artist_id) AS unwalked
    FROM tracks WHERE album_id IN (SELECT value FROM json_each(?))
  `).get(JSON.stringify(albumIds)));
  const tracks = rows
    .filter(row => creditsArtist({ artistId: row.artist_id, albumArtistId: row.album_artist_id }, artistId))
    .flatMap(({ id }) => {
      const track = getTrack(id);
      if (!track) return [];
      const parsed = preparationTrackSchema.safeParse(track);
      return parsed.success ? [parsed.data] : [];
    });
  return {
    tracks,
    onAlbums: coverage.n,
    unwalked: coverage.unwalked + rows.filter(row => row.album_artist_id == null).length,
  };
}

export function artistIdentities(minTracks: number) {
  return z.array(z.object({ id: z.string(), name: z.string() })).parse(requireDb().prepare(`
    SELECT artist_id AS id, MIN(artist) AS name FROM tracks
    WHERE artist_id IS NOT NULL AND artist IS NOT NULL
    GROUP BY artist_id HAVING COUNT(DISTINCT LOWER(COALESCE(title, id)) || '|' || LOWER(artist)) >= ?
  `).all(minTracks));
}

// Every distinct artist credit in the library, for the spacing guards' act
// index (library.knownActKeys). Credits only; no row data.
export function distinctArtistCredits(): string[] {
  const rows = requireDb().prepare(
    `SELECT DISTINCT artist FROM tracks WHERE artist IS NOT NULL AND artist != ''`,
  ).all() as Array<{ artist: string }>;
  return rows.map(r => r.artist);
}
