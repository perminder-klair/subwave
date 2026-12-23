import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import { probeListenerCount } from '../broadcast/listeners.js';
import { logEvent } from '../observability/events.js';
import * as settings from '../settings.js';
import { quietAfterMinutes, quietGateDecision, quietOnlyEnabled, type QuietState } from './analyze-quiet-pure.js';
import { isHeld, servedFilter } from './held-rows.js';
import { getDb, getDbNonce, getTrackLite, stemBeatsCuesReady } from './library-db.js';
import { clearTransitionRefreshDue, transitionRefreshDueCount } from './library-db/tracks.js';
import {
  cachedWholeBeatGrid, canMeasureBarStructures, currentCuesSql, gridEvidenceDue, hasCueCoverage, prepareHalfBarDrop, prepareStemBeatsCues,
  prepareWholeBeatGrid, wholeBeatGridEnabled,
} from './whole-beat-grid.js';
import { stemBeatsDanceGenres } from './stem-beats-eligibility.js';
import { halfBarDropClear } from './grid-fit.js';
import { countedBarLinesOwed, expireHotMixCensus } from './hot-mix-grid.js';
import { backgroundYielder } from '../util/slice-yielder.js';

import { CURRENT_GRID_SQL, GRID_LIBRARY_ROWS_SQL, MISSING_GRID_SQL, beatGridCounts, requestBeatGridCoverageRefresh } from './beat-grid-coverage.js';
// The run's pacing: how long it sleeps while it waits (paused, not quiet, a
// maintenance run, a busy grid or stems), and the pause after each track that
// gives the now-playing watcher a chance to claim the slot. Tests shorten both.
const WAIT_MS = 1500;
const YIELD_MS = 1600;
let waitMs = WAIT_MS;
let yieldMs = YIELD_MS;

export function _setBackfillPacingForTests(ms: { waitMs: number; yieldMs: number } | null): void {
  waitMs = ms?.waitMs ?? WAIT_MS;
  yieldMs = ms?.yieldMs ?? YIELD_MS;
}

const currentGrid = CURRENT_GRID_SQL;
const libraryRows = GRID_LIBRARY_ROWS_SQL;

type Backfill = {
  startedAt: number;
  endedAt?: number;
  kind: 'beat-grid' | 'stem-beats-selection' | 'stem-beats' | 'retagged-refresh' | 'half-bar-drops';
  status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
  total: number;
  ready: number;
  sparse: number;
  skipped: number;
  failed: number;
  // The half-bar drop run: drops measured clear enough (15 dB) to place the
  // bar line, grids that gained their kicks, and bar structures measured;
  // `ready` counts every grid measured.
  clearDrops: number;
  kicksMeasured: number;
  structuresMeasured: number;
  prepareCues: boolean;
  prepareBlend: boolean;
  cuesPrepared: number;
  noCues: number;
  cueSkipped: number;
  cueFailed: number;
  cueError: string | null;
  lastGridMs: number | null;
  lastCueMs: number | null;
  waiting: boolean;
  paused: boolean;
  device: 'cpu' | 'gpu' | null;
  fallbackReason: string | null;
  error: string | null;
};
let job: Backfill | null = null;

// A pure read: the counts are the stored figure (beat-grid-coverage.ts),
// never counted here.
export function beatGridStatus() {
  const transitions = settings.get().transitions;
  const newStyle = transitions.stemsEnabled !== false && transitions.stemsStyle === 'new-style';
  return {
    enabled: wholeBeatGridEnabled(), paused: settings.get().audio.beatGridBackgroundPaused,
    retaggedCount: transitionRefreshDueCount(),
    pickTimeDevice: settings.get().audio.beatGridPickTimeDevice,
    prepareCues: newStyle && transitions.newStyleStemBeats === true,
    prepareBlend: newStyle && transitions.newStyleStemBlends === true,
    counts: beatGridCounts(), barLinesOwed: countedBarLinesOwed(), job: job && { ...job, elapsedMs: (job.endedAt ?? Date.now()) - job.startedAt },
  };
}

export function pauseBeatGridBackfill(paused: boolean) {
  if (job?.status !== 'running') return false;
  job.paused = paused;
  return true;
}

export function stopBeatGridBackfill() {
  if (job?.status !== 'running') return false;
  job.status = 'cancelling';
  return true;
}

export function startBeatGridBackfill(
  limit: number,
  refresh: boolean,
  maintenanceRunning: () => boolean,
  selectedTrackIds?: readonly string[],
  refreshCues = false,
  log?: (kind: 'analyze' | 'warn', message: string) => void,
  cuesOnly = false,
  retaggedOnly = false,
  halfBarDropsOnly = false,
) {
  if (job?.status === 'running' || job?.status === 'cancelling' || maintenanceRunning()) return false;
  const db = getDb();
  if (!db) return false;
  const nonce = getDbNonce();
  const selected = selectedTrackIds ? [...new Set(selectedTrackIds)] : null;
  const selectedScan = selected !== null;
  // No cue table yet (a busy first open, schema.ts ensureStemBeatsCues): no
  // cue work, as with Stem Beats off; the grids are still prepared.
  const prepareCues = settings.get().transitions.stemsEnabled !== false
    && settings.get().transitions.stemsStyle === 'new-style'
    && settings.get().transitions.newStyleStemBeats === true
    && stemBeatsCuesReady(db);
  const prepareBlend = settings.get().transitions.stemsEnabled !== false
    && settings.get().transitions.stemsStyle === 'new-style'
    && settings.get().transitions.newStyleStemBlends === true;
  if (((selectedScan && !retaggedOnly) || cuesOnly) && !prepareCues && !halfBarDropsOnly) return false;
  const cueMissing = `(${currentGrid}) AND g.status = 'ready'
    AND NOT ${currentCuesSql()}`;
  const gridEligible = cuesOnly ? '0' : refresh ? 'g.track_id IS NOT NULL' : MISSING_GRID_SQL;
  const cueEligible = prepareCues ? (cuesOnly && refreshCues
    ? `(${currentGrid}) AND g.status = 'ready'`
    : cueMissing) : '0';
  // The half-bar drop run (whole-beat-grid.ts, THE HALF-BAR DROP and THE
  // KICKS, THE BAR STRUCTURE) walks only current ready grids; which of them
  // want a drop, their kicks, their bar structure or its percussion phase is the controller's fit
  // and trust rules, read per row (gridEvidenceDue). An analyzer that cannot
  // measure structures leaves the run to the drops and kicks.
  const eligible = halfBarDropsOnly ? `(${currentGrid}) AND g.status = 'ready'` : `(${gridEligible}) OR (${cueEligible})`;
  const run: Backfill = {
    startedAt: Date.now(),
    kind: halfBarDropsOnly ? 'half-bar-drops' : retaggedOnly ? 'retagged-refresh' : cuesOnly ? 'stem-beats' : selectedScan ? 'stem-beats-selection' : 'beat-grid',
    status: 'running', total: 0, ready: 0, sparse: 0, skipped: 0, failed: 0, clearDrops: 0, kicksMeasured: 0, structuresMeasured: 0,
    prepareCues, prepareBlend, cuesPrepared: 0, noCues: 0, cueSkipped: 0, cueFailed: 0, cueError: null, lastGridMs: null, lastCueMs: null,
    waiting: false, paused: false, device: null, fallbackReason: null, error: null,
  };
  job = run;
  void (async () => {
    let quiet: QuietState = { quietSince: null };
    let cueAnalyzerUnavailable = false;
    try {
      const structures = halfBarDropsOnly && await canMeasureBarStructures();
      const window = db.prepare(`SELECT t.rowid, t.id, (${eligible}) AS eligible,
          (${gridEligible}) AS gridEligible, (${cueEligible}) AS cueEligible
        ${libraryRows} WHERE t.rowid > ? ORDER BY t.rowid LIMIT 64`);
      const trackNames = db.prepare('SELECT title, artist FROM tracks WHERE id = ?');
      const served = servedFilter();
      const ids: string[] = [];
      const pause = backgroundYielder();
      if (selected) {
        for (const chunk of Array.from({ length: Math.ceil(selected.length / 500) }, (_, i) => selected.slice(i * 500, i * 500 + 500))) {
          if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
          if (!chunk.length) continue;
          const placeholders = chunk.map(() => '?').join(',');
          const found = db.prepare(`SELECT id FROM tracks WHERE id IN (${placeholders})`).pluck().all(...chunk) as string[];
          const own = found.filter(id => !served || served(id));
          if (!halfBarDropsOnly) {
            ids.push(...own);
            continue;
          }
          // The bar-line run of a list takes what wants it, as its scan does.
          for (const id of own) {
            if (run.status !== 'running') break;
            if (gridEvidenceDue(id, structures)) ids.push(id);
            if (pause.due()) await pause.now();
          }
        }
      } else {
        let from = 0;
        while (run.status === 'running' && (limit === 0 || ids.length < limit)) {
          await yieldTurn();
          if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
          const rows = window.all(from) as { rowid: number; id: string; eligible: number | null; gridEligible: number | null; cueEligible: number | null }[];
          if (!rows.length) break;
          from = rows[rows.length - 1].rowid;
          for (const row of rows) {
            if (!row.eligible || (served && !served(row.id))) continue;
            if (halfBarDropsOnly) {
              // Fits the grid: 1 to 4 ms a track, far more for a long mix.
              if (gridEvidenceDue(row.id, structures)) ids.push(row.id);
              if (pause.due()) await pause.now();
              continue;
            }
            if (row.gridEligible || !row.cueEligible) {
              ids.push(row.id);
              continue;
            }
            const info = getTrackLite(row.id);
            if (info?.bpm != null && info.bpm >= 90 && info.bpm <= 180 && stemBeatsDanceGenres(info.genres)) {
              const grid = cachedWholeBeatGrid(row.id);
              if (grid && hasCueCoverage(grid)) ids.push(row.id);
            }
          }
        }
      }
      if (!selected && limit > 0) ids.length = Math.min(ids.length, limit);
      run.total = ids.length;
      log?.('analyze', halfBarDropsOnly ? `Bar-line measurement: ${run.total} grid(s) wanting a drop, their kicks${structures ? ' or their bar structure' : ' (this analyzer does not measure the bar structure; update the analyzer image)'}` : `${cuesOnly ? 'Stem Beats cue preparation' : selectedScan ? 'Selected transition prep' : 'Transition-data backfill'}: ${run.total} track(s)${prepareCues && !cuesOnly ? ' with Stem Beats cue preparation' : ''}${prepareBlend && !cuesOnly ? ' with Stem Blend grid support' : ''}`);
      for (const id of ids) {
        while (run.status === 'running') {
          if (db !== getDb() || nonce !== getDbNonce() || !wholeBeatGridEnabled()) {
            throw new Error('The library or Beat This configuration changed.');
          }
          const audio = settings.get().audio;
          const enabled = quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio);
          const count = enabled ? await probeListenerCount() : null;
          const decision = quietGateDecision(quiet, { enabled, count, now: Date.now(), quietAfterMs: quietAfterMinutes(audio) * 60_000 });
          quiet = decision.state;
          run.waiting = run.paused || !decision.proceed || maintenanceRunning();
          if (run.waiting) { await delay(waitMs); continue; }
          if (run.status !== 'running') break;
          if (isHeld(id)) { run.skipped++; if (cuesOnly) run.cueSkipped++; break; }
          const track = trackNames.get(id) as { title: string | null; artist: string | null } | undefined;
          const label = [track?.title, track?.artist].filter(Boolean).join(' — ') || id;
          const started = performance.now();
          if (halfBarDropsOnly) {
            let result: Awaited<ReturnType<typeof prepareHalfBarDrop>>;
            do {
              result = await prepareHalfBarDrop(id, 'beat-grid', structures)
                .catch(() => ({ outcome: 'failed' as const, reason: 'Half-bar drop request failed.' }));
              if (result.outcome !== 'conflict' || (result.code !== 'grid-busy' && result.code !== 'stems-busy')) break;
              run.waiting = true;
              await delay(waitMs);
            } while (run.status === 'running');
            run.waiting = false;
            if (run.status !== 'running' && result.outcome === 'conflict') break;
            if (result.outcome === 'unavailable') throw new Error(result.reason);
            if (result.outcome === 'measured') {
              run.ready++;
              const clear = result.drop != null && halfBarDropClear(result.drop);
              if (clear) run.clearDrops++;
              if (result.kicks) run.kicksMeasured++;
              if (result.structure?.status === 'ok') run.structuresMeasured++;
              const dropText = result.drop == null ? null
                : `${result.drop.jumpDb == null ? 'none found' : `${result.drop.jumpDb} dB`}${clear ? ', bar line placed' : ', bars stay held'}`;
              const kickText = result.kicks ? `kicks on ${result.kicks.hits.length} beats` : null;
              const structureText = result.structure == null ? null
                : result.structure.status === 'ok' ? `structure of ${result.structure.bars.kick.length} bars` : `no bar structure (${result.structure.reason})`;
              const phaseText = result.phase == null ? null : result.phase.ok ? 'percussion phase' : `no percussion phase (${result.phase.reason})`;
              log?.('analyze', `Bar line for ${label}: ${[dropText, kickText, structureText, phaseText].filter(Boolean).join('; ')}`);
            } else if (result.outcome === 'failed') {
              run.failed++;
              log?.('warn', `Bar line failed for ${label}: ${result.reason}`);
            } else {
              run.skipped++;
              log?.('analyze', `Bar line skipped for ${label}${'reason' in result ? `: ${result.reason}` : ''}`);
            }
            logEvent('beatGrid.halfBarDrop', {
              trackId: id, elapsedMs: Math.round(performance.now() - started), outcome: result.outcome,
              beatMs: 'drop' in result ? result.drop?.beatMs ?? null : null,
              jumpDb: 'drop' in result ? result.drop?.jumpDb ?? null : null,
              kickBeats: 'kicks' in result ? result.kicks?.hits.length ?? null : null,
              structure: 'structure' in result ? result.structure?.status ?? null : null,
              percussionPhase: 'phase' in result ? result.phase?.ok ?? null : null,
              reason: 'reason' in result ? result.reason : null,
            });
            if (run.status === 'running') await delay(yieldMs);
            break;
          }
          if (cuesOnly) {
            if (settings.get().transitions.stemsEnabled === false
                || settings.get().transitions.stemsStyle !== 'new-style'
                || settings.get().transitions.newStyleStemBeats !== true) {
              throw new Error('New Style Stem Beats was turned off.');
            }
            const info = getTrackLite(id);
            if (info?.bpm == null || info.bpm < 90 || info.bpm > 180 || !stemBeatsDanceGenres(info.genres)) {
              run.cueSkipped++; run.skipped++;
              log?.('analyze', `Stem Beats cue prep skipped for ${label}: not eligible`);
              break;
            }
            if (cueAnalyzerUnavailable) {
              run.cueSkipped++; run.skipped++;
              break;
            }
            let cues: Awaited<ReturnType<typeof prepareStemBeatsCues>>;
            log?.('analyze', `Stem Beats cues: preparing ${label}`);
            do {
              const attemptStarted = performance.now();
              cues = await prepareStemBeatsCues(id, refreshCues)
                .catch(() => ({ outcome: 'failed' as const, reason: 'Cue analysis request failed.' }));
              if (cues.outcome === 'measured') run.lastCueMs = Math.round(performance.now() - attemptStarted);
              if (cues.outcome !== 'conflict' || (cues.code !== 'grid-busy' && cues.code !== 'stems-busy')) break;
              run.waiting = true;
              await delay(waitMs);
            } while (run.status === 'running');
            run.waiting = false;
            if (run.status !== 'running' && cues.outcome === 'conflict') break;
            if (cues.outcome === 'measured' || cues.outcome === 'reused') {
              const incoming = cues.cues.incoming.length;
              const outgoing = cues.cues.outgoing.length;
              if (incoming || outgoing) { run.cuesPrepared++; run.ready++; }
              else { run.noCues++; run.sparse++; }
              log?.('analyze', incoming || outgoing
                ? `Stem Beats cues ready for ${label} (${incoming} incoming, ${outgoing} outgoing)`
                : `Stem Beats cue scan found no cues for ${label}`);
            } else if (cues.outcome === 'missing' || cues.outcome === 'conflict') {
              run.cueSkipped++; run.skipped++;
              log?.('analyze', `Stem Beats cue prep skipped for ${label}${'reason' in cues ? `: ${cues.reason}` : ''}`);
            } else {
              run.cueFailed++; run.failed++;
              if (cues.outcome === 'unavailable') {
                cueAnalyzerUnavailable = true;
                run.cueError = cues.reason;
              }
              log?.('warn', `Stem Beats cue prep ${cues.outcome} for ${label}${'reason' in cues ? `: ${cues.reason}` : ''}`);
            }
            logEvent('stemBeats.backfillCues', {
              trackId: id, elapsedMs: Math.round(performance.now() - started), outcome: cues.outcome,
              incoming: 'cues' in cues ? cues.cues.incoming.length : null,
              outgoing: 'cues' in cues ? cues.cues.outgoing.length : null,
              reason: 'reason' in cues ? cues.reason : null,
            });
            if (run.status === 'running') await delay(yieldMs);
            break;
          }
          log?.('analyze', `Whole-track beat grid: preparing ${label}`);
          const result = await prepareWholeBeatGrid(id, 'gpu', retaggedOnly || (!selectedScan && refresh)).catch(() => ({ outcome: 'failed' as const, reason: 'Analysis request failed.' }));
          const gridElapsedMs = Math.round(performance.now() - started);
          if (result.outcome === 'conflict' && (result.code === 'grid-busy' || result.code === 'stems-busy')) {
            run.waiting = true;
            await delay(waitMs);
            continue;
          }
          log?.(result.outcome === 'failed' || result.outcome === 'unavailable' ? 'warn' : 'analyze',
            result.outcome === 'measured' || result.outcome === 'reused'
              ? `Whole-track beat grid ${result.grid.status} for ${label}${'device' in result && result.device ? ` (${result.device})` : ''}`
              : `Whole-track beat grid ${result.outcome} for ${label}${'reason' in result ? `: ${result.reason}` : ''}`);
          if (result.outcome === 'unavailable') throw new Error(result.reason);
          if (result.outcome === 'measured') {
            run.lastGridMs = gridElapsedMs;
            if (result.grid.status === 'ready') run.ready++;
            else run.sparse++;
            run.device = result.device ?? null;
            run.fallbackReason = result.fallbackReason ?? null;
          } else if (result.outcome === 'reused') {
            if (selectedScan && result.grid.status === 'ready') run.ready++;
            else run.skipped++;
          } else if (result.outcome === 'missing') run.skipped++;
          else run.failed++;
          let cuesRefreshed = false;
          if ((result.outcome === 'measured' || result.outcome === 'reused') && result.grid.status === 'ready' && prepareCues) {
            const info = getTrackLite(id);
            if (info?.bpm == null || info.bpm < 90 || info.bpm > 180 || !stemBeatsDanceGenres(info.genres)) {
              run.cueSkipped++;
            } else if (settings.get().transitions.stemsEnabled === false
              || settings.get().transitions.stemsStyle !== 'new-style'
              || settings.get().transitions.newStyleStemBeats !== true) {
              run.cueSkipped++;
            } else if (cueAnalyzerUnavailable) {
              run.cueSkipped++;
            } else {
              const cuesStarted = performance.now();
              log?.('analyze', `Stem Beats cues: preparing ${label}`);
              let cues: Awaited<ReturnType<typeof prepareStemBeatsCues>>;
              do {
                const attemptStarted = performance.now();
                cues = await prepareStemBeatsCues(id, retaggedOnly || (selectedScan && refreshCues))
                  .catch(() => ({ outcome: 'failed' as const, reason: 'Cue analysis request failed.' }));
                if (cues.outcome === 'measured') run.lastCueMs = Math.round(performance.now() - attemptStarted);
                if (cues.outcome !== 'conflict' || (cues.code !== 'grid-busy' && cues.code !== 'stems-busy')) break;
                run.waiting = true;
                await delay(waitMs);
              } while (run.status === 'running');
              run.waiting = false;
              if (run.status !== 'running' && cues.outcome === 'conflict') {
                // The user stopped the job while it waited for the analyzer;
                // this is unfinished cue work, not a failed cue measurement.
              } else if (cues.outcome === 'measured' || cues.outcome === 'reused') {
                cuesRefreshed = true;
                if (cues.cues.incoming.length || cues.cues.outgoing.length) run.cuesPrepared++;
                else run.noCues++;
              } else if (cues.outcome === 'conflict' && cues.code === 'coverage') {
                run.cueSkipped++;
              } else if (cues.outcome === 'unavailable') {
                cueAnalyzerUnavailable = true;
                run.cueError = cues.reason;
                run.cueFailed++;
              } else {
                run.cueFailed++;
              }
              if (cues.outcome === 'measured' || cues.outcome === 'reused') {
                const incoming = cues.cues.incoming.length;
                const outgoing = cues.cues.outgoing.length;
                log?.('analyze', incoming || outgoing
                  ? `Stem Beats cues ready for ${label} (${incoming} incoming, ${outgoing} outgoing)`
                  : `Stem Beats cue scan found no cues for ${label}`);
              } else if (run.status === 'running') {
                log?.('warn', `Stem Beats cue prep ${cues.outcome} for ${label}${'reason' in cues ? `: ${cues.reason}` : ''}`);
              }
              logEvent('stemBeats.backfillCues', {
                trackId: id, elapsedMs: Math.round(performance.now() - cuesStarted),
                outcome: cues.outcome,
                incoming: 'cues' in cues ? cues.cues.incoming.length : null,
                outgoing: 'cues' in cues ? cues.cues.outgoing.length : null,
                reason: 'reason' in cues ? cues.reason : null,
              });
            }
          }
          if (retaggedOnly && (result.outcome === 'measured' || result.outcome === 'reused')) {
            let complete = true;
            if (prepareCues && result.grid.status === 'ready') {
              const info = getTrackLite(id);
              const eligibleForCues = info?.bpm != null && info.bpm >= 90 && info.bpm <= 180 && stemBeatsDanceGenres(info.genres);
              if (eligibleForCues) complete = cuesRefreshed;
            }
            if (complete) clearTransitionRefreshDue(id);
          }
          logEvent('beatGrid.backfillTrack', {
            trackId: id, elapsedMs: gridElapsedMs, outcome: result.outcome,
            device: 'device' in result ? result.device : null,
            fallbackReason: 'fallbackReason' in result ? result.fallbackReason : null,
            reason: 'reason' in result ? result.reason : null,
          });
          // Give the now-playing watcher a chance to claim the slot.
          if (run.status === 'running') await delay(yieldMs);
          break;
        }
        if (run.status !== 'running') break;
      }
      const cancelled = run.status === 'cancelling';
      run.status = cancelled ? 'cancelled' : 'complete';
      log?.('analyze', run.kind === 'half-bar-drops'
        ? `Bar-line job ${run.status}: ${run.ready} measured (${run.clearDrops} drops clear enough to place the bar line, ${run.kicksMeasured} with their kicks, ${run.structuresMeasured} bar structures), ${run.skipped} skipped, ${run.failed} failed`
        : run.kind === 'stem-beats'
        ? `Stem Beats cue job ${run.status}: ${run.cuesPrepared} cue-ready, ${run.noCues} no cues, ${run.cueSkipped} skipped, ${run.cueFailed} failed`
        : `Transition-data job ${run.status}: ${run.ready} grids ready, ${run.sparse} sparse, ${run.skipped} skipped, ${run.failed} failed${run.prepareCues ? `; Stem Beats cues ${run.cuesPrepared} ready, ${run.noCues} empty, ${run.cueSkipped} skipped, ${run.cueFailed} failed` : ''}${run.prepareBlend ? '; Stem Blend timing uses the shared whole-track grids and saved acoustic outro cues' : ''}`);
    } catch (error) {
      run.status = 'failed';
      run.error = error instanceof Error ? error.message : 'Library preparation failed.';
      log?.('warn', `${run.kind === 'stem-beats' ? 'Stem Beats cue' : 'Transition-data'} job failed: ${run.error}`);
    } finally {
      run.endedAt = Date.now();
      run.waiting = false;
      requestBeatGridCoverageRefresh({ now: true });
      expireHotMixCensus();
    }
  })();
  return true;
}
