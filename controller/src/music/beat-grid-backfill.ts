import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import { probeListenerCount } from '../broadcast/listeners.js';
import { logEvent } from '../observability/events.js';
import * as settings from '../settings.js';
import { quietAfterMinutes, quietGateDecision, quietOnlyEnabled, type QuietState } from './analyze-quiet-pure.js';
import { isHeld, servedFilter } from './held-rows.js';
import { getDb, getDbNonce } from './library-db.js';
import { CURRENT_GRID_SQL, GRID_LIBRARY_ROWS_SQL, beatGridCounts, requestBeatGridCoverageRefresh } from './beat-grid-coverage.js';
import { prepareWholeBeatGrid, wholeBeatGridEnabled } from './whole-beat-grid.js';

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
  status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
  total: number;
  ready: number;
  sparse: number;
  skipped: number;
  failed: number;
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
  return {
    enabled: wholeBeatGridEnabled(), paused: settings.get().audio.beatGridBackgroundPaused,
    pickTimeDevice: settings.get().audio.beatGridPickTimeDevice,
    counts: beatGridCounts(), job,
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

export function startBeatGridBackfill(limit: number, refresh: boolean, maintenanceRunning: () => boolean) {
  if (job?.status === 'running' || job?.status === 'cancelling' || maintenanceRunning()) return false;
  const db = getDb();
  if (!db) return false;
  const nonce = getDbNonce();
  const eligible = refresh ? 'g.track_id IS NOT NULL' :
    `NOT coalesce((${currentGrid}) AND g.status IN ('ready', 'sparse'), 0)`;
  const run: Backfill = {
    status: 'running', total: 0, ready: 0, sparse: 0, skipped: 0, failed: 0,
    waiting: false, paused: false, device: null, fallbackReason: null, error: null,
  };
  job = run;
  void (async () => {
    let quiet: QuietState = { quietSince: null };
    try {
      const window = db.prepare(`SELECT t.rowid, t.id, (${eligible}) AS eligible
        ${libraryRows} WHERE t.rowid > ? ORDER BY t.rowid LIMIT 64`);
      const served = servedFilter();
      const ids: string[] = [];
      let from = 0;
      while (run.status === 'running' && (limit === 0 || ids.length < limit)) {
        await yieldTurn();
        if (db !== getDb() || nonce !== getDbNonce()) throw new Error('The library changed.');
        const rows = window.all(from) as { rowid: number; id: string; eligible: number | null }[];
        if (!rows.length) break;
        from = rows[rows.length - 1].rowid;
        for (const row of rows) {
          if (row.eligible && (!served || served(row.id))) ids.push(row.id);
        }
      }
      if (limit > 0) ids.length = Math.min(ids.length, limit);
      run.total = ids.length;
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
          if (isHeld(id)) { run.skipped++; break; }
          const started = performance.now();
          const result = await prepareWholeBeatGrid(id, 'gpu', refresh).catch(() => ({ outcome: 'failed' as const, reason: 'Analysis request failed.' }));
          if (result.outcome === 'conflict' && result.code === 'grid-busy') {
            await delay(waitMs);
            continue;
          }
          if (result.outcome === 'conflict' && result.code === 'stems-busy') {
            run.waiting = true;
            await delay(waitMs);
            continue;
          }
          if (result.outcome === 'unavailable') throw new Error(result.reason);
          if (result.outcome === 'measured') {
            if (result.grid.status === 'ready') run.ready++;
            else run.sparse++;
            run.device = result.device ?? null;
            run.fallbackReason = result.fallbackReason ?? null;
          } else if (result.outcome === 'reused' || result.outcome === 'missing') run.skipped++;
          else run.failed++;
          logEvent('beatGrid.backfillTrack', {
            trackId: id, elapsedMs: Math.round(performance.now() - started), outcome: result.outcome,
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
    } catch (error) {
      run.status = 'failed';
      run.error = error instanceof Error ? error.message : 'Beat grid backfill failed.';
    } finally {
      run.waiting = false;
      requestBeatGridCoverageRefresh({ now: true });
    }
  })();
  return true;
}
