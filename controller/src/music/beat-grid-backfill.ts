import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import { probeListenerCount } from '../broadcast/listeners.js';
import { logEvent } from '../observability/events.js';
import * as settings from '../settings.js';
import { quietAfterMinutes, quietGateDecision, quietOnlyEnabled, type QuietState } from './analyze-quiet-pure.js';
import { isHeld, servedFilter } from './held-rows.js';
import { getDb, getDbNonce } from './library-db.js';
import { compactLegacyWholeBeatGridRows, prepareWholeBeatGrid, wholeBeatGridEnabled } from './whole-beat-grid.js';

// Size is the inexpensive staleness check. Preparation and playback still
// validate the complete source fingerprint before accepting a grid.
const currentGrid = `g.track_id IS NOT NULL AND (t.file_size IS NULL OR t.file_size = g.source_bytes)`;
const libraryRows = 'FROM tracks t LEFT JOIN whole_track_beat_grids g ON g.track_id = t.id';
type Counts = { total: number; whole: number; legacy: number };
let counts: Counts | null = null;
let countsExpire = 0;
let countsNonce = '';
let counting: Promise<void> | null = null;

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

async function readBeatGridCounts() {
  const db = getDb();
  const nonce = getDbNonce();
  if (!db) return;
  const next: Counts = { total: 0, whole: 0, legacy: 0 };
  const window = db.prepare('SELECT rowid FROM tracks WHERE rowid > ? ORDER BY rowid LIMIT 64').pluck();
  const tally = db.prepare(`SELECT count(*) AS total,
      count(CASE WHEN ${currentGrid} AND g.status = 'ready' THEN 1 END) AS whole,
      count(CASE WHEN json_array_length(CASE WHEN json_valid(t.bars_json) THEN t.bars_json END) > 0
        OR json_array_length(CASE WHEN json_valid(t.outro_json) THEN t.outro_json END, '$.bars') > 0 THEN 1 END) AS legacy
      ${libraryRows} WHERE t.rowid > ? AND t.rowid <= ?`);
  let from = 0;
  for (;;) {
    await yieldTurn();
    if (db !== getDb() || nonce !== getDbNonce()) return;
    const to = (window.all(from) as number[]).at(-1);
    if (to == null) break;
    const chunk = tally.get(from, to) as Counts;
    next.total += chunk.total;
    next.whole += chunk.whole;
    next.legacy += chunk.legacy;
    compactLegacyWholeBeatGridRows(from, to);
    from = to;
  }
  counts = next;
  countsExpire = Date.now() + 60_000;
  countsNonce = nonce;
}

export function beatGridStatus() {
  if (getDb() && (countsNonce !== getDbNonce() || Date.now() >= countsExpire)) {
    counting ??= readBeatGridCounts()
      .catch(error => console.warn('[beat-grid] coverage count failed', error))
      .finally(() => { counting = null; });
  }
  return {
    enabled: wholeBeatGridEnabled(), paused: settings.get().audio.beatGridBackgroundPaused,
    pickTimeDevice: settings.get().audio.beatGridPickTimeDevice,
    counts: countsNonce === getDbNonce() ? counts : null, job,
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
          if (run.waiting) { await delay(1500); continue; }
          if (run.status !== 'running') break;
          if (isHeld(id)) { run.skipped++; break; }
          const started = performance.now();
          const result = await prepareWholeBeatGrid(id, 'gpu', refresh).catch(() => ({ outcome: 'failed' as const, reason: 'Analysis request failed.' }));
          if (result.outcome === 'conflict' && result.reason === 'A beat grid is already being prepared.') {
            await delay(1500);
            continue;
          }
          if (result.outcome === 'conflict' && result.reason === 'The analyzer is busy with pick-time stem separation.') {
            run.waiting = true;
            await delay(1500);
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
          if (run.status === 'running') await delay(1600);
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
      countsExpire = 0;
    }
  })();
  return true;
}
