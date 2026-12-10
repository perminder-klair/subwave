// Verify the complete recording before reusing a grid during preparation and
// before saving new evidence. Playback verifies against the resolved audio.
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { logEvent } from '../observability/events.js';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import * as settings from '../settings.js';
import { beatGridSourceSchema, wholeTrackBeatGridSchema, type BeatGridSource, type WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import { envStr } from '../util/env.js';
import { requestWholeBeatGrid, type BeatGridDevice } from './analyzer.js';
import { analyzerJobActive, claimAnalyzerJob, releaseAnalyzerJob } from './analyzer-job-slot.js';
import { getDb, getDbNonce, requireDb } from './library-db.js';
import * as subsonic from './subsonic.js';

type Preparation =
  | { outcome: 'measured' | 'reused'; grid: WholeTrackBeatGrid; device?: 'cpu' | 'gpu'; fallbackReason?: string }
  | { outcome: 'conflict'; code: ConflictCode; reason: string }
  | { outcome: 'missing' | 'unavailable' | 'failed'; reason: string };

// Why a preparation could not run or could not be saved. Callers branch on the
// code; `reason` is the operator-facing text and may change.
//   grid-busy   another grid preparation holds the slot
//   stems-busy  a pick-time stem separation holds the analyzer
//   changed     the track row or recording moved during preparation
//   size        the measured recording's size is not the library's
export type ConflictCode = 'grid-busy' | 'stems-busy' | 'changed' | 'size';

interface TrackSnapshot {
  rowId: number;
  bytes: number | null;
  path: string | null;
  title: string | null;
  revision: string | null;
  gridJson: string | null;
  gridBlob: Buffer | null;
  encodingVersion: number | null;
  sourceBytes: number | null;
}

function snapshot(trackId: string): TrackSnapshot | undefined {
  return requireDb().prepare(`
    SELECT t.rowid AS rowId, t.file_size AS bytes, t.file_path AS path, t.title,
           g.revision, g.grid_json AS gridJson, g.grid_blob AS gridBlob,
           g.encoding_version AS encodingVersion, g.source_bytes AS sourceBytes
    FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id WHERE t.id = ?
  `).get(trackId) as TrackSnapshot | undefined;
}

function sameSnapshot(a: TrackSnapshot, b: TrackSnapshot | undefined): boolean {
  return !!b && a.rowId === b.rowId && a.bytes === b.bytes && a.path === b.path
    && a.title === b.title && a.revision === b.revision;
}

function parseSavedGrid(gridJson: string | null, gridBlob: Buffer | null, encodingVersion: number | null): WholeTrackBeatGrid | null {
  try {
    const json = gridBlob && encodingVersion === 1
      ? inflateRawSync(gridBlob).toString('utf8')
      : gridJson;
    if (!json) return null;
    const parsed = wholeTrackBeatGridSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function wholeBeatGridEnabled(): boolean {
  return settings.get().audio.wholeTrackBeatGrids
    ?? envStr('ANALYZE_DOWNBEATS', '').trim().toLowerCase() === 'beat-this';
}

// The analyzer reads in this container, so this is findLibraryFile(), never
// getLocalPath(), whose proof is the mixer's. A file at another size is not
// the recording the library row describes: the URL route measures that one.
function localAudioPath(row: TrackSnapshot | undefined, trackId: string): string | null {
  if (!row?.path || row.bytes == null || !row.title) return null;
  const path = subsonic.findLibraryFile({ id: trackId, path: row.path, size: row.bytes, title: row.title });
  if (!path) return null;
  try {
    return statSync(path).size === row.bytes ? path : null;
  } catch {
    return null;
  }
}

function savedGridFor(row: TrackSnapshot | undefined): WholeTrackBeatGrid | null {
  const grid = row && parseSavedGrid(row.gridJson, row.gridBlob, row.encodingVersion);
  return grid && (row?.bytes == null || row.bytes === grid.source.bytes)
    && (row?.sourceBytes == null || row.sourceBytes === grid.source.bytes) ? grid : null;
}

// Candidate only. The mixer compares its raw download to source before use.
export function cachedWholeBeatGrid(trackId: string | null | undefined): WholeTrackBeatGrid | null {
  if (!wholeBeatGridEnabled() || !trackId || !getDb()) return null;
  try {
    const grid = savedGridFor(snapshot(trackId));
    return grid?.status === 'ready' ? grid : null;
  } catch {
    return null;
  }
}

// Compact legacy JSON a small rowid window at a time during the library scan.
export function compactLegacyWholeBeatGridRows(afterRowId: number, throughRowId: number): void {
  const db = getDb();
  if (!db || throughRowId <= afterRowId) return;
  const rows = db.prepare(`SELECT g.track_id AS trackId, g.revision, g.grid_json AS gridJson
    FROM whole_track_beat_grids g JOIN tracks t ON t.id = g.track_id
    WHERE t.rowid > ? AND t.rowid <= ? AND g.grid_blob IS NULL AND g.encoding_version = 0
      AND json_valid(g.grid_json)`).all(afterRowId, throughRowId) as Array<{
        trackId: string; revision: string; gridJson: string;
      }>;
  const update = db.prepare(`UPDATE whole_track_beat_grids SET grid_json = '{}', grid_blob = ?, encoding_version = 1
    WHERE track_id = ? AND revision = ? AND grid_blob IS NULL AND encoding_version = 0`);
  db.transaction(() => {
    for (const row of rows) update.run(deflateRawSync(Buffer.from(row.gridJson)), row.trackId, row.revision);
  }).immediate();
}

const sameSource = (a: BeatGridSource, b?: BeatGridSource) => !!b && a.sha256 === b.sha256 && a.bytes === b.bytes;
const sourceChanged: Preparation = { outcome: 'conflict', code: 'changed', reason: 'The recording or its library entry changed during preparation. Try again.' };
let preparing = false;
const backgroundRetries = new Map<string, { row: TrackSnapshot; dbNonce: string; after: number }>();

// Limit speculative work to ordinary recordings. Explicit preparation still
// accepts longer tracks. Both paths share the same preparation slot.
const MAX_BACKGROUND_TRACK_SEC = 15 * 60;
const MAX_BACKGROUND_TRACK_BYTES = 128 * 1024 * 1024;
const BACKGROUND_RETRY_MS = 30 * 60_000;
const MAX_BACKGROUND_RETRIES = 512;

export async function prepareQueuedWholeBeatGrid(
  tracks: readonly ({ id?: string | null; duration?: number | null } | undefined)[],
): Promise<void> {
  if (!wholeBeatGridEnabled() || preparing || analyzerJobActive('pick-time-stems') || !getDb()) return;
  const dbNonce = getDbNonce();
  for (const track of tracks) {
    if (!track?.id || !track.duration || track.duration < 0 || track.duration > MAX_BACKGROUND_TRACK_SEC) continue;
    const row = snapshot(track.id);
    if (!row || (row.bytes ?? 0) > MAX_BACKGROUND_TRACK_BYTES || savedGridFor(row)) continue;
    const trackId = track.id;
    const retry = backgroundRetries.get(trackId);
    if (retry && retry.dbNonce === dbNonce && sameSnapshot(retry.row, row) && Date.now() < retry.after) continue;
    backgroundRetries.delete(trackId);
    const startedAt = new Date().toISOString();
    const started = performance.now();
    logEvent('beatGrid.backgroundStarted', { trackId, startedAt });
    let result: Preparation;
    try {
      result = await prepareWholeBeatGrid(trackId, settings.get().audio.beatGridPickTimeDevice);
    } catch {
      result = { outcome: 'failed', reason: 'Background beat-grid preparation request failed.' };
    }
    logEvent('beatGrid.backgroundFinished', {
      trackId, startedAt, elapsedMs: Math.round(performance.now() - started),
      outcome: result.outcome,
      gridStatus: 'grid' in result ? result.grid.status : null,
      device: 'device' in result ? result.device : null,
      fallbackReason: 'fallbackReason' in result ? result.fallbackReason : null,
      reason: 'reason' in result ? result.reason : null,
    });
    if (result.outcome !== 'measured' && result.outcome !== 'reused') {
      if (result.outcome === 'conflict' && result.code === 'stems-busy') return;
      backgroundRetries.set(trackId, { row, dbNonce, after: Date.now() + BACKGROUND_RETRY_MS });
      if (backgroundRetries.size > MAX_BACKGROUND_RETRIES) {
        const oldest = backgroundRetries.keys().next().value;
        if (oldest !== undefined) backgroundRetries.delete(oldest);
      }
    }
    return;
  }
}

export async function prepareWholeBeatGrid(trackId: string, device: BeatGridDevice = 'auto', refresh = false): Promise<Preparation> {
  if (!wholeBeatGridEnabled()) {
    return { outcome: 'unavailable', reason: 'Beat This is off.' };
  }
  if (preparing) return { outcome: 'conflict', code: 'grid-busy', reason: 'A beat grid is already being prepared.' };
  const before = snapshot(trackId);
  if (!before) return { outcome: 'missing', reason: 'This track is not in the library.' };
  const dbNonce = getDbNonce();
  const isCurrent = () => dbNonce === getDbNonce() && sameSnapshot(before, snapshot(trackId));
  const cached = refresh ? null : savedGridFor(before);
  const path = localAudioPath(before, trackId);

  preparing = true;
  try {
    if (!claimAnalyzerJob('beat-grid')) {
      return { outcome: 'conflict', code: 'stems-busy', reason: 'The analyzer is busy with pick-time stem separation.' };
    }
    let answer;
    try {
      answer = await requestWholeBeatGrid(trackId, 'beat_grid', cached?.source, device, path ?? undefined);
    } finally {
      releaseAnalyzerJob('beat-grid');
    }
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
    if (before.bytes != null && grid.source.bytes !== before.bytes) {
      return { outcome: 'conflict', code: 'size', reason: `The library records ${before.bytes} bytes and the current stream has ${grid.source.bytes} bytes.` };
    }

    // The worker fingerprints the exact local copy it measured and rechecks a
    // shared path after inference. Playback verifies the same digest on air.
    const db = requireDb();
    const gridBlob = deflateRawSync(Buffer.from(JSON.stringify(grid)));
    const revision = randomUUID();
    const measuredAt = new Date().toISOString();
    const savedGrid = db.transaction(() => {
      if (!isCurrent()) return false;
      db.prepare(`INSERT INTO whole_track_beat_grids
        (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes, model, model_sha256, measured_at)
        VALUES (?, ?, '{}', ?, 1, ?, ?, ?, ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET revision = excluded.revision, grid_json = '{}',
          grid_blob = excluded.grid_blob, encoding_version = excluded.encoding_version,
          status = excluded.status, source_bytes = excluded.source_bytes, model = excluded.model,
          model_sha256 = excluded.model_sha256, measured_at = excluded.measured_at`)
        .run(trackId, revision, gridBlob, grid.status, grid.source.bytes, grid.model, grid.modelSha256, measuredAt);
      return true;
    }).immediate();
    const measuredDevice = answer.data?.beat_grid_device;
    const fallbackReason = answer.data?.beat_grid_fallback_reason;
    return savedGrid ? {
      outcome: 'measured', grid,
      ...(measuredDevice === 'cpu' || measuredDevice === 'gpu' ? { device: measuredDevice } : {}),
      ...(typeof fallbackReason === 'string' && fallbackReason ? { fallbackReason } : {}),
    } : sourceChanged;
  } finally {
    preparing = false;
  }
}
