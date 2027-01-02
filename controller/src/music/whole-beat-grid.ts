// Verify the complete recording before reusing a grid during preparation and
// before saving new evidence. Playback verifies against the resolved audio.
import { randomUUID } from 'node:crypto';
import { stemBeatsCuesSchema, parseStemBeatsEvidence, type StemBeatsEvidence } from './stem-beats-evidence.js';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { statSync } from 'node:fs';
import { logEvent } from '../observability/events.js';
import * as settings from '../settings.js';
import {
  barStructureSchema, beatGridSourceSchema, halfBarDropSchema, wholeTrackBeatGridSchema, type BeatGridSource, type WholeTrackBeatGrid,
} from '../schemas/beat-grid.js';
import {
  analyzeFacets, barStructureAvailable, tailWindowFor, requestBarStructure, requestHalfBarDrop, requestStemBeatsCues, requestWholeBeatGrid, type BeatGridDevice,
} from './analyzer.js';
import { halfBarDropLine, kickLineOf, mainSegmentLine, sameKickLine, type HalfBarDrop, type HalfBarDropLine, type KickBeats } from './grid-fit.js';
import { fitStoredGrid, type StoredGridRow } from './fitted-grid.js';
import { kickEvidenceDue } from './fitted-grid-policy.js';
import { barStructureDue, percussionPhaseDue, storeBarStructure, type BarStructureOutcome, type TrustedBarLine } from './bar-structure.js';
import { gridSideOf } from './grid-side.js';
import { writePercussionPhase } from './library-db/bar-structure.js';
import { measureStoredPhase, type PhaseMeasure } from './percussion-phase-measure.js';
import { storedPhaseJson } from './percussion-phase-policy.js';
import { quietOnlyEnabled } from './analyze-quiet-pure.js';
import { bulkPassRunning } from './tagger-lock.js';
import {
  analyzerJobActive,
  analyzerJobWaiting,
  cancelAnalyzerJobWait,
  claimAnalyzerJob,
  prioritizeAnalyzerJob,
  releaseAnalyzerJob,
} from './analyzer-job-slot.js';
import { decodeWholeBeatGrid, encodeWholeBeatGrid, parseStoredWholeBeatGrid } from './beat-grid-codec.js';
import { stemBeatsDanceGenres } from './stem-beats-eligibility.js';
import { barStructuresReady, getDb, getDbNonce, getTrack, getTrackLite, placedTailVersion, requireDb, statementFor, stemBeatsCuesReady, writeFacetResults } from './library-db.js';
import { clearTransitionRefreshDue } from './library-db/tracks.js';
import { requestBeatGridCoverageRefresh } from './beat-grid-coverage.js';
import * as subsonic from './subsonic.js';
import { bindBlendRetag } from './library-db/blend-retag.js';
import { referenceTempoFor } from './library-db/reference-tempo.js';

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
  const grid = row && parseStoredWholeBeatGrid(row.gridJson, row.gridBlob, row.encodingVersion);
  return grid && (row?.bytes == null || row.bytes === grid.source.bytes)
    && (row?.sourceBytes == null || row.sourceBytes === grid.source.bytes) ? grid : null;
}

// Candidate only. The mixer compares its raw download to source before use.
export function cachedWholeBeatGrid(trackId: string | null | undefined): WholeTrackBeatGrid | null {
  return cachedWholeBeatGridEvidence(trackId)?.grid ?? null;
}

// Exactly these fields: hybrid-shadow.ts keys a saved preview on all of them.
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

// What the evidence is read from: the grid as stored and the two sizes it is
// checked against.
export type GridEvidenceRow = Pick<TrackSnapshot, 'revision' | 'gridJson' | 'gridBlob' | 'encodingVersion' | 'bytes' | 'sourceBytes'>;

// The evidence of one row, by the rule cachedWholeBeatGridEvidence reads: a
// ready grid of this very recording. Null otherwise. Throws on an unreadable
// row. `stored` is the row as stored (fitted-grid.ts fittedGridForRow memoises
// its fit on it, bytes included), null without a revision.
export type GridEvidence = { grid: WholeTrackBeatGrid; revision: string | null; stored: StoredGridRow | null };
export function gridEvidenceOf(trackId: string, row: GridEvidenceRow | undefined): GridEvidence | null {
  const grid = savedGridFor(row);
  if (grid?.status !== 'ready' || !row) return null;
  const stored: StoredGridRow | null = row.revision
    ? { trackId, revision: row.revision, gridJson: row.gridJson, gridBlob: row.gridBlob, encodingVersion: row.encodingVersion }
    : null;
  return { grid, revision: row.revision ?? null, stored };
}

// One track's evidence row without the cue scan, or undefined for a track
// outside the library: the read behind track-bars.ts and hot-mix-grid.ts, made
// per candidate. Undefined while the switch is off or the library is not open.
export function gridEvidenceRowFor(trackId: string): GridEvidenceRow | undefined {
  if (!wholeBeatGridEnabled() || !getDb()) return undefined;
  return statementFor(`
    SELECT t.file_size AS bytes, g.revision, g.grid_json AS gridJson, g.grid_blob AS gridBlob,
           g.encoding_version AS encodingVersion, g.source_bytes AS sourceBytes
    FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id WHERE t.id = ?
  `).get(trackId) as GridEvidenceRow | undefined;
}

const sameSource = (a: BeatGridSource, b?: BeatGridSource) => !!b && a.sha256 === b.sha256 && a.bytes === b.bytes;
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

/** Reserve the next analyzer turn when a queued track needs its first grid. */
export function prioritizeQueuedWholeBeatGrid(
  tracks: readonly QueuedBeatGridTrack[],
): boolean {
  if (preparingPairEvidence) return false;
  cancelAnalyzerJobWait('pick-time-grid');
  if (!wholeBeatGridEnabled() || bulkPassRunning() || !getDb()) return false;
  const track = firstQueuedGridUpgrade(tracks, getDbNonce());
  if (!track) return false;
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
  if (preparing || analyzerJobActive('pick-time-stems')) {
    if (firstQueuedGridUpgrade(tracks, dbNonce)) prioritizeAnalyzerJob('pick-time-grid');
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
    const prepare = async (due: (row: TrackSnapshot) => boolean, run: (track: NonNullable<QueuedBeatGridTrack>, id: string) => Promise<void>) => {
      for (const track of tracks) {
        if (!canContinue()) return;
        if (!track?.id) continue;
        const id = track.id;
        const duration = track.duration || getTrackLite(id)?.durationSec;
        if (!duration || duration < 0 || duration > MAX_BACKGROUND_TRACK_SEC) continue;
        const row = snapshot(id);
        if (!row || (row.bytes ?? 0) > MAX_BACKGROUND_TRACK_BYTES || !due(row)) continue;
        // Background prep may already own this track. Wait within the prep
        // budget, then reread the row so the pair never repeats completed work.
        while (canContinue() && (preparing || analyzerJobActive('pick-time-stems'))) {
          prioritizeAnalyzerJob('pick-time-grid');
          await delay(100);
        }
        if (!canContinue()) return;
        const current = snapshot(id);
        if (current && due(current)) await run(track, id);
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
    if (outgoing && canContinue() && !preparing && !analyzerJobActive('pick-time-stems')) {
      try { await repairSelectedTail(outgoing, deadlineMs, canContinue); }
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
    cancelAnalyzerJobWait('pick-time-grid');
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
    let evidence: Partial<Pick<WholeTrackBeatGrid, 'halfBarDrop' | 'kickBeats'>> = {};
    try {
      answer = await requestWholeBeatGrid(trackId, 'beat_grid', cached?.source, device, path ?? undefined, deadlineMs);
      // A new grid in the half-bar case gets its drop, and one whose bars
      // are held only for their downbeat phase its kicks, before it is saved,
      // in the same turn of the analyzer. What could not be measured leaves
      // the grid saved without it (its bars held); the drop-only Backfill
      // measures it later. So it does for a grid measured for a coming seam:
      // a second read of the recording there could cost that seam its blend.
      const measured = job !== 'pick-time-grid' && answer?.status === 'ok' ? wholeTrackBeatGridSchema.safeParse(answer.data?.whole_beat_grid).data : undefined;
      if (measured && (before.bytes == null || measured.source.bytes === before.bytes)) {
        const due = evidenceDueFor(measured, headBpmOf(trackId));
        if (due) {
          const m = await measureHalfBarDrop(trackId, measured.source, due.line, path, deadlineMs, due.kicks);
          if (m.outcome === 'measured') evidence = evidenceOf(due, m);
        }
      }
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
    const grid: WholeTrackBeatGrid = { ...parsed.data, ...evidence };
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
    // The bar structure on the grid just saved, in the same run, never before
    // it is safe on disk, and never at pick time or on a caller's deadline (a
    // coming mix waits on those); what is missed here, the bar-line Backfill
    // measures.
    if (savedGrid && job !== 'pick-time-grid' && deadlineMs === undefined && barStructuresReady()) {
      const line = structureLineDue(trackId, revision, grid);
      if (line && await barStructureAvailable() && claimAnalyzerJob(job)) {
        try {
          await measureBarStructure(trackId, revision, grid, line, path);
        } finally {
          releaseAnalyzerJob(job);
        }
      }
      await measurePercussionPhase(trackId, revision, grid, path);
    }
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

// THE HALF-BAR DROP. A grid whose downbeats split between beat 1 and beat 3
// (the half-bar case, decided by the controller's fit: grid-fit.ts
// halfBarDropLine) places its bar line from where the track's biggest
// low-end change lands, a measurement on the audio. The analyzer measures it
// on the grid line the fit gives (analyze_worker.py half_bar_drop) and the
// grid stores it as `halfBarDrop`; grid-fit.ts placeHalfBar applies it (a jump
// of at least 15 dB places the bar line, a weaker one leaves the bars held).
// A new grid gets it as it is measured (prepareWholeBeatGrid), except at pick
// time. That one, a grid stored before, or one whose drop request failed, gets it from prepareHalfBarDrop,
// which the Backfill runs on its own (beat-grid-backfill.ts, `halfBarDropsOnly`):
// it reads the audio again but never runs Beat This and never changes a beat,
// so no library rescan is needed. It rewrites only the stored blob with the
// drop added and keeps the row's revision: the beats are the same, so the
// Stem Beats cues and stem windows keyed on that revision stay valid
// (fitted-grid.ts checks the stored bytes for that reason).

//
// THE KICKS rides the same request. A grid whose bars are held only for their
// downbeat phase (fitted-grid-policy.ts, the kick case; kickEvidenceDue is the
// one rule) gets the kicks on its main segment's line (`half_bar_drop_kicks`,
// analyze_worker.py beat_kicks), stored as `kickBeats` with that line. The
// same paths measure it: a new grid as it is measured, a stored one through
// the drop-only Backfill, which takes every grid that wants either.

// What a ready grid still wants measured on its main segment's line: the
// drop (in the half-bar case, none yet) and the kicks (kickEvidenceDue), or
// null when neither.
interface EvidenceDue { line: HalfBarDropLine; drop: boolean; kicks: boolean }
function evidenceDueFor(grid: WholeTrackBeatGrid, headBpm: number | null, fit = fitStoredGrid(grid)): EvidenceDue | null {
  if (grid.status !== 'ready') return null;
  const drop = !grid.halfBarDrop && halfBarDropLine(grid) !== null;
  const kicks = fit.ok && kickEvidenceDue(fit.grid, headBpm);
  const line = drop || kicks ? mainSegmentLine(grid) : null;
  return line ? { line, drop, kicks } : null;
}

// The trust rules' optional reference tempo for a track, never one a grid
// wrote (library-db/reference-tempo.ts).
export const headBpmOf = (trackId: string): number | null => referenceTempoFor(trackId);

// What a measurement adds to the grid: only what was due.
function evidenceOf(due: EvidenceDue, m: Extract<DropMeasurement, { outcome: 'measured' }>): Partial<Pick<WholeTrackBeatGrid, 'halfBarDrop' | 'kickBeats'>> {
  const out: Partial<Pick<WholeTrackBeatGrid, 'halfBarDrop' | 'kickBeats'>> = {};
  if (due.drop) out.halfBarDrop = m.drop;
  if (due.kicks && m.kicks) {
    const { anchorMs, periodUs } = kickLineOf(due.line);
    out.kickBeats = { anchorMs, periodUs, hits: m.kicks };
  }
  return out;
}

type DropMeasurement =
  | { outcome: 'measured'; drop: HalfBarDrop; kicks: string | null }
  | { outcome: 'unavailable' | 'failed'; reason: string };

const kicksAnswerSchema = z.string().regex(/^[01]+$/);

async function measureHalfBarDrop(
  trackId: string,
  source: BeatGridSource,
  line: HalfBarDropLine,
  path: string | null,
  deadlineMs?: number,
  kicks = false,
): Promise<DropMeasurement> {
  let answer;
  try {
    answer = await requestHalfBarDrop(trackId, source, line, path ?? undefined, deadlineMs, kicks);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // An analyzer from before the drop measurement refuses the facet by name.
    if (/unknown facet/.test(message)) {
      return { outcome: 'unavailable', reason: 'This analyzer does not measure the half-bar drop; update the analyzer image.' };
    }
    return { outcome: 'failed', reason: 'The half-bar drop request failed.' };
  }
  if (answer?.status === 'unavailable') {
    return { outcome: 'unavailable', reason: answer.reason ?? 'The analyzer cannot measure the half-bar drop.' };
  }
  if (answer?.status !== 'ok') {
    const why = typeof answer?.reason === 'string' && answer.reason.trim() ? ` (${answer.reason.trim().slice(0, 240)})` : '';
    return { outcome: 'failed', reason: `The analyzer could not measure the half-bar drop${why}.` };
  }
  const parsed = halfBarDropSchema.safeParse(answer.data?.half_bar_drop);
  if (!parsed.success) return { outcome: 'failed', reason: 'The analyzer returned an invalid half-bar drop.' };
  // Kicks only when asked, one per beat of the line; an analyzer from before
  // them answers without (null).
  const k = kicks ? kicksAnswerSchema.safeParse((answer.data?.half_bar_drop as { kicks?: unknown } | undefined)?.kicks) : null;
  const hits = k?.success && k.data.length === line.lastK + 1 ? k.data : null;
  return { outcome: 'measured', drop: parsed.data, kicks: hits };
}

// THE BAR STRUCTURE (bar-structure.ts) comes last: it is counted from the bar
// line the drop and the kicks may just have placed, so it is measured on the
// grid as stored after them, in the same Backfill run or preparation, and in
// its own request. Its row is its own too: a failure there is counted on the
// row and never touches the grid.

// The bar line a ready grid still wants its structure measured on, or null.
function structureLineDue(trackId: string, revision: string, grid: WholeTrackBeatGrid, fit = fitStoredGrid(grid)): TrustedBarLine | null {
  return grid.status === 'ready' ? barStructureDue(trackId, revision, gridSideOf(fit, headBpmOf(trackId))) : null;
}

/** Whether bar structures can be stored here and measured by this analyzer (an older image cannot). */
export async function canMeasureBarStructures(): Promise<boolean> {
  return barStructuresReady() && await barStructureAvailable();
}

// Measure and store one. Every failure counts as an attempt, a request that
// died included, so a recording that kills the analyzer is not asked for ever;
// null when the analyzer is not there (any more), which ends a run rather than
// spending an attempt on every track left.
async function measureBarStructure(
  trackId: string, revision: string, grid: WholeTrackBeatGrid, line: TrustedBarLine, path: string | null,
): Promise<BarStructureOutcome | null> {
  const started = performance.now();
  let outcome: BarStructureOutcome;
  let gone = false;
  try {
    const answer = await requestBarStructure(trackId, grid, line, path ?? undefined);
    if (answer?.status === 'unavailable') return null;
    const bars = answer?.status === 'ok' ? barStructureSchema.safeParse(answer.data?.bar_structure).data : undefined;
    outcome = bars ? { status: 'ok', bars } : {
      status: answer?.status === 'unmeasurable' ? 'unmeasurable' : 'failed',
      reason: answer?.status === 'ok' ? 'invalid answer' : answer?.reason || 'no answer',
    };
  } catch (error) {
    outcome = { status: 'failed', reason: error instanceof Error ? error.message : String(error) };
    gone = !await barStructureAvailable();
  }
  if (outcome.status !== 'ok') outcome.reason = outcome.reason.replace(/https?:\/\/[^\s"'<>]+/gi, '[stream URL]').slice(0, 240);
  storeBarStructure(trackId, revision, line.stamp, outcome);
  logEvent('beatGrid.barStructure', {
    trackId, elapsedMs: Math.round(performance.now() - started), outcome: outcome.status,
    bars: outcome.status === 'ok' ? outcome.bars.kick.length : null,
    reason: outcome.status === 'ok' ? null : outcome.reason,
  });
  return gone ? null : outcome;
}

// The percussion phase of the bars just stored, or stored before without it
// (percussion-phase-measure.ts): the controller's own ffmpeg, two decodes, so
// it asks nothing of the analyzer and runs after its slot is released (a Stem
// Beats render asks for the slot once and gives up), but the preparation it runs
// in still holds up any other. Null when the row wants none, or when a coming
// mix waits for a grid, before the decodes or during them: they are stopped
// then, and the phase stays due with no attempt counted.
const PHASE_YIELD_CHECK_MS = 100;
async function measurePercussionPhase(
  trackId: string, revision: string, grid: WholeTrackBeatGrid, path: string | null,
): Promise<PhaseMeasure | null> {
  if (analyzerJobWaiting('pick-time-grid')) return null;
  const due = percussionPhaseDue(trackId, revision, gridSideOf(fitStoredGrid(grid), headBpmOf(trackId)));
  if (!due) return null;
  const started = performance.now();
  const stop = new AbortController();
  const watch = setInterval(() => { if (analyzerJobWaiting('pick-time-grid')) stop.abort(); }, PHASE_YIELD_CHECK_MS);
  let measured: PhaseMeasure;
  try {
    measured = await measureStoredPhase(path ?? subsonic.getRawStreamUrl(trackId), due.line.segments, due.bars, stop.signal);
  } finally {
    clearInterval(watch);
  }
  if (!measured.ok && stop.signal.aborted) return null;
  writePercussionPhase(trackId, due.line.stamp, measured.ok ? storedPhaseJson(measured.phase) : null);
  logEvent('beatGrid.percussionPhase', {
    trackId, elapsedMs: Math.round(performance.now() - started), outcome: measured.ok ? 'ok' : 'failed',
    ...(measured.ok ? measured.phase : { reason: measured.reason }),
  });
  return measured;
}

/** Whether this track's stored grid wants its half-bar drop, its kicks or (with `structures`) its bar structure or percussion phase measured. */
export function gridEvidenceDue(trackId: string, structures = false): boolean {
  if (!getDb()) return false;
  const row = snapshot(trackId);
  const grid = savedGridFor(row);
  if (!grid || !row?.revision) return false;
  const fit = fitStoredGrid(grid);
  return evidenceDueFor(grid, headBpmOf(trackId), fit) !== null
    || (structures && (structureLineDue(trackId, row.revision, grid, fit) !== null
      || percussionPhaseDue(trackId, row.revision, gridSideOf(fit, headBpmOf(trackId))) !== null));
}

export type HalfBarDropPreparation =
  | { outcome: 'measured'; drop: HalfBarDrop | null; kicks: KickBeats | null; structure: BarStructureOutcome | null; phase: PhaseMeasure | null }
  | { outcome: 'skipped'; reason: string }
  | Extract<Preparation, { outcome: 'conflict' }>
  | { outcome: 'missing' | 'unavailable' | 'failed'; reason: string };

// The drop and the kicks for a grid already stored, whichever it wants:
// measured on their own (no Beat This, the beats untouched) and written into
// the same row, same revision. Then, with `structures` (the caller asked
// canMeasureBarStructures), the bar structure on the line they leave and the
// percussion phase in its bars.
export async function prepareHalfBarDrop(
  trackId: string,
  job: 'beat-grid' | 'pick-time-grid' = 'beat-grid',
  structures = false,
): Promise<HalfBarDropPreparation> {
  if (!wholeBeatGridEnabled()) return { outcome: 'unavailable', reason: 'Beat This is off.' };
  if (preparing) {
    prioritizeAnalyzerJob(job);
    return { outcome: 'conflict', code: 'grid-busy', reason: 'An analysis job is already preparing a grid or cues.' };
  }
  const before = snapshot(trackId);
  if (!before) return { outcome: 'missing', reason: 'This track is not in the library.' };
  const grid = savedGridFor(before);
  if (!grid || !before.revision) return { outcome: 'skipped', reason: 'No current whole-track grid.' };
  const revision = before.revision;
  const due = evidenceDueFor(grid, headBpmOf(trackId));
  if (!due && !gridEvidenceDue(trackId, structures)) {
    return { outcome: 'skipped', reason: 'Nothing to measure: no drop, kicks, bar structure or percussion phase wanted, or already measured.' };
  }

  const dbNonce = getDbNonce();
  const isCurrent = () => {
    const now = snapshot(trackId);
    return wholeBeatGridEnabled() && dbNonce === getDbNonce() && sameSnapshot(before, now)
      && now?.encodingVersion === before.encodingVersion && now.gridJson === before.gridJson
      && (now.gridBlob === before.gridBlob || (!!now.gridBlob && !!before.gridBlob && now.gridBlob.equals(before.gridBlob)));
  };
  preparing = true;
  if (!claimAnalyzerJob(job)) {
    preparing = false;
    return analyzerConflict();
  }
  let slotHeld = true;
  const releaseSlot = () => {
    if (slotHeld) releaseAnalyzerJob(job);
    slotHeld = false;
  };
  try {
    const path = localAudioPath(before, trackId);
    let added: ReturnType<typeof evidenceOf> = {};
    if (due) {
      const measured = await measureHalfBarDrop(trackId, grid.source, due.line, path, undefined, due.kicks);
      if (measured.outcome !== 'measured') return measured;
      added = evidenceOf(due, measured);
      if (!added.halfBarDrop && !added.kickBeats) {
        // Only the kicks were wanted and none came back.
        return { outcome: 'unavailable', reason: 'This analyzer does not measure the kicks; update the analyzer image.' };
      }
      // The stored grid as it was decoded, with the drop and kicks added: every
      // other field and every beat goes back exactly as stored.
      const raw = decodeWholeBeatGrid(before.gridJson, before.gridBlob, before.encodingVersion) as Parameters<typeof encodeWholeBeatGrid>[0];
      const { blob, encoding } = encodeWholeBeatGrid({ ...raw, ...added });
      const back = parseStoredWholeBeatGrid(null, blob, encoding);
      if (!back || (added.halfBarDrop != null && back.halfBarDrop == null)
        || (added.kickBeats != null && (back.kickBeats == null || !sameKickLine(back.kickBeats, due.line)))
        || back.beatsMs.length !== grid.beatsMs.length || back.beatsMs.some((t, i) => t !== grid.beatsMs[i])
        || back.downbeatsMs.length !== grid.downbeatsMs.length || back.downbeatsMs.some((t, i) => t !== grid.downbeatsMs[i])) {
        return { outcome: 'failed', reason: 'The grid with its drop or kicks did not read back as stored.' };
      }
      const db = requireDb();
      const saved = db.transaction(() => {
        if (!isCurrent()) return false;
        return db.prepare(`UPDATE whole_track_beat_grids SET grid_json = '{}', grid_blob = ?, encoding_version = ?
          WHERE track_id = ? AND revision = ?`).run(blob, encoding, trackId, revision).changes === 1;
      }).immediate();
      if (!saved) return sourceChanged;
    }
    const placed = { ...grid, ...added };
    const line = structures ? structureLineDue(trackId, revision, placed) : null;
    const structure = line && await measureBarStructure(trackId, revision, placed, line, path);
    if (line && !structure) return { outcome: 'unavailable', reason: 'The analyzer stopped answering.' };
    if (!due && structure && structure.status !== 'ok') {
      return { outcome: structure.status === 'failed' ? 'failed' : 'skipped', reason: `No bar structure: ${structure.reason}` };
    }
    releaseSlot();
    const phase = structures ? await measurePercussionPhase(trackId, revision, placed, path) : null;
    // Only the phase was wanted, and it gave way to a coming mix: ask again.
    if (!due && !structure && !phase) return analyzerConflict();
    if (!due && !structure && phase && !phase.ok) return { outcome: 'failed', reason: `No percussion phase: ${phase.reason}` };
    return { outcome: 'measured', drop: added.halfBarDrop ?? null, kicks: added.kickBeats ?? null, structure, phase };
  } finally {
    preparing = false;
    releaseSlot();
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
