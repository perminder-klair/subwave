// The last step of a normal library run while a show has DJ Hot Mix on: measure
// what the seams and the picks read, for the new tracks that lack it. When it
// runs and what it takes is beat-grid-run-policy.ts; the measuring is
// the Backfill's own (whole-beat-grid.ts prepareWholeBeatGrid for a track
// without a grid, prepareHalfBarDrop for a stored one), a track at a time.
//
// It runs in the run's own process, so the run's pidfile lock covers it (the
// controller's background grids, pick-time stems and Backfill stand aside), and
// the run's Stop, which ends the process, ends it: every track is saved as it
// is measured. Quiet times are asked before each track, and so are the saved
// settings, so turning Hot Mix or the grids off, or pausing automatic
// preparation, ends the step.
//
// Failures are bounded three ways. A track is tried three times over all runs
// (library-db/grid-attempts.ts); MAX_FAILURE_RUN failures in a row end the
// step, and a run of more than SYSTEMIC_FAILURE_RUN counts against no track,
// since that many say the pass is at fault; an analyzer that cannot measure
// ends it at once. The step never fails the run.

import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import * as analyzer from './analyzer.js';
import { failureCountsAgainstTrack } from './analyze-capability.js';
import { createQuietWait, savedSettings } from './analyze.js';
import { GRID_LIBRARY_ROWS_SQL, MISSING_GRID_SQL } from './beat-grid-coverage.js';
import { gridJobButton, gridRunDecision, olderLine, planGridRun, runScopeLine, waitingLine, type GridRunItem } from './beat-grid-run-policy.js';
import { isHeld, servedFilter } from './held-rows.js';
import { hotMixStretchWanted } from './hot-mix-policy.js';
import * as db from './library-db.js';
import { pendingSourceSwitch } from './source-switch.js';
import { makeEventLogger, reportProgress } from './tagger-progress.js';
import { canMeasureBarStructures, gridEvidenceDue, prepareHalfBarDrop, prepareWholeBeatGrid } from './whole-beat-grid.js';

const say = makeEventLogger('analyze');
const LABEL = 'Measuring for Hot Mix';
export const MAX_FAILURE_RUN = 25;
// How often a busy analyzer slot is asked again for one track.
const BUSY_TRIES = 40;
const BUSY_WAIT_MS = 1500;

const n = (v: number) => v.toLocaleString('en-GB');

export interface GridRunStats { scope: number; measured: number; skipped: number; failed: number; stopped: string | null }

/** Called by every library walk before its first row: are the tracks it adds new for Hot Mix? */
export async function markTracksThisWalkAdds(): Promise<void> {
  try {
    db.setNewTrackMarking(hotMixStretchWanted(await savedSettings()));
  } catch (err) {
    say('warning', `Tracks added by this run may not be measured for Hot Mix by themselves: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// The new tracks with something left to measure. One with nothing left stops
// being new here, whoever measured it; not while the analyzer cannot measure
// bar structures, since then nobody asked for them.
async function dueNewTracks(structures: boolean): Promise<GridRunItem[]> {
  const read = db.requireDb().prepare(`SELECT t.file_size AS bytes, g.revision, g.status = 'ready' AS ready, ${MISSING_GRID_SQL} AS missing
    ${GRID_LIBRARY_ROWS_SQL} WHERE t.id = ?`);
  const served = servedFilter();
  const due: GridRunItem[] = [];
  for (const [i, id] of db.newTrackIds().entries()) {
    if (i % 200 === 199) await yieldTurn();
    if (served && !served(id)) continue;
    const r = read.get(id) as { bytes: number | null; revision: string | null; ready: number; missing: number } | undefined;
    if (!r) continue;
    if (r.missing) due.push({ id, kind: 'grid', subject: `file ${r.bytes ?? 'unknown'}` });
    else if (r.ready && gridEvidenceDue(id, structures)) due.push({ id, kind: 'evidence', subject: `grid ${r.revision}` });
    else if (structures) db.clearNewTrack(id);
  }
  return due;
}

// The library's other tracks without a grid.
function olderWithoutGrid(): number {
  const fresh = new Set(db.newTrackIds());
  const served = servedFilter();
  const ids = db.requireDb().prepare(`SELECT t.id ${GRID_LIBRARY_ROWS_SQL} WHERE ${MISSING_GRID_SQL}`).pluck().all() as string[];
  return ids.filter((id) => !fresh.has(id) && (!served || served(id))).length;
}

type Outcome = { kind: 'measured' | 'skipped' } | { kind: 'failed' | 'unavailable'; reason: string };

async function measureOne(item: GridRunItem, structures: boolean): Promise<Outcome> {
  for (let tries = 1; ; tries++) {
    const r = await (item.kind === 'grid' ? prepareWholeBeatGrid(item.id, 'gpu') : prepareHalfBarDrop(item.id, 'beat-grid', structures))
      .catch(() => ({ outcome: 'failed' as const, reason: 'Analysis request failed.' }));
    if (r.outcome === 'conflict') {
      if ((r.code === 'grid-busy' || r.code === 'stems-busy') && tries < BUSY_TRIES) {
        await delay(BUSY_WAIT_MS);
        continue;
      }
      // The recording is not the size the library has: the same on every run.
      return r.code === 'size' ? { kind: 'failed', reason: r.reason } : { kind: 'skipped' };
    }
    if (r.outcome === 'failed' || r.outcome === 'unavailable') return { kind: r.outcome, reason: r.reason };
    return { kind: r.outcome === 'measured' || r.outcome === 'reused' ? 'measured' : 'skipped' };
  }
}

/** The step. Null when it measured nothing. Never throws. */
export async function measureForHotMix({ limit }: { limit?: number } = {}): Promise<GridRunStats | null> {
  const stats: GridRunStats = { scope: 0, measured: 0, skipped: 0, failed: 0, stopped: null };
  try {
    const saved = await savedSettings();
    const decision = gridRunDecision(saved);
    if (!decision.run && !decision.why) return null;
    const why = !decision.run ? decision.why!
      // Until a walk has carried the old library across, its tracks look new.
      : pendingSourceSwitch() ? 'the change of music source is not finished'
        : !(await analyzer.isAvailable()) ? 'the analyzer does not answer' : null;
    if (why) {
      say('info', waitingLine(why, db.newTrackIds().length));
      return null;
    }
    reportProgress({ phase: 'analyze', label: 'Finding new tracks to measure for Hot Mix' });
    const structures = await canMeasureBarStructures();
    const plan = planGridRun(await dueNewTracks(structures), db.gridRunFailures(), limit);
    const button = gridJobButton(saved);
    const older = olderWithoutGrid();
    if (older) say('info', olderLine(older, button));
    if (plan.givenUp) {
      say('info', `Hot Mix measuring leaves out ${n(plan.givenUp)} new after three failures each; ${button} still tries them`);
    }
    if (!plan.items.length) return null;
    stats.scope = plan.items.length;
    say('info', runScopeLine(plan));
    await measureAll(plan.items, structures, stats);
  } catch (err) {
    stats.stopped = err instanceof Error ? err.message : String(err);
  }
  if (!stats.stopped) reportProgress({ phase: 'analyze', label: LABEL, done: stats.scope, total: stats.scope, errors: stats.failed || undefined });
  say(stats.stopped ? 'warning' : 'success', `Hot Mix measuring ${stats.stopped ? `stopped (${stats.stopped})` : 'done'} — ` +
    `${n(stats.measured)} of ${n(stats.scope)} measured` +
    `${stats.skipped ? `, ${n(stats.skipped)} skipped` : ''}${stats.failed ? `, ${n(stats.failed)} failed` : ''}`);
  return stats;
}

async function measureAll(items: readonly GridRunItem[], structures: boolean, stats: GridRunStats): Promise<void> {
  const quiet = createQuietWait(LABEL);
  const nonce = db.getDbNonce();
  let inARow = 0;
  let evidenceOff = false;
  // Failures not yet counted: an answer proves they were about their files.
  let pending: Array<{ item: GridRunItem; reason: string }> = [];
  const countPending = () => {
    for (const f of pending) db.recordGridRunFailure(f.item.id, f.item.subject, f.reason);
    pending = [];
  };
  for (const [i, item] of items.entries()) {
    reportProgress({ phase: 'analyze', label: LABEL, done: i, total: items.length, errors: stats.failed || undefined });
    await quiet({ done: i, total: items.length });
    const now = gridRunDecision(await savedSettings());
    if (!now.run) stats.stopped = now.why ?? 'no show has Hot Mix on any more';
    else if (nonce !== db.getDbNonce()) stats.stopped = 'the library changed';
    if (stats.stopped) break;
    if (isHeld(item.id) || (evidenceOff && item.kind === 'evidence')) {
      stats.skipped++;
      continue;
    }
    const r = await measureOne(item, structures);
    if (r.kind === 'unavailable') {
      if (item.kind === 'grid') {
        stats.stopped = r.reason;
        break;
      }
      // An analyzer without the drop or the kicks can still measure grids.
      evidenceOff = true;
      stats.skipped++;
      say('warning', `Stored beat grids are skipped this run: ${r.reason}`);
    } else if (r.kind === 'failed') {
      stats.failed++;
      inARow++;
      console.log(`[analyze] ${item.id} not measured for Hot Mix: ${r.reason}`);
      if (failureCountsAgainstTrack(inARow)) pending.push({ item, reason: r.reason });
      else pending = [];
      if (inARow >= MAX_FAILURE_RUN) {
        stats.stopped = `${MAX_FAILURE_RUN} tracks in a row failed; the last: ${r.reason}`;
        break;
      }
    } else {
      inARow = 0;
      countPending();
      if (r.kind === 'measured') {
        stats.measured++;
        // An answer that leaves the grid wanting (an analyzer from before the
        // kicks) is an attempt too, or every run would ask again.
        const due = gridEvidenceDue(item.id, structures);
        if (item.kind === 'evidence' && due) db.recordGridRunFailure(item.id, item.subject, 'still due after an answer');
        else db.clearGridRunFailure(item.id);
        // Measured: no longer new, so a file replaced later is not either.
        if (!due && structures) db.clearNewTrack(item.id);
      } else stats.skipped++;
    }
  }
  countPending();
}
