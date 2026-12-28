// Verify the complete recording before reusing a grid during preparation and
// before saving new evidence. Playback verifies against the resolved audio.
import { createHash, randomUUID } from 'node:crypto';
import { stemBeatsCueSchema, stemBeatsCuesSchema, parseStemBeatsEvidence, type StemBeatsEvidence } from './stem-beats-evidence.js';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { statSync } from 'node:fs';
import { logEvent } from '../observability/events.js';
import * as settings from '../settings.js';
import { beatGridSourceSchema, wholeTrackBeatGridSchema, type BeatGridSource, type WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import { analyzeFacets, tailWindowFor, requestStemBeatsCues, requestWholeBeatGrid, requestCueEnrichment, requestCueSource, cueEnrichmentCapability, CueDispatchError, cueSessionRetired, cueSessionSettled, type BeatGridDevice } from './analyzer.js';
import { quietOnlyEnabled } from './analyze-quiet-pure.js';
import { bulkPassRunning } from './tagger-lock.js';
import {
  analyzerJobActive,
  analyzerJobWaiting,
  anyAnalyzerJobActive,
  reserveRequiredAnalyzerTurn,
  cancelAnalyzerJobWait,
  claimAnalyzerJob,
  prioritizeAnalyzerJob,
  releaseAnalyzerJob,
} from './analyzer-job-slot.js';
import { decodeWholeBeatGrid, encodeWholeBeatGrid } from './beat-grid-codec.js';
import { stemBeatsDanceGenres } from './stem-beats-eligibility.js';
import { getDb, getDbNonce, getTrack, getTrackLite, placedTailVersion, requireDb, stemBeatsCuesReady, writeFacetResults } from './library-db.js';
import { clearTransitionRefreshDue } from './library-db/tracks.js';
import { requestBeatGridCoverageRefresh } from './beat-grid-coverage.js';
import * as subsonic from './subsonic.js';
import { bindBlendRetag } from './library-db/blend-retag.js';
import { servedFilter } from './held-rows.js';
import { tryClaimCueEnrichment } from './analyzer-job-slot.js';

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
//   coverage    too few usable markers for a Stem Beats scan
export type ConflictCode = 'coverage' | 'grid-busy' | 'stems-busy' | 'changed' | 'size';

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
  hasCurrentCues: number;
  transitionRefreshDue: number;
}

const CUE_POLICY = 3;
const CURRENT_CUES_EXISTS = `EXISTS(
  SELECT 1 FROM stem_beats_cues c WHERE c.track_id = t.id AND c.grid_revision = g.revision
    AND CASE WHEN json_valid(c.cues_json) THEN json_extract(c.cues_json, '$.cuePolicy') = ${CUE_POLICY}
      AND json_type(c.cues_json, '$.incoming') = 'array'
      AND json_type(c.cues_json, '$.outgoing') = 'array' ELSE 0 END)`;
// Whether track t holds current cues for its grid g, as SQL. 0 while the cue
// table does not exist yet (stemBeatsCuesReady), so grid reads never fail on it.
export function currentCuesSql(): string {
  return stemBeatsCuesReady() ? CURRENT_CUES_EXISTS : '0';
}

function snapshot(trackId: string): TrackSnapshot | undefined {
  return requireDb().prepare(`
    SELECT t.rowid AS rowId, t.file_size AS bytes, t.file_path AS path, t.title,
           g.revision, g.grid_json AS gridJson, g.grid_blob AS gridBlob,
           g.encoding_version AS encodingVersion, g.source_bytes AS sourceBytes,
           ${currentCuesSql()} AS hasCurrentCues,
           t.transition_refresh_due AS transitionRefreshDue
    FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id WHERE t.id = ?
  `).get(trackId) as TrackSnapshot | undefined;
}

function sameSnapshot(a: TrackSnapshot, b: TrackSnapshot | undefined): boolean {
  return !!b && a.rowId === b.rowId && a.bytes === b.bytes && a.path === b.path
    && a.title === b.title && a.revision === b.revision;
}

// The stored grid through the one decoder (beat-grid-codec.ts: formats 0, 1
// and 2), then the schema.
export function parseSavedGrid(gridJson: string | null, gridBlob: Buffer | null, encodingVersion: number | null): WholeTrackBeatGrid | null {
  try {
    const raw = decodeWholeBeatGrid(gridJson, gridBlob, encodingVersion);
    if (raw == null) return null;
    const parsed = wholeTrackBeatGridSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Whole-track grids (preparation and on-air timing) are the operator's own
// switch, off unless audio.wholeTrackBeatGrids is set on. ANALYZE_DOWNBEATS
// opts the analyzer's head and tail window grids in to Beat This and never
// turns this on: a station that tried window grids has not asked for new
// timing on air.
export function wholeBeatGridEnabled(): boolean {
  return settings.get().audio.wholeTrackBeatGrids === true;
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

function savedGridFor(
  row: Pick<TrackSnapshot, 'gridJson' | 'gridBlob' | 'encodingVersion' | 'bytes' | 'sourceBytes'> | undefined,
): WholeTrackBeatGrid | null {
  const grid = row && parseSavedGrid(row.gridJson, row.gridBlob, row.encodingVersion);
  return grid && (row?.bytes == null || row.bytes === grid.source.bytes)
    && (row?.sourceBytes == null || row.sourceBytes === grid.source.bytes) ? grid : null;
}

// Candidate only. The mixer compares its raw download to source before use.
export function cachedWholeBeatGrid(trackId: string | null | undefined): WholeTrackBeatGrid | null {
  return cachedWholeBeatGridEvidence(trackId)?.grid ?? null;
}

export function cachedWholeBeatGridEvidence(trackId: string | null | undefined): { grid: WholeTrackBeatGrid; revision: string | null; filePath?: string | null } | null {
  if (!wholeBeatGridEnabled() || !trackId || !getDb()) return null;
  try {
    const row = snapshot(trackId);
    const grid = savedGridFor(row);
    return grid?.status === 'ready' ? { grid, revision: row?.revision ?? null, filePath: row?.path } : null;
  } catch {
    return null;
  }
}

const sameSource = (a: BeatGridSource, b?: Pick<BeatGridSource, 'sha256' | 'bytes'>) => !!b && a.sha256 === b.sha256 && a.bytes === b.bytes;
const sourceChanged: Extract<Preparation, { outcome: 'conflict' }> = { outcome: 'conflict', code: 'changed', reason: 'The recording or its library entry changed during preparation. Try again.' };
function analyzerConflict(): Extract<Preparation, { outcome: 'conflict' }> {
  if (analyzerJobWaiting('pick-time-grid')) {
    return { outcome: 'conflict', code: 'grid-busy', reason: 'The analyzer is reserved for a pick-time grid upgrade.' };
  }
  if (analyzerJobActive('pick-time-stems')) {
    return { outcome: 'conflict', code: 'stems-busy', reason: 'The analyzer is busy with pick-time stem separation.' };
  }
  return { outcome: 'conflict', code: 'grid-busy', reason: 'The analyzer is busy with another analysis job.' };
}

let preparing = false;
let preparingPairEvidence = false;
const backgroundRetries = new Map<string, { row: TrackSnapshot; dbNonce: string; after: number }>();

// Limit speculative work to ordinary recordings. Explicit preparation still
// accepts longer tracks. Both paths share the same preparation slot.
const MAX_BACKGROUND_TRACK_SEC = 15 * 60;
const MAX_BACKGROUND_TRACK_BYTES = 128 * 1024 * 1024;
const BACKGROUND_RETRY_MS = 30 * 60_000;
const MAX_BACKGROUND_RETRIES = 512;
type QueuedBeatGridTrack = { id?: string | null; title?: string | null; artist?: string | null; duration?: number | null } | undefined;

function firstQueuedGridUpgrade(
  tracks: readonly QueuedBeatGridTrack[],
  dbNonce: string,
): QueuedBeatGridTrack {
  return tracks.find(track => {
    if (!track?.id || !track.duration || track.duration < 0 || track.duration > MAX_BACKGROUND_TRACK_SEC) return false;
    const row = snapshot(track.id);
    if (!row || (row.bytes ?? 0) > MAX_BACKGROUND_TRACK_BYTES
      || (row.transitionRefreshDue !== 1 && savedGridFor(row))) return false;
    const retry = backgroundRetries.get(track.id);
    return !(retry && retry.dbNonce === dbNonce && sameSnapshot(retry.row, row) && Date.now() < retry.after);
  });
}

function queuedPreparationDue(tracks: readonly QueuedBeatGridTrack[], nonce: string): boolean {
  if (firstQueuedGridUpgrade(tracks, nonce)) return true;
  if (!settings.get().transitions.stemMixes) return false;
  return tracks.some(t => {
    if (!t?.id || !t.duration || t.duration < 0 || t.duration > MAX_BACKGROUND_TRACK_SEC) return false;
    const row = snapshot(t.id);
    const grid = row && savedGridFor(row);
    const retry = backgroundRetries.get(t.id);
    return !!row && (row.bytes ?? 0) <= MAX_BACKGROUND_TRACK_BYTES && !!grid && hasCueCoverage(grid)
      && !row.hasCurrentCues && !(retry?.dbNonce === nonce && sameSnapshot(retry.row, row) && Date.now() < retry.after);
  });
}

function preparationBusy(result: Preparation | StemBeatsCuePreparation): boolean {
  return result.outcome === 'conflict' && (result.code === 'grid-busy' || result.code === 'stems-busy');
}

/** Reserve the next analyzer turn when a queued track needs its first grid. */
export function prioritizeQueuedWholeBeatGrid(
  tracks: readonly QueuedBeatGridTrack[],
): boolean {
  if (preparingPairEvidence) return false;
  cancelAnalyzerJobWait('pick-time-grid');
  if (!wholeBeatGridEnabled() || bulkPassRunning() || !getDb()) return false;
  if (!queuedPreparationDue(tracks, getDbNonce())) return false;
  prioritizeAnalyzerJob('pick-time-grid');
  return true;
}

export async function prepareQueuedWholeBeatGrid(
  tracks: readonly QueuedBeatGridTrack[],
  log?: (kind: 'mix' | 'warn', message: string) => void,
): Promise<'idle' | void> {
  if (preparingPairEvidence) return;
  cancelAnalyzerJobWait('pick-time-grid');
  if (!wholeBeatGridEnabled() || !getDb()) return;
  const dbNonce = getDbNonce();
  // A stem mix holds the analyzer for half a minute and more. Trying anyway
  // fails at once and is tried again on every tick, a warning each time.
  if (preparing || anyAnalyzerJobActive()) {
    if (queuedPreparationDue(tracks, dbNonce)) prioritizeAnalyzerJob('pick-time-grid');
    return;
  }
  const prepareCues = settings.get().transitions.stemMixes;
  const gridUpgrade = firstQueuedGridUpgrade(tracks, dbNonce);
  const orderedTracks = gridUpgrade ? [gridUpgrade, ...tracks.filter(track => track !== gridUpgrade)] : tracks;
  for (const track of orderedTracks) {
    if (!track?.id || !track.duration || track.duration < 0 || track.duration > MAX_BACKGROUND_TRACK_SEC) continue;
    const row = snapshot(track.id);
    if (!row || (row.bytes ?? 0) > MAX_BACKGROUND_TRACK_BYTES) continue;
    const trackId = track.id;
    const refreshDue = row.transitionRefreshDue === 1;
    const grid = refreshDue ? null : savedGridFor(row);
    if (grid) {
      if (!prepareCues || row.hasCurrentCues
        || !hasCueCoverage(grid)) continue;
    }
    const retry = backgroundRetries.get(trackId);
    if (retry && retry.dbNonce === dbNonce && sameSnapshot(retry.row, row) && Date.now() < retry.after) continue;
    backgroundRetries.delete(trackId);
    const startedAt = new Date().toISOString();
    const started = performance.now();
    const trackLabel = [track.title, track.artist].filter(Boolean).join(' — ') || trackId;
    const taskLabel = grid ? 'Stem Beats cues' : 'whole-track beat grid';
    log?.('mix', `${taskLabel}: preparing ${trackLabel}`);
    logEvent(grid ? 'stemBeats.backgroundStarted' : 'beatGrid.backgroundStarted', { trackId, startedAt });
    let result: Preparation | StemBeatsCuePreparation;
    try {
      result = grid
        ? await prepareStemBeatsCues(trackId)
        : await prepareWholeBeatGrid(trackId, settings.get().audio.beatGridPickTimeDevice, refreshDue, 'pick-time-grid');
    } catch {
      result = { outcome: 'failed', reason: 'Background analysis request failed.' };
    }
    if (preparationBusy(result)) {
      prioritizeAnalyzerJob('pick-time-grid');
      return;
    }
    logEvent(grid ? 'stemBeats.backgroundFinished' : 'beatGrid.backgroundFinished', {
      trackId, startedAt, elapsedMs: Math.round(performance.now() - started),
      outcome: result.outcome,
      gridStatus: 'grid' in result ? result.grid.status : null,
      device: 'device' in result ? result.device : null,
      fallbackReason: 'fallbackReason' in result ? result.fallbackReason : null,
      reason: 'reason' in result ? result.reason : null,
    });
    const elapsedSec = ((performance.now() - started) / 1000).toFixed(1);
    if ('cues' in result) {
      const incoming = result.cues.incoming.length;
      const outgoing = result.cues.outgoing.length;
      log?.('mix', incoming || outgoing
        ? `Stem Beats cues ready for ${trackLabel} (${incoming} incoming, ${outgoing} outgoing; ${elapsedSec}s)`
        : `Stem Beats cue scan found no cues for ${trackLabel} (${elapsedSec}s)`);
    } else if ('grid' in result && (result.outcome === 'measured' || result.outcome === 'reused')) {
      log?.('mix', `Whole-track beat grid ${result.grid.status} for ${trackLabel}${'device' in result && result.device ? ` (${result.device})` : ''} (${elapsedSec}s)`);
    } else {
      const task = grid ? 'Stem Beats cue prep' : 'Whole-track beat grid';
      log?.('warn', `${task} unavailable for ${trackLabel}: ${'reason' in result ? result.reason : 'unexpected analyzer response'} (${elapsedSec}s)`);
    }
    // Match the library batch sequence on the first pick-time encounter:
    // save the grid, then fit cues when enabled and eligible. Stem Blend has
    // no separate per-track analyzer pass; the grid is its prep.
    let cuesRefreshed = false;
    if (!grid && prepareCues && 'grid' in result
      && (result.outcome === 'measured' || result.outcome === 'reused')
      && hasCueCoverage(result.grid)) {
      const cuesStartedAt = new Date().toISOString();
      const cuesStarted = performance.now();
      log?.('mix', `Stem Beats cues: preparing ${trackLabel}`);
      logEvent('stemBeats.backgroundStarted', { trackId, startedAt: cuesStartedAt });
      let cues: StemBeatsCuePreparation;
      try {
        cues = await prepareStemBeatsCues(trackId, false, 'pick-time-grid');
      } catch {
        cues = { outcome: 'failed', reason: 'Background cue analysis request failed.' };
      }
      if (preparationBusy(cues)) {
        prioritizeAnalyzerJob('pick-time-grid');
        return;
      }
      const cuesElapsedMs = Math.round(performance.now() - cuesStarted);
      const totalElapsedMs = Math.round(performance.now() - started);
      logEvent('stemBeats.backgroundFinished', {
        trackId, startedAt: cuesStartedAt, elapsedMs: cuesElapsedMs, totalElapsedMs,
        outcome: cues.outcome,
        incoming: 'cues' in cues ? cues.cues.incoming.length : null,
        outgoing: 'cues' in cues ? cues.cues.outgoing.length : null,
        reason: 'reason' in cues ? cues.reason : null,
      });
      const cuesElapsedSec = (cuesElapsedMs / 1000).toFixed(1);
      const totalElapsedSec = (totalElapsedMs / 1000).toFixed(1);
      if ('cues' in cues) {
        cuesRefreshed = true;
        const incoming = cues.cues.incoming.length;
        const outgoing = cues.cues.outgoing.length;
        log?.('mix', incoming || outgoing
          ? `Stem Beats cues ready for ${trackLabel} (${incoming} incoming, ${outgoing} outgoing; ${cuesElapsedSec}s cues, ${totalElapsedSec}s total prep)`
          : `Stem Beats cue scan found no cues for ${trackLabel} (${cuesElapsedSec}s cues, ${totalElapsedSec}s total prep)`);
      } else {
        log?.('warn', `Stem Beats cue prep unavailable for ${trackLabel}: ${cues.reason} (${cuesElapsedSec}s cues, ${totalElapsedSec}s total prep)`);
      }
      if (cues.outcome !== 'measured' && cues.outcome !== 'reused') {
        if (analyzerJobWaiting('pick-time-grid')) return;
        if (cues.outcome === 'conflict' && cues.code === 'stems-busy') return;
        backgroundRetries.set(trackId, { row, dbNonce, after: Date.now() + BACKGROUND_RETRY_MS });
        if (backgroundRetries.size > MAX_BACKGROUND_RETRIES) {
          const oldest = backgroundRetries.keys().next().value;
          if (oldest !== undefined) backgroundRetries.delete(oldest);
        }
      }
    }
    if (refreshDue && 'grid' in result && (result.outcome === 'measured' || result.outcome === 'reused')) {
      const needsCues = prepareCues && hasCueCoverage(result.grid);
      if (!needsCues || cuesRefreshed) clearTransitionRefreshDue(trackId);
    }
    if (result.outcome !== 'measured' && result.outcome !== 'reused') {
      if (analyzerJobWaiting('pick-time-grid')) return;
      if (result.outcome === 'conflict' && result.code === 'stems-busy') return;
      backgroundRetries.set(trackId, { row, dbNonce, after: Date.now() + BACKGROUND_RETRY_MS });
      if (backgroundRetries.size > MAX_BACKGROUND_RETRIES) {
        const oldest = backgroundRetries.keys().next().value;
        if (oldest !== undefined) backgroundRetries.delete(oldest);
      }
    }
    return;
  }
  // No grid or cue work this tick. Lower priority work may now try the slot.
  return 'idle';
}

// Failed opportunistic requests cool down while the same recording is queued.
const tailRepairRetry = new Map<string, { revision: string | null; after: number }>();

function selectedTailDue(id: string, row: TrackSnapshot): boolean {
  const grid = savedGridFor(row);
  const track = getTrack(id);
  const old = track?.outro?.gridProvenance?.source;
  const retry = tailRepairRetry.get(id);
  return !!grid && grid.status === 'ready' && !!old?.complete && !!tailWindowFor(track)
    && !sameSource(grid.source, old) && !(retry?.revision === row.revision && retry.after > Date.now());
}

async function repairSelectedTail(id: string, deadlineMs: number, canContinue: () => boolean): Promise<void> {
  const row = snapshot(id);
  const grid = row && savedGridFor(row);
  const track = getTrack(id);
  const old = track?.outro?.gridProvenance?.source;
  const window = tailWindowFor(track);
  if (!row || !grid || grid.status !== 'ready' || !old?.complete || !window
      || (old.sha256 === grid.source.sha256 && old.bytes === grid.source.bytes)) return;
  const retry = tailRepairRetry.get(id);
  if (retry?.revision === row.revision && retry.after > Date.now()) return;
  if (!canContinue() || !claimAnalyzerJob('pick-time-grid')) return;
  let repaired = false;
  try {
    const answer = await analyzeFacets(id, { facets: ['tail'], skipTrackBpm: true, tailWindow: window,
      tailVocals: false, deadlineMs });
    const cell = answer.facets.tail;
    const r = cell?.result;
    const source = r?.outro?.gridProvenance?.source;
    if (!canContinue() || cell?.status !== 'ok' || !r?.tailPlaced || !source?.complete
      || source.sha256 !== grid.source.sha256 || source.bytes !== grid.source.bytes
      || !sameSnapshot(row, snapshot(id))) return;
    writeFacetResults(id, { source: 'url', preserveTailTempo: true, tail: {
      outro: r.outro, tailSilenceMs: r.tailSilenceMs, tailStartMs: r.tailStartMs,
      version: placedTailVersion(r.outro, r.tailCurveUnavailable),
    } });
    repaired = true;
    tailRepairRetry.delete(id);
  } finally {
    if (!repaired) {
      if (tailRepairRetry.size >= 500) tailRepairRetry.clear();
      tailRepairRetry.set(id, { revision: row.revision, after: Date.now() + 300_000 });
    }
    releaseAnalyzerJob('pick-time-grid');
  }
}

/** Fill only missing evidence for the selected pair before attempting a stem
 *  render: both grids first, then the Stem Beats cues, which `cuesNeeded`
 *  (asked once the grids are in) skips for a pair left to Stem Blend. */
export async function prepareStemPairEvidence(
  tracks: readonly QueuedBeatGridTrack[],
  deadlineMs: number,
  stillAdjacent: () => boolean,
  log?: (kind: 'mix' | 'warn', message: string) => void,
  cuesNeeded?: () => boolean,
): Promise<void> {
  const automaticPrepPaused = () => {
    const audio = settings.get().audio;
    return audio.beatGridBackgroundPaused || quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio);
  };
  if (preparingPairEvidence || !wholeBeatGridEnabled() || !getDb() || bulkPassRunning() || automaticPrepPaused()) return;
  if (!settings.get().transitions.stemMixes) return;
  const canContinue = () => Date.now() < deadlineMs && stillAdjacent() && !bulkPassRunning()
    && !automaticPrepPaused();
  const fitCues = tracks.every(track => !!track?.id);

  preparingPairEvidence = true;
  try {
    const label = (track: NonNullable<QueuedBeatGridTrack>) => track.title ?? track.id;
    // Runs RUN for each track whose row is still DUE, one at a time.
    const prepare = async (due: (row: TrackSnapshot, id: string) => boolean,
      run: (track: NonNullable<QueuedBeatGridTrack>, id: string) => Promise<void>, selected = tracks) => {
      for (const track of selected) {
        if (!canContinue()) return;
        if (!track?.id) continue;
        const id = track.id;
        const duration = track.duration || getTrackLite(id)?.durationSec;
        if (!duration || duration < 0 || duration > MAX_BACKGROUND_TRACK_SEC) continue;
        const row = snapshot(id);
        if (!row || (row.bytes ?? 0) > MAX_BACKGROUND_TRACK_BYTES || !due(row, id)) continue;
        const release = reserveRequiredAnalyzerTurn();
        try {
          while (canContinue() && (preparing || anyAnalyzerJobActive())) await delay(100);
          if (!canContinue()) return;
          const current = snapshot(id);
          if (current && due(current, id)) await run(track, id);
        } finally {
          release();
        }
      }
    };
    await prepare(row => !savedGridFor(row), async (track, id) => {
      const started = performance.now();
      const result = await prepareWholeBeatGrid(id, settings.get().audio.beatGridPickTimeDevice, false, 'pick-time-grid', deadlineMs);
      if ('grid' in result) {
        log?.('mix', `Whole-track beat grid ${result.grid.status} for ${label(track)} (${((performance.now() - started) / 1000).toFixed(1)}s, selected pair)`);
      }
    });
    // Only the outgoing tail participates in this pair's Blend decision.
    const outgoing = tracks[0]?.id;
    if (outgoing && canContinue()) {
      try { await prepare((row, id) => selectedTailDue(id, row),
        async (_, id) => repairSelectedTail(id, deadlineMs, canContinue), [tracks[0]]); }
      catch (error) { log?.('warn', `Stem Blend tail preparation deferred: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (!fitCues || cuesNeeded?.() === false) return;
    const needsCues = (row: TrackSnapshot) => {
      const grid = savedGridFor(row);
      return !!grid && hasCueCoverage(grid) && !row.hasCurrentCues;
    };
    await prepare(needsCues, async (track, id) => {
      const started = performance.now();
      const cues = await prepareStemBeatsCues(id, false, 'pick-time-grid', deadlineMs);
      if ('cues' in cues) {
        log?.('mix', `Stem Beats cues ready for ${label(track)} (${cues.cues.incoming.length} incoming, ${cues.cues.outgoing.length} outgoing; ${((performance.now() - started) / 1000).toFixed(1)}s, selected pair)`);
      } else if (cues.outcome === 'failed' || cues.outcome === 'unavailable') {
        log?.('warn', `Stem Beats cue prep ${cues.outcome} for ${label(track)}: ${cues.reason}`);
      }
    });
  } catch (error) {
    log?.('warn', `Selected pair preparation stopped: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    preparingPairEvidence = false;
  }
}

export async function prepareWholeBeatGrid(
  trackId: string,
  device: BeatGridDevice = 'auto',
  refresh = false,
  job: 'beat-grid' | 'pick-time-grid' = 'beat-grid',
  deadlineMs?: number,
): Promise<Preparation> {
  if (!wholeBeatGridEnabled()) {
    return { outcome: 'unavailable', reason: 'Beat This is off.' };
  }
  if (preparing) {
    prioritizeAnalyzerJob(job);
    return { outcome: 'conflict', code: 'grid-busy', reason: 'An analysis job is already preparing a grid or cues.' };
  }
  const before = snapshot(trackId);
  if (!before) return { outcome: 'missing', reason: 'This track is not in the library.' };
  const dbNonce = getDbNonce();
  const isCurrent = () => dbNonce === getDbNonce() && sameSnapshot(before, snapshot(trackId));
  const cached = refresh ? null : savedGridFor(before);
  const path = localAudioPath(before, trackId);

  preparing = true;
  try {
    if (!claimAnalyzerJob(job)) return analyzerConflict();
    let answer;
    try {
      answer = await requestWholeBeatGrid(trackId, 'beat_grid', cached?.source, device, path ?? undefined, deadlineMs);
    } finally {
      releaseAnalyzerJob(job);
    }
    if (answer?.status === 'unavailable') {
      return { outcome: 'unavailable', reason: answer.reason ?? 'Beat This is unavailable on the analyzer.' };
    }
    if (answer?.status !== 'ok') {
      // The worker's own reason says why (a rejected model output, a decode
      // failure); without it every failure read alike in the logs.
      const why = typeof answer?.reason === 'string' && answer.reason.trim() ? ` (${answer.reason.trim()})` : '';
      return { outcome: 'failed', reason: `The analyzer could not measure a whole-track beat grid${why}.` };
    }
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
    const { blob: gridBlob, encoding } = encodeWholeBeatGrid(grid);
    const revision = randomUUID();
    const measuredAt = new Date().toISOString();
    const savedGrid = db.transaction(() => {
      if (!isCurrent()) return false;
      db.prepare(`INSERT INTO whole_track_beat_grids
        (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes, model, model_sha256, measured_at)
        VALUES (?, ?, '{}', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET revision = excluded.revision, grid_json = '{}',
          grid_blob = excluded.grid_blob, encoding_version = excluded.encoding_version,
          status = excluded.status, source_bytes = excluded.source_bytes, model = excluded.model,
          model_sha256 = excluded.model_sha256, measured_at = excluded.measured_at`)
        .run(trackId, revision, gridBlob, encoding, grid.status, grid.source.bytes, grid.model, grid.modelSha256, measuredAt);
      if (before.transitionRefreshDue) bindBlendRetag(trackId, grid.source);
      if (stemBeatsCuesReady(db)) db.prepare('DELETE FROM stem_beats_cues WHERE track_id = ?').run(trackId);
      return true;
    }).immediate();
    if (savedGrid) requestBeatGridCoverageRefresh();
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


// The fitter discards markers at EOF because no playable audio follows them.
export function hasCueCoverage(grid: WholeTrackBeatGrid): boolean {
  return grid.status === 'ready' && grid.beatsMs[63] < grid.durationMs && grid.downbeatsMs[7] < grid.durationMs;
}

const storedStemBeatsCuesSchema = stemBeatsCuesSchema.extend({ cuePolicy: z.literal(CUE_POLICY) });

type StemBeatsCues = z.infer<typeof stemBeatsCuesSchema> & { outgoingEvidence?: StemBeatsEvidence };

export function cachedStemBeatsCues(trackId: string): { grid: WholeTrackBeatGrid; revision: string; cues: StemBeatsCues } | null {
  if (!wholeBeatGridEnabled() || !getDb() || !stemBeatsCuesReady()) return null;
  const row = snapshot(trackId);
  const grid = savedGridFor(row);
  if (!grid || !hasCueCoverage(grid) || !row?.revision || !row.hasCurrentCues) return null;
  const saved = requireDb().prepare(
    'SELECT cues_json FROM stem_beats_cues WHERE track_id = ? AND grid_revision = ? AND json_valid(cues_json)',
  ).pluck().get(trackId, row.revision);
  if (typeof saved !== 'string') return null;
  const raw = JSON.parse(saved);
  const parsed = storedStemBeatsCuesSchema.safeParse(raw);
  if (!parsed.success) return null;
  const evidence = parseStemBeatsEvidence(raw.outgoingEvidence, raw.outgoing, grid, row.revision, true);
  return { grid, revision: row.revision, cues: evidence ? { ...parsed.data, outgoingEvidence: evidence } : parsed.data };
}

export function listStemBeatsCandidates() {
  if (!getDb()) return [];
  const rows = requireDb().prepare(`
    SELECT t.id, t.title, t.artist, t.album, t.bpm, t.genres, t.file_size AS bytes,
           t.file_path AS path, t.rowid AS rowId, g.revision, g.grid_json AS gridJson,
           g.grid_blob AS gridBlob, g.encoding_version AS encodingVersion, g.source_bytes AS sourceBytes,
           c.cues_json AS cuesJson
    FROM tracks t
    LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id
    LEFT JOIN ${stemBeatsCuesReady() ? 'stem_beats_cues' : '(SELECT NULL AS track_id, NULL AS grid_revision, NULL AS cues_json WHERE 0)'} c
      ON c.track_id = t.id AND c.grid_revision = g.revision
    WHERE t.bpm BETWEEN 90 AND 180
    ORDER BY lower(coalesce(t.artist, '')), lower(coalesce(t.album, '')), lower(coalesce(t.title, ''))
  `).all() as Array<{
    id: string; title: string | null; artist: string | null; album: string | null;
    bpm: number; genres: string | null; bytes: number | null; path: string | null;
    rowId: number; revision: string | null; gridJson: string | null; gridBlob: Buffer | null;
    encodingVersion: number | null; sourceBytes: number | null; cuesJson: string | null;
  }>;
  return rows.flatMap(row => {
    let genres: unknown;
    try { genres = row.genres ? JSON.parse(row.genres) : null; } catch { return []; }
    if (!stemBeatsDanceGenres(genres)) return [];
    const grid = savedGridFor(row);
    let cues: z.infer<typeof stemBeatsCuesSchema> | null = null;
    try {
      if (grid && hasCueCoverage(grid) && row.revision && row.cuesJson) {
        const parsed = storedStemBeatsCuesSchema.safeParse(JSON.parse(row.cuesJson));
        if (parsed.success) cues = parsed.data;
      }
    } catch { /* malformed cue evidence is unscanned */ }
    return [{
      id: row.id,
      title: row.title ?? '',
      artist: row.artist ?? '',
      album: row.album ?? '',
      bpm: row.bpm,
      scanned: cues !== null,
      incomingReady: !!cues?.incoming.length,
      outgoingReady: !!cues?.outgoing.length,
    }];
  });
}

type StemBeatsCuePreparation =
  | { outcome: 'measured' | 'reused'; cues: StemBeatsCues }
  | Extract<Preparation, { outcome: 'conflict' }>
  | { outcome: 'missing' | 'unavailable' | 'failed'; reason: string };

export async function prepareStemBeatsCues(
  trackId: string,
  refresh = false,
  job: 'beat-grid' | 'pick-time-grid' = 'beat-grid',
  deadlineMs?: number,
): Promise<StemBeatsCuePreparation> {
  if (!wholeBeatGridEnabled()) return { outcome: 'unavailable', reason: 'Beat This is off.' };
  if (!settings.get().transitions.stemMixes) {
    return { outcome: 'unavailable', reason: 'Stem mixes are off.' };
  }
  if (!getDb() || !stemBeatsCuesReady()) {
    return { outcome: 'unavailable', reason: 'The Stem Beats cue table is not ready yet; the next library open creates it.' };
  }
  if (preparing) {
    prioritizeAnalyzerJob(job);
    return { outcome: 'conflict', code: 'grid-busy', reason: 'An analysis job is already preparing a grid or cues.' };
  }
  const before = snapshot(trackId);
  if (!before) return { outcome: 'missing', reason: 'This track is not in the library.' };
  const grid = savedGridFor(before);
  if (!grid || !before.revision) {
    return { outcome: 'conflict', code: 'changed', reason: 'Prepare a current whole-track beat grid first.' };
  }

  if (!hasCueCoverage(grid)) {
    return { outcome: 'conflict', code: 'coverage', reason: 'Stem Beats needs at least 64 beats and 8 downbeats before the end of the recording.' };
  }

  const dbNonce = getDbNonce();
  const revision = before.revision;
  const isCurrent = () => wholeBeatGridEnabled() && dbNonce === getDbNonce() && sameSnapshot(before, snapshot(trackId));
  preparing = true;
  if (!claimAnalyzerJob(job)) {
    preparing = false;
    return analyzerConflict();
  }
  try {
    const saved = requireDb().prepare(
      'SELECT cues_json FROM stem_beats_cues WHERE track_id = ? AND grid_revision = ? AND json_valid(cues_json)',
    ).pluck().get(trackId, revision);
    // Check the current raw stream as a same-size replacement can precede the library scan.
    if (!refresh && typeof saved === 'string') {
      const raw = JSON.parse(saved);
      const stored = storedStemBeatsCuesSchema.safeParse(raw);
      if (stored.success) {
        const evidence = parseStemBeatsEvidence(raw.outgoingEvidence, raw.outgoing, grid, revision, true);
        const verified = await requestWholeBeatGrid(trackId, 'beat_grid_source', undefined, undefined, undefined, deadlineMs);
        if (verified?.status !== 'ok') return { outcome: 'failed', reason: 'Could not verify the current recording.' };
        return isCurrent() && sameSource(grid.source, beatGridSourceSchema.safeParse(verified.data?.beat_grid_source).data)
          ? { outcome: 'reused', cues: evidence ? { ...stored.data, outgoingEvidence: evidence } : stored.data } : sourceChanged;
      }
    }

    const answer = await requestStemBeatsCues(trackId, grid, deadlineMs)
      .catch((error: unknown) => ({
        status: 'failed' as const,
        reason: error instanceof Error ? error.message : 'Unknown request error',
      }));
    const detail = answer?.reason?.replace(/https?:\/\/[^\s"'<>]+/gi, '[stream URL]')
      .replace(/\s+/g, ' ').trim().slice(0, 240);
    if (answer?.status === 'unavailable') {
      return { outcome: 'unavailable', reason: detail || 'Stem Beats cue fitting is unavailable on the analyzer.' };
    }
    if (answer?.status !== 'ok') {
      return { outcome: 'failed', reason: detail ? `Analyzer cue request failed: ${detail}` : 'Analyzer returned no successful cue result.' };
    }
    const rawCues = answer?.data?.stem_beats_cues as { outgoing?: unknown; outgoingEvidence?: unknown } | undefined;
    const parsed = stemBeatsCuesSchema.safeParse(rawCues);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { outcome: 'failed', reason: `Analyzer returned invalid cue data at ${issue?.path.join('.') || 'cue result'} (${issue?.code ?? 'invalid'}).` };
    }
    const duration = grid.durationMs / 1000;
    if (parsed.data.incoming.some(cue => cue.reason !== 'opening' || cue.sourceSeconds >= duration
        || (cue.phraseStartSeconds != null && cue.phraseStartSeconds > cue.sourceSeconds))
      || parsed.data.outgoing.some(cue => cue.reason !== 'ending' || cue.sourceSeconds < duration / 2
        || cue.phraseEndSeconds == null || cue.phraseEndSeconds <= cue.sourceSeconds
        || cue.phraseEndSeconds > duration + 0.001)) {
      return { outcome: 'failed', reason: 'Analyzer cue timing falls outside the saved grid or its phrase bounds.' };
    }
    const verified = await requestWholeBeatGrid(trackId, 'beat_grid_source', undefined, undefined, undefined, deadlineMs);
    if (verified?.status !== 'ok') return { outcome: 'failed', reason: 'Could not verify the current recording.' };
    if (!sameSource(grid.source, beatGridSourceSchema.safeParse(verified.data?.beat_grid_source).data)) return sourceChanged;
    const db = requireDb();
    const evidence = parseStemBeatsEvidence(rawCues?.outgoingEvidence, rawCues?.outgoing, grid, revision, false);
    const result = evidence ? { ...parsed.data, outgoingEvidence: evidence } : parsed.data;
    const savedCues = db.transaction(() => {
      if (!isCurrent()) return false;
      db.prepare(`INSERT INTO stem_beats_cues (track_id, grid_revision, cues_json) VALUES (?, ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET grid_revision = excluded.grid_revision, cues_json = excluded.cues_json`)
        .run(trackId, revision, JSON.stringify({ ...result, cuePolicy: CUE_POLICY }));
      return true;
    }).immediate();
    return savedCues ? { outcome: 'measured', cues: result } : sourceChanged;
  } finally {
    preparing = false;
    releaseAnalyzerJob(job);
  }
}

// This path runs only after the normal queued and Hybrid passes report idle.
// It never changes readiness or the timing row, and never waits for the slot.
const CUE_ENRICHMENT_BUDGET_MS = 10_000;
const CUE_ENRICHMENT_CLAIM_MS = 60_000;
const cueEnrichmentRetries = new Map<string, { fingerprint: string; after: number }>();
const abandonedCueSessions = new Map<string, { request: string | null; lastProbe: number; checking: boolean }>();
const CUE_SETTLEMENT_PROBE_INTERVAL_MS = 30_000;
function cueSessionFamily(session: string): string {
  return /^(local-v1|sidecar-v1):/.test(session) ? 'production' : session;
}
function cueDispatchBlocked(session: string): boolean {
  let blocked = false;
  for (const [old, entry] of abandonedCueSessions) {
    if (cueSessionFamily(old) !== cueSessionFamily(session)) continue;
    if (cueSessionRetired(old)) { abandonedCueSessions.delete(old); continue; }
    blocked = true;
    const now = Date.now();
    if (!entry.checking && entry.request && now - entry.lastProbe >= CUE_SETTLEMENT_PROBE_INTERVAL_MS) {
      entry.checking = true;
      entry.lastProbe = now;
      void cueSessionSettled(old, entry.request).then(settled => {
        if (settled && abandonedCueSessions.get(old) === entry) abandonedCueSessions.delete(old);
      }).finally(() => { entry.checking = false; });
    }
  }
  return blocked;
}
function abandonCueDispatch(error: unknown, session: string): boolean {
  if (error instanceof CueDispatchError && (!error.dispatched || error.settled)) return false;
  const old = error instanceof CueDispatchError ? error.session : session;
  if (cueSessionRetired(old)) return false;
  abandonedCueSessions.set(old, {
    request: error instanceof CueDispatchError ? error.request : null, lastProbe: 0, checking: false,
  });
  return true;
}
let unsupportedCueCapability: string | null = null;
const cueRetry = (id: string, fingerprint: string, terminal: boolean, now: number) => {
  cueEnrichmentRetries.delete(id);
  cueEnrichmentRetries.set(id, { fingerprint, after: now + (terminal ? 24 * 60 : 30) * 60_000 });
  if (cueEnrichmentRetries.size > MAX_BACKGROUND_RETRIES) {
    const oldest = cueEnrichmentRetries.keys().next().value;
    if (oldest !== undefined) cueEnrichmentRetries.delete(oldest);
  }
};

type EnrichmentIO = {
  capability: typeof cueEnrichmentCapability;
  fit: typeof requestCueEnrichment;
  source: typeof requestCueSource;
  now: () => number;
};
const enrichmentIO: EnrichmentIO = {
  capability: cueEnrichmentCapability, fit: requestCueEnrichment, source: requestCueSource, now: Date.now,
};

/** Best effort only. `allowed` rechecks the exact queue occurrences and all
 * playback gates. The injectable transport keeps tests off the analyzer. */
export async function prepareQueuedCueEnrichment(
  tracks: readonly QueuedBeatGridTrack[], allowed: () => boolean, io: EnrichmentIO = enrichmentIO,
): Promise<'idle' | 'deferred' | 'completed' | 'failed'> {
  const db = getDb();
  const nonce = getDbNonce();
  const capability = io.capability();
  const enabled = () => !!db && getDb() === db && getDbNonce() === nonce && wholeBeatGridEnabled()
    && settings.get().transitions.stemMixes && !settings.get().audio.beatGridBackgroundPaused
    && !quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, settings.get().audio)
    && !preparing && !preparingPairEvidence && !bulkPassRunning()
    && !analyzerJobWaiting('pick-time-grid') && allowed()
    && !tracks.slice(0, 2).some(t => {
      if (!t?.id || !t.duration || t.duration <= 0 || t.duration > MAX_BACKGROUND_TRACK_SEC) return false;
      const row = snapshot(t.id);
      if (!row || (row.bytes ?? 0) > MAX_BACKGROUND_TRACK_BYTES) return false;
      const retry = backgroundRetries.get(t.id);
      if (retry?.dbNonce === nonce && sameSnapshot(retry.row, row) && Date.now() < retry.after) return false;
      const grid = row.transitionRefreshDue === 1 ? null : savedGridFor(row);
      return !grid || (!row.hasCurrentCues && hasCueCoverage(grid));
    });
  if (!db || !capability || cueDispatchBlocked(capability) || unsupportedCueCapability === capability
    || !stemBeatsCuesReady() || !enabled()) return 'deferred';
  const served = servedFilter();
  for (const track of tracks.slice(0, 2)) {
    const id = track?.id;
    if (!id || !track.duration || !Number.isFinite(track.duration) || track.duration <= 0
      || track.duration > MAX_BACKGROUND_TRACK_SEC || (served && !served(id))) continue;
    const before = snapshot(id);
    const grid = before && savedGridFor(before);
    if (!before || !before.revision || !grid || grid.status !== 'ready' || !before.hasCurrentCues
      || before.transitionRefreshDue === 1 || before.bytes == null || before.bytes > MAX_BACKGROUND_TRACK_BYTES) continue;
    const saved = db.prepare('SELECT cues_json FROM stem_beats_cues WHERE track_id=? AND grid_revision=?')
      .pluck().get(id, before.revision);
    if (typeof saved !== 'string') continue;
    let raw: Record<string, unknown>;
    try { raw = JSON.parse(saved) as Record<string, unknown>; } catch { continue; }
    const timing = storedStemBeatsCuesSchema.safeParse(raw);
    if (!timing.success || !timing.data.outgoing.length) continue;
    const outgoing = timing.data.outgoing;
    if (new Set(outgoing.map(q => JSON.stringify(q))).size !== outgoing.length) continue;
    const oldEvidence = raw.outgoingEvidence as { version?: unknown } | null | undefined;
    if (oldEvidence && oldEvidence.version !== 1) continue;
    if (parseStemBeatsEvidence(raw.outgoingEvidence, raw.outgoing, grid, before.revision, true)?.entries.length) continue;
    const fingerprint = createHash('sha256').update(JSON.stringify([nonce, 'stem-beats-outgoing-v1', before.revision,
      grid.source, saved, before.bytes, before.path])).digest('hex');
    const retry = cueEnrichmentRetries.get(id);
    if (retry?.fingerprint === fingerprint && io.now() < retry.after) continue;
    if (!enabled() || !tryClaimCueEnrichment()) return 'deferred';
    const token = randomUUID();
    const deadline = io.now() + CUE_ENRICHMENT_BUDGET_MS;
    let claimed = false;
    let uncertain = false;
    const current = () => {
      if (!enabled() || io.capability() !== capability || io.now() >= deadline || servedFilter()?.(id) === false) return false;
      const row = snapshot(id);
      return sameSnapshot(before, row) && row?.gridJson === before.gridJson
        && row?.encodingVersion === before.encodingVersion && row?.sourceBytes === before.sourceBytes
        && (!row?.gridBlob ? !before.gridBlob : !!before.gridBlob && row.gridBlob.equals(before.gridBlob))
        && !!db.prepare('SELECT 1 FROM tracks WHERE id=? AND duration_sec>0 AND duration_sec<=900 AND file_size>0 AND file_size<=134217728').get(id);
    };
    const sameRow = () => db.prepare('SELECT 1 FROM stem_beats_cues WHERE track_id=? AND grid_revision=? AND cues_json=?')
      .get(id, before.revision, saved) != null;
    try {
      // A short transaction coordinates controllers sharing this library.
      // No transaction is held across analyzer I/O. Expiry recovers crashed owners.
      claimed = db.transaction(() => {
        if (!current() || !sameRow()) return false;
        db.exec(`CREATE TABLE IF NOT EXISTS stem_beats_enrichment_claims (
          track_id TEXT PRIMARY KEY, owner TEXT NOT NULL, fingerprint TEXT NOT NULL, expires INTEGER NOT NULL)`);
        db.prepare('DELETE FROM stem_beats_enrichment_claims WHERE expires <= ?').run(io.now());
        return db.prepare('INSERT OR IGNORE INTO stem_beats_enrichment_claims VALUES (?,?,?,?)')
          .run(id, token, fingerprint, io.now() + CUE_ENRICHMENT_CLAIM_MS).changes === 1;
      }).immediate();
      if (!claimed) continue;
      if (!current() || !sameRow()) return 'deferred';
      let answer;
      try {
        answer = await io.fit(id, grid, deadline);
      } catch (error) {
        // A transport failure cannot establish remote release. Required work
        // may still claim the local slot; no further speculative dispatch this session.
        uncertain = abandonCueDispatch(error, capability);
        cueRetry(id, fingerprint, false, io.now());
        return 'failed';
      }
      // A completed decoder failure belongs to this snapshot even if the
      // occurrence moved. The worker has returned, so its slot is not abandoned.
      if (answer?.status === 'failed' && answer.code === 'recording_decode_failed' && answer.stage === 'decode') {
        cueRetry(id, fingerprint, false, io.now());
        return 'failed';
      }
      if (!current()) return 'deferred';
      const data = answer?.data?.stem_beats_cues as {
        operation?: unknown; outgoing?: unknown; outgoingEvidence?: unknown;
      } | undefined;
      if (!answer || (answer.status === 'ok' && data?.operation !== 'stem-beats-outgoing-v1')) {
        // A stale backend advertised support but did not speak this operation.
        // Do not probe it again for every track.
        unsupportedCueCapability = capability;
        return 'failed';
      }
      if (answer?.status !== 'ok' || data?.operation !== 'stem-beats-outgoing-v1') {
        cueRetry(id, fingerprint, answer?.status === 'ok' || answer?.status === 'unavailable', io.now());
        return 'failed';
      }
      const fresh = z.array(stemBeatsCueSchema).max(8).safeParse(data.outgoing);
      if (!fresh.success || JSON.stringify(fresh.data.filter(q => q.timingValidated !== false)) !== JSON.stringify(outgoing)) {
        cueRetry(id, fingerprint, true, io.now());
        return 'failed';
      }
      const evidence = parseStemBeatsEvidence(data.outgoingEvidence, data.outgoing, grid, before.revision, false);
      if (!evidence || evidence.entries.length !== outgoing.length || evidence.entries.some(e =>
        [e.levels.E, e.levels.L, e.levels.F, e.levels.tail].some(p => p.reason === 'unavailable'))) {
        cueRetry(id, fingerprint, true, io.now());
        return 'failed';
      }
      const rawIndices = (raw.outgoing as { timingValidated?: boolean }[])
        .flatMap((q, i) => q.timingValidated === false ? [] : [i]);
      const storedEvidence = { ...evidence, entries: evidence.entries.map((e, i) => ({ ...e, index: rawIndices[i] })) };
      if (!parseStemBeatsEvidence(storedEvidence, raw.outgoing, grid, before.revision, true)) {
        cueRetry(id, fingerprint, true, io.now());
        return 'failed';
      }
      let verified;
      try {
        verified = await io.source(id, 'beat_grid_source', undefined, undefined, undefined, deadline);
      } catch (error) {
        uncertain = abandonCueDispatch(error, capability);
        cueRetry(id, fingerprint, false, io.now());
        return 'failed';
      }
      if (verified?.status !== 'ok' || !sameSource(grid.source, beatGridSourceSchema.safeParse(verified.data?.beat_grid_source).data)) {
        cueRetry(id, fingerprint, false, io.now());
        return 'failed';
      }
      const written = db.transaction(() => {
        if (!current() || !sameRow()) return false;
        const owner = db.prepare(`SELECT 1 FROM stem_beats_enrichment_claims
          WHERE track_id=? AND owner=? AND fingerprint=? AND expires>?`).get(id, token, fingerprint, io.now());
        if (!owner) return false;
        // Preserve unknown fields and the exact original timing arrays.
        const merged = JSON.stringify({ ...raw, outgoingEvidence: storedEvidence });
        return db.prepare(`UPDATE stem_beats_cues SET cues_json=? WHERE track_id=? AND grid_revision=? AND cues_json=?`)
          .run(merged, id, before.revision, saved).changes === 1;
      }).immediate();
      return written ? 'completed' : 'deferred';
    } catch {
      cueRetry(id, fingerprint, false, io.now());
      return 'failed';
    } finally {
      if (claimed && !uncertain) {
        try { db.prepare('DELETE FROM stem_beats_enrichment_claims WHERE track_id=? AND owner=?').run(id, token); } catch { /* expires */ }
      }
      releaseAnalyzerJob('stem-cue-enrichment');
    }
  }
  return 'idle';
}
