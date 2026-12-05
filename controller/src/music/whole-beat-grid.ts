// Verify the complete recording before reusing a grid during preparation and
// before saving new evidence. Playback verifies against the resolved audio.
import { randomUUID } from 'node:crypto';
import { beatGridSourceSchema, wholeTrackBeatGridSchema, type BeatGridSource, type WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import { envStr } from '../util/env.js';
import { requestWholeBeatGrid } from './analyzer.js';
import { getDb, getDbNonce, requireDb } from './library-db.js';

type Preparation =
  | { outcome: 'measured' | 'reused'; grid: WholeTrackBeatGrid }
  | { outcome: 'missing' | 'unavailable' | 'conflict' | 'failed'; reason: string };

interface TrackSnapshot {
  rowId: number;
  bytes: number | null;
  path: string | null;
  revision: string | null;
  gridJson: string | null;
}

function snapshot(trackId: string): TrackSnapshot | undefined {
  return requireDb().prepare(`
    SELECT t.rowid AS rowId, t.file_size AS bytes, t.file_path AS path,
           g.revision, g.grid_json AS gridJson
    FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id WHERE t.id = ?
  `).get(trackId) as TrackSnapshot | undefined;
}

function sameSnapshot(a: TrackSnapshot, b: TrackSnapshot | undefined): boolean {
  return !!b && a.rowId === b.rowId && a.bytes === b.bytes && a.path === b.path && a.revision === b.revision;
}

function parseSavedGrid(gridJson: string | null): WholeTrackBeatGrid | null {
  if (!gridJson) return null;
  try {
    const parsed = wholeTrackBeatGridSchema.safeParse(JSON.parse(gridJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function enabled(): boolean {
  return envStr('ANALYZE_DOWNBEATS', '').toLowerCase() === 'beat-this';
}

// Candidate only. The mixer compares its raw download to source before use.
export function cachedWholeBeatGrid(trackId: string | null | undefined): WholeTrackBeatGrid | null {
  if (!enabled() || !trackId || !getDb()) return null;
  try {
    const row = snapshot(trackId);
    const grid = parseSavedGrid(row?.gridJson ?? null);
    return grid?.status === 'ready' && (row?.bytes == null || row.bytes === grid.source.bytes) ? grid : null;
  } catch {
    return null;
  }
}

const sameSource = (a: BeatGridSource, b?: BeatGridSource) => !!b && a.sha256 === b.sha256 && a.bytes === b.bytes;
const sourceChanged: Preparation = { outcome: 'conflict', reason: 'The recording or its library entry changed during preparation. Try again.' };
let preparing = false;

export async function prepareWholeBeatGrid(trackId: string): Promise<Preparation> {
  if (!enabled()) {
    return { outcome: 'unavailable', reason: 'Beat This is off.' };
  }
  if (preparing) return { outcome: 'conflict', reason: 'A beat grid is already being prepared.' };
  const before = snapshot(trackId);
  if (!before) return { outcome: 'missing', reason: 'This track is not in the library.' };
  const dbNonce = getDbNonce();
  const isCurrent = () => dbNonce === getDbNonce() && sameSnapshot(before, snapshot(trackId));
  const saved = parseSavedGrid(before.gridJson);
  const cached = saved && (before.bytes == null || saved.source.bytes === before.bytes) ? saved : null;

  preparing = true;
  try {
    const answer = await requestWholeBeatGrid(trackId, 'beat_grid', cached?.source);
    if (answer?.status === 'unavailable') {
      return { outcome: 'unavailable', reason: answer.reason ?? 'Beat This is unavailable on the analyzer.' };
    }
    if (answer?.status !== 'ok') return { outcome: 'failed', reason: 'The analyzer could not measure a whole-track beat grid.' };
    if (cached && sameSource(cached.source, beatGridSourceSchema.safeParse(answer.data?.beat_grid_source).data)) {
      return isCurrent() ? { outcome: 'reused', grid: cached } : sourceChanged;
    }

    const parsed = wholeTrackBeatGridSchema.safeParse(answer.data?.whole_beat_grid);
    if (!parsed.success) return { outcome: 'failed', reason: 'The analyzer returned an invalid whole-track beat grid.' };
    const grid = parsed.data;
    if (before.bytes != null && grid.source.bytes !== before.bytes) return sourceChanged;

    // The downloaded bytes were stable during inference. A second fingerprint
    // catches a same-sized replacement on the server before the old job saves.
    const verified = await requestWholeBeatGrid(trackId, 'beat_grid_source');
    if (verified?.status !== 'ok') return { outcome: 'failed', reason: 'Could not verify the current recording.' };
    if (!sameSource(grid.source, beatGridSourceSchema.safeParse(verified.data?.beat_grid_source).data)) return sourceChanged;

    const db = requireDb();
    const gridJson = JSON.stringify(grid);
    const revision = randomUUID();
    const savedGrid = db.transaction(() => {
      if (!isCurrent()) return false;
      db.prepare(`INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET revision = excluded.revision, grid_json = excluded.grid_json`)
        .run(trackId, revision, gridJson);
      return true;
    }).immediate();
    return savedGrid ? { outcome: 'measured', grid } : sourceChanged;
  } finally {
    preparing = false;
  }
}
