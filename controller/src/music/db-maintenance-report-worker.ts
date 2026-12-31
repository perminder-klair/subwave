// The report scan for the admin's "Database maintenance" card, in a worker
// thread so the dbstat walk over every page (seconds on a 2 GB library) never
// holds the controller's event loop. It runs the CLI's own read-only report
// (db-maintenance-cli.ts collectReport) and posts the stored shape
// (db-maintenance-state.ts summariseReport) back, or `{ error }`.
import { realpathSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { collectReport, openReadOnly } from './db-maintenance-cli.js';
import { resolveDbPath } from './db-maintenance-policy.js';
import { summariseReport } from './db-maintenance-state.js';

const { stateDir, db } = workerData as { stateDir: string; db: string };
try {
  const started = Date.now();
  const path = resolveDbPath(stateDir, db, realpathSync);
  const d = openReadOnly(path);
  try {
    const report = collectReport(d, path);
    parentPort?.postMessage({ report: summariseReport(report, db, new Date(started), Date.now() - started) });
  } finally {
    d.close();
  }
} catch (err) {
  parentPort?.postMessage({ error: err instanceof Error ? err.message : String(err) });
}
