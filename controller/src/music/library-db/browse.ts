// The admin library browse panel's filter query and the Observatory's
// wide-row projection.

import { SQL_HAS_MOODS, SQL_TAIL_VOCAL_RANGES, requireDb } from './handle.js';
import { instrumentalFromJson } from '../lyric-vocal.js';
import type { FilterOpts, TrackRecord, TrackRow } from './types.js';
import { parsePaceSpans, rowToTrack, safeParseArray } from './rows.js';
import { refreshSearchKeys } from './search-keys.js';
import { eraSuspectSql } from '../era-suspect.js';

// SQL twin of show-filter's resolveEraYear (#842/#1418); the suspect test is
// `yearUntrusted`'s composition (era-suspect.eraSuspectSql) and the two must
// move together.
export const ERA_YEAR_SQL =
  `COALESCE(original_year, CASE WHEN ${eraSuspectSql()} THEN NULL ELSE year END)`;

// The verdict for a WHERE scan, head first: the tail can only turn a verdict vocal,
// so outro_json, which sits past the beat grids (#1937), is read only when it can
// change the answer. A row the head calls vocal never reads it, and neither does the
// instrumental filter on an unmeasured head, which is every row of a library with no
// vocal analysis. CASE, because SQLite promises no evaluation order for AND.
const TWO_WINDOW_VERDICT_SQL = `is_instrumental(vocal_ranges_json, ${SQL_TAIL_VOCAL_RANGES})`;
const IS_INSTRUMENTAL_SQL = `CASE is_instrumental(vocal_ranges_json, NULL) WHEN 1
  THEN ${TWO_WINDOW_VERDICT_SQL} END = 1`;
const IS_VOCAL_SQL = `CASE is_instrumental(vocal_ranges_json, NULL) WHEN 0 THEN 0
  ELSE ${TWO_WINDOW_VERDICT_SQL} END = 0`;

// Which tracks a browse request names: the WHERE that filter() pages,
// bpmHistogram() counts and filterAll() hands the Library download, so the
// three cannot disagree about a filter.
// `reindexing` (set only for a query search): the stored search keys are still
// being rebuilt after a bulk change, so the answer may be missing tracks.
function browseWhere(opts: FilterOpts): { whereSql: string; params: unknown[]; reindexing?: boolean } {
  const moods = (opts.moods || []).filter(Boolean);
  const energy = opts.energy || null;
  const genre = opts.genre || null;
  const vocal = opts.vocal === 'instrumental' || opts.vocal === 'vocal' ? opts.vocal : null;
  const yearFrom = Number.isFinite(opts.yearFrom as number) ? (opts.yearFrom as number) : null;
  const yearTo = Number.isFinite(opts.yearTo as number) ? (opts.yearTo as number) : null;
  const q = (opts.q || '').trim().toLowerCase();

  // Tagged tracks only, else rows the metadata/analysis walk inserted show up here.
  const where: string[] = [SQL_HAS_MOODS];
  const params: unknown[] = [];
  if (moods.length) {
    const placeholders = moods.map(() => '?').join(', ');
    where.push(
      `EXISTS (SELECT 1 FROM json_each(tracks.moods) WHERE value IN (${placeholders}))`,
    );
    params.push(...moods);
  }
  if (energy) { where.push('energy = ?'); params.push(energy); }
  // Any-of over the multi-genre array, matching show-filter/picker semantics.
  if (genre) {
    where.push(`EXISTS (SELECT 1 FROM json_each(tracks.genres) WHERE value = ?)`);
    params.push(genre);
  }
  if (vocal === 'instrumental') {
    where.push(IS_INSTRUMENTAL_SQL);
  } else if (vocal === 'vocal') {
    where.push(IS_VOCAL_SQL);
  }
  if (yearFrom != null) { where.push(`${ERA_YEAR_SQL} >= ?`); params.push(yearFrom); }
  if (yearTo != null) { where.push(`${ERA_YEAR_SQL} <= ?`); params.push(yearTo); }
  if (q) {
    where.push(
      `(LOWER(COALESCE(title,'')) LIKE ? OR LOWER(COALESCE(artist,'')) LIKE ? OR LOWER(COALESCE(album,'')) LIKE ?)`,
    );
    const pat = `%${q}%`;
    params.push(pat, pat, pat);
  }
  let reindexing: boolean | undefined;
  if (opts.query) {
    // The compiled query reads the stored search keys; bring them up to date.
    // Bounded and never throws: a bulk re-key finishes in the background.
    reindexing = !refreshSearchKeys();
    // Matched in a subquery that reads only the covering search index, never the
    // wide rows (#1937, search-keys.ts); the queries below read just the matches.
    where.push(`rowid IN (SELECT rowid FROM tracks WHERE ${opts.query.sql})`);
    params.push(...opts.query.params);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return { whereSql, params, ...(reindexing !== undefined && { reindexing }) };
}

// The browse list's WHERE and ORDER BY, shared by the paged list and by the
// whole-selection read behind the Library download, so "every track the list
// shows" is the list's own query and never a second copy of it.
function browseQuery(opts: FilterOpts): {
  whereSql: string; params: unknown[]; orderSql: string; reindexing?: boolean;
} {
  const sort = opts.sort || 'artist';
  const { whereSql, params, reindexing } = browseWhere(opts);

  // Mean pace in SQL so acoustic sorts page correctly; json_each over a NULL
  // column yields no rows, so AVG is NULL and the IS NULL guards below catch it.
  const PACE_MEAN_SQL =
    `(SELECT AVG(json_extract(je.value,'$.value')) FROM json_each(tracks.pace_json) je)`;
  const DEFAULT_ORDER =
    `ORDER BY LOWER(COALESCE(artist,'')) , LOWER(COALESCE(album,'')) , LOWER(COALESCE(title,''))`;
  // Null-prototype so an unknown `sort` can only miss: `sort` is unchecked query
  // input, and `__proto__`/`toString` off a literal would reach the SQL.
  const ORDER_BY: Record<string, string> = Object.assign(Object.create(null), {
    artist: DEFAULT_ORDER,
    title: `ORDER BY LOWER(COALESCE(title,'')) , LOWER(COALESCE(artist,''))`,
    year: `ORDER BY year DESC, LOWER(COALESCE(artist,''))`,
    taggedAt: 'ORDER BY tagged_at DESC',
    bpm: `ORDER BY (bpm IS NULL), bpm ASC, LOWER(COALESCE(artist,''))`,
    loudness: `ORDER BY (loudness_lufs IS NULL), loudness_lufs DESC, LOWER(COALESCE(artist,''))`,
    pace: `ORDER BY (${PACE_MEAN_SQL}) IS NULL, (${PACE_MEAN_SQL}) DESC, LOWER(COALESCE(artist,''))`,
  });
  const orderSql = ORDER_BY[sort] ?? DEFAULT_ORDER;
  return { whereSql, params, orderSql, ...(reindexing !== undefined && { reindexing }) };
}

export function filter(opts: FilterOpts = {}): { total: number; rows: TrackRecord[]; reindexing?: boolean } {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const offset = Math.max(0, opts.offset ?? 0);
  const { whereSql, params, orderSql, reindexing } = browseQuery(opts);

  const d = requireDb();
  const total = (
    d.prepare(`SELECT COUNT(*) AS n FROM tracks ${whereSql}`).get(...params) as { n: number }
  ).n;
  // Page the ids, then read only the page's wide rows (#1937). `SELECT *`
  // straight into the ORDER BY puts every matching row's analysis JSON through
  // the sorter, which on a 150k library read most of the file for one page.
  // Same WHERE, ORDER BY and LIMIT/OFFSET, so the same ids in the same order.
  const ids = (
    d.prepare(`SELECT id FROM tracks ${whereSql} ${orderSql} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Array<{ id: string }>
  ).map(r => r.id);
  if (ids.length === 0) return { total, rows: [], ...(reindexing !== undefined && { reindexing }) };
  const byId = new Map(
    (d.prepare(`SELECT * FROM tracks WHERE id IN (${ids.map(() => '?').join(', ')})`)
      .all(...ids) as TrackRow[]).map(r => [r.id, r]),
  );
  const rows = ids.map(id => byId.get(id)).filter((r): r is TrackRow => r !== undefined);
  return { total, rows: rows.map(rowToTrack), ...(reindexing !== undefined && { reindexing }) };
}

// What a download needs of a track: its name parts and its file facts, nothing
// wide. `fileSize` is the last walk's figure, so a total is an estimate.
export interface DownloadRow {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  fileSuffix: string | null;
  fileSize: number | null;
}

const DOWNLOAD_COLS = 'id, title, artist, album, file_suffix, file_size';
type DownloadSourceRow = {
  id: string; title: string | null; artist: string | null; album: string | null;
  file_suffix: string | null; file_size: number | null;
};
const toDownloadRow = (r: DownloadSourceRow): DownloadRow => ({
  id: r.id, title: r.title, artist: r.artist, album: r.album,
  fileSuffix: r.file_suffix, fileSize: r.file_size,
});

// Every row the browse list matches, in its order: all pages, no limit
// (`limit`/`offset` are ignored). Lean columns only, so a whole-library
// selection reads no analysis JSON.
export function filterAll(opts: FilterOpts = {}): { rows: DownloadRow[]; reindexing?: boolean } {
  const { whereSql, params, orderSql, reindexing } = browseQuery(opts);
  const rows = (requireDb().prepare(`SELECT ${DOWNLOAD_COLS} FROM tracks ${whereSql} ${orderSql}`)
    .all(...params) as DownloadSourceRow[]).map(toDownloadRow);
  return { rows, ...(reindexing !== undefined && { reindexing }) };
}

// The same lean rows for named ids; an id the mirror does not hold is absent.
export function downloadRowsByIds(ids: readonly string[]): Map<string, DownloadRow> {
  const out = new Map<string, DownloadRow>();
  const d = requireDb();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = d.prepare(`SELECT ${DOWNLOAD_COLS} FROM tracks WHERE id IN (${chunk.map(() => '?').join(', ')})`)
      .all(...chunk) as DownloadSourceRow[];
    for (const r of rows) out.set(r.id, toDownloadRow(r));
  }
  return out;
}

// Where the tempos fall among the tracks a browse request names: a count per
// 3-BPM step from 60 up to 180, with the rest in three named buckets. Every key
// is always present, so the counts add up to the request's own total and a
// client draws a fixed rail. `<60` and `180+` are the tails either side (the
// analyzer reports 30 to 300), and `unknown` is a track with no measured tempo.
export const BPM_BUCKET_FROM = 60;
export const BPM_BUCKET_TO = 180;
export const BPM_BUCKET_STEP = 3;
const BPM_STEPS = (BPM_BUCKET_TO - BPM_BUCKET_FROM) / BPM_BUCKET_STEP;
// The bucket as a small integer: the step's index, -1 below the first step,
// BPM_STEPS for the tail, and -2 for a stored tempo that is not one (`bpm > 0`,
// as every other reader tells a measured tempo from none).
const BPM_UNMEASURED = -2;
const BPM_MATCHED = -3;
const BPM_BUCKET_SQL = `CASE
    WHEN NOT bpm > 0 THEN ${BPM_UNMEASURED}
    WHEN bpm < ${BPM_BUCKET_FROM} THEN -1
    WHEN bpm >= ${BPM_BUCKET_TO} THEN ${BPM_STEPS}
    ELSE CAST((bpm - ${BPM_BUCKET_FROM}) / ${BPM_BUCKET_STEP} AS INTEGER) END`;

// Never the wide rows for the tempo (#1937): the tracks are matched once, by the
// same WHERE and so the same plan as the page's own COUNT, and the tempos are
// then read from idx_tracks_analysed alone, which holds every measured bpm and
// nothing else. `+rowid` is what keeps it there: a bare `rowid IN` is answered
// by looking each match up in the table, a wide row apiece. A track with no bpm
// is in no index entry, so `unknown` is the matched count less the measured
// ones, which the last row carries. Exported so a test can pin the plan.
export function bpmHistogramQuery(opts: FilterOpts = {}): { sql: string; params: unknown[] } {
  const { whereSql, params } = browseWhere(opts);
  const sql = `WITH matched(id) AS MATERIALIZED (SELECT rowid FROM tracks ${whereSql})
    SELECT ${BPM_BUCKET_SQL} AS bucket, COUNT(*) AS n FROM tracks
     WHERE bpm IS NOT NULL AND +rowid IN (SELECT id FROM matched) GROUP BY bucket
    UNION ALL SELECT ${BPM_MATCHED}, COUNT(*) FROM matched`;
  return { sql, params };
}

export function bpmHistogram(opts: FilterOpts = {}): Record<string, number> {
  const { sql, params } = bpmHistogramQuery(opts);
  const counts = requireDb().prepare(sql).all(...params) as Array<{ bucket: number; n: number }>;
  const byBucket = new Map(counts.map(c => [c.bucket, c.n]));
  const out: Record<string, number> = {};
  let measured = 0;
  const take = (key: string, bucket: number) => {
    out[key] = byBucket.get(bucket) ?? 0;
    measured += out[key];
  };
  for (let i = 0; i < BPM_STEPS; i++) take(String(BPM_BUCKET_FROM + i * BPM_BUCKET_STEP), i);
  take('<' + BPM_BUCKET_FROM, -1);
  take(BPM_BUCKET_TO + '+', BPM_STEPS);
  out.unknown = Math.max(0, (byBucket.get(BPM_MATCHED) ?? 0) - measured);
  return out;
}

// Lean row shape for the Observatory bulk endpoint. rowToTrack would JSON-parse
// every acoustic blob (~15s synchronous at 200k tracks) for a payload needing only
// a pace mean and a vocal flag (#723).
export interface ObservatoryTrackRow {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  year: number | null;
  genres: string[];
  genre: string | null;
  durationSec: number | null;
  moods: string[];
  energy: string | null;
  source: string | null;
  confidence: number | null;
  bpm: number | null;
  musicalKey: string | null;
  analysisConfidence: number | null;
  loudnessLufs: number | null;
  paceMean: number | null;
  vocal: 'vocal' | 'instrumental' | null;
  mapX: number | null;
  mapY: number | null;
  // The era year every era reader agrees on (ERA_YEAR_SQL), never raw `year`.
  eraYear: number | null;
  // OpenSubsonic's tag: true explicit, false clean, null no tag.
  explicit: boolean | null;
}

const OBSERVATORY_COLS = `id, title, artist, album, year, genres, genre, duration_sec,
  moods, energy, source, confidence, bpm, musical_key, analysis_confidence,
  loudness_lufs, pace_json, vocal_ranges_json, map_x, map_y, explicit_status,
  ${ERA_YEAR_SQL} AS era_year,
  ${SQL_TAIL_VOCAL_RANGES} AS tail_vocal_ranges_json`;

type ObservatorySourceRow = TrackRow & { tail_vocal_ranges_json: string | null; era_year: number | null };

function vocalModeFromJson(json: string | null, tailJson: string | null): ObservatoryTrackRow['vocal'] {
  const instrumental = instrumentalFromJson(json, tailJson);
  return instrumental == null ? null : instrumental === 1 ? 'instrumental' : 'vocal';
}

export function rowToObservatory(row: ObservatorySourceRow): ObservatoryTrackRow {
  // ~14 spans, so the mean is cheap; the fat blobs are never selected.
  let paceMean: number | null = null;
  if (row.pace_json) {
    const spans = parsePaceSpans(row.pace_json);
    if (spans && spans.length) paceMean = spans.reduce((a, s) => a + s.value, 0) / spans.length;
  }
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    year: row.year,
    genres: row.genres ? safeParseArray(row.genres) : [],
    genre: row.genre,
    durationSec: row.duration_sec,
    moods: row.moods ? safeParseArray(row.moods) : [],
    energy: row.energy ?? null,
    source: row.source ?? null,
    confidence: row.confidence,
    bpm: row.bpm ?? null,
    musicalKey: row.musical_key ?? null,
    analysisConfidence: row.analysis_confidence ?? null,
    loudnessLufs: row.loudness_lufs ?? null,
    paceMean,
    vocal: vocalModeFromJson(row.vocal_ranges_json, row.tail_vocal_ranges_json),
    mapX: row.map_x ?? null,
    mapY: row.map_y ?? null,
    eraYear: Number.isFinite(row.era_year) && (row.era_year as number) > 0 ? row.era_year : null,
    explicit: row.explicit_status === 'explicit' ? true : row.explicit_status === 'clean' ? false : null,
  };
}

// Every tagged track in one read: the Observatory map needs all nodes at once.
// Ordered by id for a stable layout seed; `limit` caps a huge library and the
// route stamps `truncated`. Separate from filter() so the 200-row browse cap
// can't be confused with this contract.
export function allTagged(limit?: number): ObservatoryTrackRow[] {
  const sql =
    `SELECT ${OBSERVATORY_COLS} FROM tracks WHERE ${SQL_HAS_MOODS} ORDER BY id` +
    (limit && limit > 0 ? ` LIMIT ${Math.floor(limit)}` : '');
  return (requireDb().prepare(sql).all() as ObservatorySourceRow[]).map(rowToObservatory);
}

// Stratified sample of ~`max` rows, proportional per genre (NULL is its own
// partition), each taking its first round(gc/total*max) rows by id, min 1 — so the
// total can exceed `max` and the caller slices. Window functions run over
// (id, genre) ONLY with rows joined back: windowing over `t.*` pushes every fat
// acoustic blob through SQLite's partition sorter (~98s at 200k tracks vs ~1s).
export function allTaggedSampled(max: number, totalTagged: number): ObservatoryTrackRow[] {
  const m = Math.floor(max);
  const total = Math.floor(totalTagged);
  if (m <= 0 || total <= 0) return [];
  const sql = `
    WITH picked(id) AS (
      SELECT id FROM (
        SELECT id, genre,
          ROW_NUMBER() OVER (PARTITION BY genre ORDER BY id) AS __rn,
          COUNT(*)     OVER (PARTITION BY genre)             AS __gc
        FROM tracks
        WHERE ${SQL_HAS_MOODS}
      )
      WHERE __rn <= MAX(1, CAST(ROUND(__gc * 1.0 * ? / ?) AS INTEGER))
    )
    SELECT ${OBSERVATORY_COLS} FROM tracks JOIN picked USING (id)
    ORDER BY id
  `;
  return (requireDb().prepare(sql).all(m, total) as ObservatorySourceRow[]).map(rowToObservatory);
}

// Where a track's file sits, as Navidrome reports it: the one thing that tells
// two copies of the same song apart in the Library (same title, artist, album).
export interface TrackFile {
  id: string;
  filePath: string | null;
  fileSuffix: string | null;
  fileSize: number | null;
  bitRate: number | null;
  durationSec: number | null;
}

export function trackFile(id: string): TrackFile | null {
  const r = requireDb().prepare(
    'SELECT id, file_path, file_suffix, file_size, bit_rate, duration_sec FROM tracks WHERE id = ?',
  ).get(id) as {
    id: string; file_path: string | null; file_suffix: string | null; file_size: number | null;
    bit_rate: number | null; duration_sec: number | null;
  } | undefined;
  return r ? {
    id: r.id, filePath: r.file_path, fileSuffix: r.file_suffix, fileSize: r.file_size,
    bitRate: r.bit_rate, durationSec: r.duration_sec,
  } : null;
}
