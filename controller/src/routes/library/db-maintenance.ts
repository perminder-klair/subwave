// Settings → Backup → "Database maintenance": the library database's
// report, the "vacuum on next restart" flag and the rollback copies. The work
// and the files are music/db-maintenance-state.ts's; the boot run is its
// runPendingDbMaintenance(), called from server.ts before the library opens.
//
//   GET    /library/db-maintenance                    stored figures only, never a scan
//   POST   /library/db-maintenance/report             202, a background refresh (one at a time)
//   POST   /library/db-maintenance/vacuum-on-restart  {restartNow}: the flag; 202 + exit when restarting
//   DELETE /library/db-maintenance/vacuum-on-restart  removes the flag
//   DELETE /library/db-maintenance/rollback/:name     one rollback copy, by the CLI's anchored name only
import { utimesSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { STATE_DIR } from '../../config.js';
import { dbMaintenanceVacuumBodySchema, type DbMaintenanceVacuumBody } from '../../schemas/db-maintenance.js';
import {
  RollbackDeleteRefusal, clearPending, dbMaintenanceState, deleteRollbackCopy, listRollbackCopies,
  planPending, readStoredReport, requestReportRefresh, writePending, type ReportRunner,
} from '../../music/db-maintenance-state.js';

// After the 202 has gone: leave through the graceful shutdown (server.ts
// SIGTERM: TTS workers reaped, the library's WAL folded back), so the
// supervisor (compose's restart policy) starts us again and the boot hook
// runs. `tsx watch` does not respawn a cleanly exited child, so in dev bump
// this module's mtime to make the watcher relaunch us, as the station switch
// does (routes/stations.ts).
function restartController(): void {
  console.log('[db-maintenance] restarting the controller to run the database maintenance');
  if (process.env.NODE_ENV !== 'production') {
    try {
      const now = new Date();
      utimesSync(fileURLToPath(import.meta.url), now, now);
    } catch {
      // best-effort; worst case is a manual restart
    }
  }
  process.kill(process.pid, 'SIGTERM');
}

export interface DbMaintenanceRouterOptions {
  stateDir?: () => string;
  runner?: ReportRunner;
  // Called once the "restart now" answer has been sent.
  exit?: () => void;
  restartDelayMs?: number;
  now?: () => Date;
}

export function createDbMaintenanceRouter(opts: DbMaintenanceRouterOptions = {}) {
  const router = express.Router();
  const dir = opts.stateDir ?? (() => STATE_DIR);
  const exit = opts.exit ?? restartController;
  const delay = opts.restartDelayMs ?? 500;
  const now = opts.now ?? (() => new Date());

  router.get('/library/db-maintenance', requireAdmin, (_req, res) => {
    try {
      res.json(dbMaintenanceState(dir()));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/library/db-maintenance/report', requireAdmin, (_req, res) => {
    const { started } = requestReportRefresh({ stateDir: dir(), runner: opts.runner });
    res.status(202).json({ refreshing: true, started });
  });

  router.post('/library/db-maintenance/vacuum-on-restart', requireAdmin, validateBody(dbMaintenanceVacuumBodySchema), (req, res) => {
    const { restartNow } = req.body as DbMaintenanceVacuumBody;
    const stateDir = dir();
    const pending = planPending(readStoredReport(stateDir), now());
    try {
      writePending(stateDir, pending);
    } catch (err) {
      return res.status(500).json({ error: `could not write the flag: ${(err as Error).message}` });
    }
    console.log(`[db-maintenance] vacuum flagged for the next controller start${pending.rebuild ? ' (rebuild --auto first)' : ''}${restartNow ? '; restarting now' : ''}`);
    if (!restartNow) return res.json({ pending, restarting: false });
    // The answer first, then the exit: the console must hear the 202.
    res.on('finish', () => { setTimeout(exit, delay); });
    res.status(202).json({ pending, restarting: true });
  });

  router.delete('/library/db-maintenance/vacuum-on-restart', requireAdmin, (_req, res) => {
    if (!clearPending(dir())) return res.status(500).json({ error: 'could not remove the flag file' });
    res.json({ pending: null });
  });

  router.delete('/library/db-maintenance/rollback/:name', requireAdmin, (req, res) => {
    const stateDir = dir();
    const name = String(req.params.name ?? '');
    try {
      deleteRollbackCopy(stateDir, name);
    } catch (err) {
      const status = err instanceof RollbackDeleteRefusal ? err.status : 500;
      return res.status(status).json({ error: (err as Error).message });
    }
    console.log(`[db-maintenance] deleted rollback copy ${name}`);
    res.json({ deleted: name, rollbackCopies: listRollbackCopies(stateDir) });
  });

  return router;
}

export const router = createDbMaintenanceRouter();
