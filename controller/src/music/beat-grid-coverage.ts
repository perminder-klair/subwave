// Beat-grid coverage for the Beat Grids panel: how many library tracks hold a
// current whole-track grid, how many of those the small0 model measured (the
// show editor's Hot Mix section), and how many hold a Legacy window grid.
//
// The count reads every track row (the Legacy figure parses bars_json and
// outro_json), so it never runs on the read path. GET /library/beat-grids
// serves the stored figure through beatGridCounts(), null until counted, the
// shape library coverage keeps for the same reason (library-coverage.ts,
// #1570). Only refreshBeatGridCoverage() counts, in the background, when
// something moved the figure:
//   - library.load(): every open (boot, a backup restore, a reset), at once;
//   - a saved grid (whole-beat-grid.ts) and the end of a backfill, debounced,
//     so a backfill writing one grid every few seconds recounts at most twice
//     a minute;
//   - the end of a tagging run, which walks, prunes and analyses.
// The same walk compacts legacy JSON grid rows (format 0) into the current
// blob (beat-grid-codec.ts), 64 rows at a time, writing only where a window
// holds one. Format 1 rows are converted only by the explicit command
// (beat-grid-encoding-cli.ts), so the operator chooses when, and on how many.
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { BEAT_THIS_MODEL_REGISTER, wholeGridModelReadable, type BeatThisModelEntry } from '../schemas/beat-grid.js';
import { encodeWholeBeatGrid } from './beat-grid-codec.js';
import { getDb, getDbNonce } from './library-db.js';

export type BeatGridCounts = { total: number; whole: number; legacy: number; blendOutgoing: number; missing: number; small0: number };

// A grid row counts as done (here and in a normal Backfill) when it was
// measured on the file size the library records and its model file is one the
// register still reads: current or older (schemas/beat-grid.ts). A grid from a
// revoked or unregistered file fails every read, so it counts as missing and a
// normal Backfill measures it again. A row with no model_sha256 keeps the size
// rule alone. Size is the inexpensive staleness check. Preparation and
// playback still validate the complete source fingerprint before accepting a
// grid. Tests pass another register to stand for an upgrade.
export function currentGridSqlFor(models: readonly BeatThisModelEntry[] = BEAT_THIS_MODEL_REGISTER): string {
  const readable = models.filter(e => wholeGridModelReadable(e.model, e.sha256, models)).map(e => `'${e.sha256}'`);
  return `g.track_id IS NOT NULL AND (t.file_size IS NULL OR t.file_size = g.source_bytes)`
    + ` AND (g.model_sha256 IS NULL OR g.model_sha256 IN (${readable.join(', ')}))`;
}
export const CURRENT_GRID_SQL = currentGridSqlFor();
// No current grid, nor a settled answer that the track has no usable one: what
// a Prepare beat grids job takes.
export const MISSING_GRID_SQL = `NOT coalesce((${CURRENT_GRID_SQL}) AND g.status IN ('ready', 'sparse'), 0)`;
export const GRID_LIBRARY_ROWS_SQL = 'FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id';

const DEBOUNCE_MS = 30_000;

let counts: BeatGridCounts | null = null;
let countsNonce = '';
let counting: Promise<void> | null = null;
let again = false;
let timer: NodeJS.Timeout | null = null;

// The stored figure for the open library, or null until it has been counted.
export function beatGridCounts(): BeatGridCounts | null {
  return countsNonce === getDbNonce() ? counts : null;
}

// Compact legacy JSON rows in one rowid window into the current blob.
export function compactLegacyWholeBeatGridRows(afterRowId: number, throughRowId: number): void {
  const db = getDb();
  if (!db || throughRowId <= afterRowId) return;
  const rows = db.prepare(`SELECT g.track_id AS trackId, g.revision, g.grid_json AS gridJson
    FROM whole_track_beat_grids g JOIN tracks t ON t.id = g.track_id
    WHERE t.rowid > ? AND t.rowid <= ? AND g.grid_blob IS NULL AND g.encoding_version = 0
      AND json_valid(g.grid_json)`).all(afterRowId, throughRowId) as Array<{
        trackId: string; revision: string; gridJson: string;
      }>;
  if (!rows.length) return;
  const update = db.prepare(`UPDATE whole_track_beat_grids SET grid_json = '{}', grid_blob = ?, encoding_version = ?
    WHERE track_id = ? AND revision = ? AND grid_blob IS NULL AND encoding_version = 0`);
  db.transaction(() => {
    for (const row of rows) {
      // encodeWholeBeatGrid keeps format 1 for anything format 2 would not
      // read back identical, a legacy row that is not a schema-valid grid
      // included. Format 1 is the parsed value re-serialised, not the row's
      // original bytes: the same value, possibly spelled differently.
      // (The migration stamps format 0 only where json_valid(grid_json), so
      // the parse does not throw.)
      const { blob, encoding } = encodeWholeBeatGrid(JSON.parse(row.gridJson));
      update.run(blob, encoding, row.trackId, row.revision);
    }
  }).immediate();
}

async function countOnce(): Promise<void> {
  const db = getDb();
  const nonce = getDbNonce();
  if (!db) return;
  const next: BeatGridCounts = { total: 0, whole: 0, legacy: 0, blendOutgoing: 0, missing: 0, small0: 0 };
  const window = db.prepare('SELECT rowid FROM tracks WHERE rowid > ? ORDER BY rowid LIMIT 64').pluck();
  const tally = db.prepare(`SELECT count(*) AS total,
      count(CASE WHEN ${CURRENT_GRID_SQL} AND g.status = 'ready' THEN 1 END) AS whole,
      count(CASE WHEN ${CURRENT_GRID_SQL} AND g.status = 'ready' AND g.model = 'small0' THEN 1 END) AS small0,
      count(CASE WHEN ${CURRENT_GRID_SQL} AND g.status = 'ready' AND coalesce(t.duration_sec, 0) > 0
        AND coalesce(CASE WHEN json_valid(t.outro_json) THEN json_extract(t.outro_json, '$.startMs') END, 0) > 0
        AND json_extract(CASE WHEN json_valid(t.outro_json) THEN t.outro_json ELSE '{}' END, '$.startMs') < t.duration_sec * 1000
        THEN 1 END) AS blendOutgoing,
      count(CASE WHEN ${MISSING_GRID_SQL} THEN 1 END) AS missing,
      count(CASE WHEN json_array_length(CASE WHEN json_valid(t.bars_json) THEN t.bars_json END) > 0
        OR json_array_length(CASE WHEN json_valid(t.outro_json) THEN t.outro_json END, '$.bars') > 0 THEN 1 END) AS legacy
      ${GRID_LIBRARY_ROWS_SQL} WHERE t.rowid > ? AND t.rowid <= ?`);
  let from = 0;
  for (;;) {
    await yieldTurn();
    if (db !== getDb() || nonce !== getDbNonce()) return;
    const to = (window.all(from) as number[]).at(-1);
    if (to == null) break;
    const chunk = tally.get(from, to) as BeatGridCounts;
    next.total += chunk.total;
    next.whole += chunk.whole;
    next.legacy += chunk.legacy;
    next.blendOutgoing += chunk.blendOutgoing;
    next.missing += chunk.missing;
    next.small0 += chunk.small0;
    compactLegacyWholeBeatGridRows(from, to);
    from = to;
  }
  counts = next;
  countsNonce = nonce;
}

// Count now. One walk at a time: a call during a walk runs one more after it,
// so a change the running walk had already passed is still counted.
export function refreshBeatGridCoverage(): Promise<void> {
  if (counting) {
    again = true;
    return counting;
  }
  counting = (async () => {
    try {
      do {
        again = false;
        await countOnce();
      } while (again);
    } catch (error) {
      console.warn('[beat-grid] coverage count failed', error);
    } finally {
      counting = null;
    }
  })();
  return counting;
}

// Count in the background: at once for a library open, otherwise after the
// debounce, so a run of grid writes costs one walk.
export function requestBeatGridCoverageRefresh(opts: { now?: boolean } = {}): void {
  if (opts.now) {
    if (timer) clearTimeout(timer);
    timer = null;
    void refreshBeatGridCoverage();
    return;
  }
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void refreshBeatGridCoverage();
  }, DEBOUNCE_MS);
  timer.unref();
}
