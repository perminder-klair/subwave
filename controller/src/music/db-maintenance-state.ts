// Database maintenance from the admin (Settings → Backup → "Database
// maintenance", routes/library/db-maintenance.ts). Everything here runs the
// code of `npm run db-maintenance` (db-maintenance-cli.ts), never a second
// copy of it, and keeps three small files in the station's state dir:
//
// - db-maintenance-report.json: the last report. The dbstat scan behind it
//   reads every page (seconds on a 2 GB library), so it never runs on the read
//   path: GET serves this file (null until taken), and only
//   requestReportRefresh() scans, in a worker thread, one at a time. A write
//   that changes the file drops it (cli forgetStoredReport: a rebuild, a
//   vacuum, from the CLI or the boot run; forgetLibraryReport: a restore).
// - db-maintenance-pending.json: "vacuum on next restart". The boot hook,
//   runPendingDbMaintenance(), runs it before the library is opened for
//   service: rollback copy, `rebuild --auto` when asked, VACUUM, then
//   integrity_check, exactly the CLI's runRebuild()/runVacuum().
// - db-maintenance-last-run.json: what that run did, written when it starts
//   and again when it ends, so a run the process never finished reads as
//   interrupted rather than as nothing.
//
// The boot hook is never fatal (root CLAUDE.md, state bootstrap): every
// failure is caught, recorded and logged, and the controller starts on the
// database as it is. It removes the flag BEFORE writing anything, so a run
// that fails, or a process killed half-way, never runs again on the next boot;
// a flag it cannot remove is refused, for the same reason.
//
// Rollback copies are listed and deleted only by the CLI's own anchored name
// grammar (rollbackCopyPattern), as plain regular files in the state dir:
// never a link, never a path, never anything else.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  DB_MAINTENANCE_TOP_BTREES,
  dbMaintenancePendingSchema, dbMaintenanceReportSchema, dbMaintenanceRunResultSchema,
  type DbMaintenancePending, type DbMaintenanceReport, type DbMaintenanceRollbackCopy,
  type DbMaintenanceRunResult, type DbMaintenanceState,
} from '../schemas/db-maintenance.js';
import { writeFileAtomicSync } from '../util/atomic-file.js';
import {
  type Log, type Report, Refusal, diskFree, fileBytes, forgetStoredReport, runRebuild, runVacuum, scratchDisk,
} from './db-maintenance-cli.js';
import {
  type ScratchDisk, DEFAULT_DB, REPORT_FILE, isRollbackCopyName, resolveDbPath, vacuumBytesNeeded, vacuumSpaceRefusal,
} from './db-maintenance-policy.js';

export { REPORT_FILE };
export const PENDING_FILE = 'db-maintenance-pending.json';
export const LAST_RUN_FILE = 'db-maintenance-last-run.json';

// A boot run keeps at most this many of its log lines in the result file.
const RESULT_LOG_LINES = 200;

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// ── Report ─────────────────────────────────────────────────────────────────

// The stored shape of a CLI report: the file, the biggest b-trees, the
// flagged tables and what a VACUUM could give back.
export function summariseReport(r: Report, db: string, takenAt: Date, durationMs: number): DbMaintenanceReport {
  return {
    db,
    takenAt: takenAt.toISOString(),
    durationMs: Math.max(0, Math.round(durationMs)),
    fileBytes: r.fileBytes,
    pageSize: r.pageSize,
    pageCount: r.pageCount,
    freelistBytes: r.freelistBytes,
    journalMode: r.journalMode,
    unusedBytes: r.unusedBytes,
    vacuumEstimateBytes: r.vacuumEstimateBytes,
    btreeCount: r.btrees.length,
    top: r.btrees.slice(0, DB_MAINTENANCE_TOP_BTREES).map((b) => ({
      name: b.name,
      kind: b.kind,
      table: b.table,
      withoutRowid: b.withoutRowid,
      diskBytes: b.diskBytes,
      payloadBytes: b.payloadBytes,
      unusedBytes: b.unusedBytes,
      fillPct: b.diskBytes ? Math.min(100, Math.round(100 * b.payloadBytes / b.diskBytes)) : null,
      overflowPages: b.overflowPages,
    })),
    flagged: r.flagged.map((f) => ({ ...f })),
    withoutRowidFine: r.btrees
      .filter((b) => b.withoutRowid && !r.flagged.some((f) => f.table === b.name))
      .map((b) => b.name),
  };
}

function readJson<T>(path: string, parse: (v: unknown) => T): T | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  try {
    return parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export function readStoredReport(stateDir: string, db = DEFAULT_DB): DbMaintenanceReport | null {
  const r = readJson(join(stateDir, REPORT_FILE), (v) => dbMaintenanceReportSchema.parse(v));
  return r && r.db === db ? r : null;
}

function writeJson(path: string, value: unknown): void {
  writeFileAtomicSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function removeIfThere(path: string): boolean {
  try {
    unlinkSync(path);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

export type ReportRunner = (stateDir: string, db: string) => Promise<DbMaintenanceReport>;

// The scan, off the event loop: a worker thread opens the file read-only and
// runs the CLI's collectReport() (db-maintenance-report-worker.ts).
export const reportInWorker: ReportRunner = (stateDir, db) => new Promise((resolve, reject) => {
  const worker = new Worker(new URL('./db-maintenance-report-worker.ts', import.meta.url), { workerData: { stateDir, db } });
  let settled = false;
  worker.once('message', (m: { report?: unknown; error?: string }) => {
    settled = true;
    if (m.error) return reject(new Error(m.error));
    const parsed = dbMaintenanceReportSchema.safeParse(m.report);
    if (parsed.success) resolve(parsed.data);
    else reject(new Error('the report worker sent a report this controller cannot read'));
  });
  worker.once('error', (err) => { if (!settled) { settled = true; reject(err); } });
  worker.once('exit', (code) => { if (!settled) { settled = true; reject(new Error(`the report worker stopped (exit ${code}) before reporting`)); } });
});

let refreshing: Promise<void> | null = null;
let refreshError: string | null = null;
// Bumped by forgetLibraryReport(): a scan that began before a restore read the
// replaced file, so it stores nothing.
let reportGeneration = 0;

// One refresh at a time: a second press while one runs joins it.
export function requestReportRefresh(opts: { stateDir: string; db?: string; runner?: ReportRunner }): { started: boolean } {
  if (refreshing) return { started: false };
  const db = opts.db ?? DEFAULT_DB;
  const runner = opts.runner ?? reportInWorker;
  const generation = reportGeneration;
  refreshing = (async () => {
    try {
      const report = await runner(opts.stateDir, db);
      if (generation !== reportGeneration) {
        console.log('[db-maintenance] report dropped: library.db was replaced while it was taken');
        return;
      }
      writeJson(join(opts.stateDir, REPORT_FILE), report);
      refreshError = null;
    } catch (err) {
      refreshError = message(err);
      console.warn(`[db-maintenance] report failed: ${refreshError}`);
    } finally {
      refreshing = null;
    }
  })();
  return { started: true };
}

// A backup restore replaced library.db (routes/backup.ts): its stored report,
// and any scan still running over the old file, describe a file that is gone.
export function forgetLibraryReport(stateDir: string): void {
  reportGeneration++;
  forgetStoredReport(stateDir, join(stateDir, DEFAULT_DB));
}

export function reportRefreshState(): { refreshing: boolean; refreshError: string | null } {
  return { refreshing: refreshing !== null, refreshError };
}

// Tests: wait for the running refresh, if any.
export async function reportRefreshSettled(): Promise<void> {
  await refreshing;
}

// ── Pending flag ───────────────────────────────────────────────────────────

export function readPending(stateDir: string): DbMaintenancePending | null {
  return readJson(join(stateDir, PENDING_FILE), (v) => dbMaintenancePendingSchema.parse(v));
}

// Rebuild first when the stored report flagged a table, or when no report
// says either way (`rebuild --auto` then decides by itself); the rollback copy
// always.
export function planPending(report: DbMaintenanceReport | null, at: Date, db = DEFAULT_DB): DbMaintenancePending {
  return { requestedAt: at.toISOString(), db, rebuild: report ? report.flagged.length > 0 : true, vacuum: true, backup: true };
}

export function writePending(stateDir: string, pending: DbMaintenancePending): void {
  writeJson(join(stateDir, PENDING_FILE), pending);
}

export function clearPending(stateDir: string): boolean {
  return removeIfThere(join(stateDir, PENDING_FILE));
}

export function readLastRun(stateDir: string): DbMaintenanceRunResult | null {
  return readJson(join(stateDir, LAST_RUN_FILE), (v) => dbMaintenanceRunResultSchema.parse(v));
}

// ── Rollback copies ────────────────────────────────────────────────────────

export function listRollbackCopies(stateDir: string, db = DEFAULT_DB): DbMaintenanceRollbackCopy[] {
  let names: string[];
  try {
    names = readdirSync(stateDir);
  } catch {
    return [];
  }
  const out: DbMaintenanceRollbackCopy[] = [];
  for (const name of names) {
    if (!isRollbackCopyName(name, db)) continue;
    try {
      const st = lstatSync(join(stateDir, name));
      if (!st.isFile()) continue;
      out.push({ name, bytes: st.size, modifiedAt: st.mtime.toISOString() });
    } catch { /* gone meanwhile */ }
  }
  // Newest first: by the name's UTC stamp, then its `-N` attempt.
  const order = (name: string): [string, number] => {
    const m = /-(\d{8}T\d{6}Z)(?:-(\d+))?\.db$/.exec(name);
    return [m?.[1] ?? '', Number(m?.[2] ?? 1)];
  };
  return out.sort((a, b) => {
    const [sa, na] = order(a.name);
    const [sb, nb] = order(b.name);
    return sa === sb ? nb - na : (sa < sb ? 1 : -1);
  });
}

export class RollbackDeleteRefusal extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

// Deletes one rollback copy, refusing anything but a plain regular file in the
// state dir whose name the CLI's own grammar matches.
export function deleteRollbackCopy(stateDir: string, name: string, db = DEFAULT_DB): void {
  if (!isRollbackCopyName(name, db)) throw new RollbackDeleteRefusal(`${JSON.stringify(name)} is not a rollback copy name (${db}.pre-maintenance-<UTC stamp>.db)`, 400);
  const path = join(stateDir, name);
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw new RollbackDeleteRefusal(`no rollback copy named ${name}`, 404);
  }
  // lstat: a link is never followed. The name holds no separator, so this is
  // a regular file directly in the state dir.
  if (!st.isFile()) throw new RollbackDeleteRefusal(`${name} is not a regular file (a link?); remove it by hand`, 400);
  unlinkSync(path);
}

export function dbMaintenanceState(stateDir: string, db = DEFAULT_DB, freeBytes: (dir: string) => number = diskFree): DbMaintenanceState {
  let diskFreeBytes: number | null = null;
  try { diskFreeBytes = freeBytes(stateDir); } catch { /* unknown */ }
  const dbPath = join(stateDir, db);
  const dbBytes = existsSync(dbPath) ? fileBytes(dbPath) : null;
  return {
    db,
    report: readStoredReport(stateDir, db),
    ...reportRefreshState(),
    pending: readPending(stateDir),
    lastRun: readLastRun(stateDir),
    rollbackCopies: listRollbackCopies(stateDir, db),
    diskFreeBytes,
    dbBytes,
    // The state dir's share of a boot run; a scratch dir on another disk is
    // checked by the run itself, which names it when it refuses.
    runNeedsBytes: dbBytes == null ? null : vacuumBytesNeeded(dbBytes, { backup: true, scratch: scratchDisk(stateDir, freeBytes) }),
  };
}

// ── Boot hook ──────────────────────────────────────────────────────────────

export interface BootEnv {
  stateDir: string;
  log?: Log;
  now?: () => Date;
  freeBytes?: (dir: string) => number;
  busyTimeoutMs?: number;
  // Tests: SQLite's temp dir as the disk check sees it (cli.scratchDisk()).
  scratch?: ScratchDisk | null;
  // Tests: the CLI steps, to make one throw.
  steps?: { rebuild?: typeof runRebuild; vacuum?: typeof runVacuum };
}

// Runs the flagged maintenance, if any, and returns what it did (null with no
// flag). Never throws.
export function runPendingDbMaintenance(env: BootEnv): DbMaintenanceRunResult | null {
  const log = env.log ?? ((l: string) => console.log(l));
  try {
    return runPending(env, log);
  } catch (err) {
    // Last resort: whatever went wrong outside the run itself (the flag is
    // already gone: runPending removes it before anything else can throw).
    log(`[db-maintenance] boot run failed: ${message(err)}; the controller starts on the database as it is`);
    return null;
  }
}

function runPending(env: BootEnv, log: Log): DbMaintenanceRunResult | null {
  const { stateDir } = env;
  const flag = join(stateDir, PENDING_FILE);
  if (!existsSync(flag)) return null;
  const now = env.now ?? (() => new Date());
  let pending: DbMaintenancePending | null = null;
  let unreadable: string | null = null;
  try {
    pending = dbMaintenancePendingSchema.parse(JSON.parse(readFileSync(flag, 'utf8')));
  } catch (err) {
    unreadable = message(err);
  }
  // Consumed before anything is written: a run that fails or is killed
  // half-way must never run again on the next boot.
  const consumed = clearPending(stateDir);

  const db = pending?.db ?? DEFAULT_DB;
  const result: DbMaintenanceRunResult = {
    db,
    startedAt: now().toISOString(),
    endedAt: null,
    ok: null,
    refused: false,
    error: null,
    rebuild: pending?.rebuild ?? false,
    rebuiltTables: [],
    beforeBytes: null,
    afterBytes: null,
    rollbackCopy: null,
    integrity: null,
    log: [],
  };
  const say: Log = (line) => {
    if (result.log.length < RESULT_LOG_LINES) result.log.push(line);
    log(line);
  };
  const record = () => {
    try {
      writeJson(join(stateDir, LAST_RUN_FILE), result);
    } catch (err) {
      log(`[db-maintenance] could not write ${LAST_RUN_FILE}: ${message(err)}`);
    }
  };
  record();
  let path: string | null = null;
  try {
    if (!consumed) throw new Refusal(`could not remove ${PENDING_FILE}, so the run could repeat on every boot; remove it by hand`);
    if (!pending) throw new Refusal(`${PENDING_FILE} could not be read (${unreadable}); nothing run`);
    say(`[db-maintenance] boot run for ${db}: ${pending.rebuild ? 'rebuild --auto, then ' : ''}vacuum${pending.backup ? ', with a rollback copy' : ''}`);
    path = resolveDbPath(stateDir, db, realpathSync);
    if (!existsSync(path)) throw new Refusal(`no database at ${path}`);
    const beforeBytes = fileBytes(path);
    result.beforeBytes = beforeBytes;
    const freeBytes = env.freeBytes ?? diskFree;
    const scratch = env.scratch !== undefined ? env.scratch : scratchDisk(dirname(path), freeBytes);
    const refusal = vacuumSpaceRefusal(freeBytes(dirname(path)), beforeBytes, { backup: pending.backup, scratch });
    if (refusal) throw new Refusal(refusal);
    const runEnv = { stateDir, log: say, now, freeBytes: env.freeBytes, busyTimeoutMs: env.busyTimeoutMs, scratch };
    let copied = false;
    if (pending.rebuild) {
      const r = (env.steps?.rebuild ?? runRebuild)(path, { tables: [], auto: true, dryRun: false, backup: pending.backup }, runEnv);
      if (r) {
        result.rebuiltTables = r.tables ?? [];
        if (r.rollbackCopy) { result.rollbackCopy = basename(r.rollbackCopy); copied = true; }
      }
    }
    // The rebuild's copy already holds the state before both steps.
    const v = (env.steps?.vacuum ?? runVacuum)(path, { dryRun: false, backup: pending.backup && !copied }, runEnv);
    if (v) {
      if (v.rollbackCopy) result.rollbackCopy = basename(v.rollbackCopy);
      result.integrity = v.integrity ?? null;
    }
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.refused = err instanceof Refusal;
    result.error = message(err);
    say(`[db-maintenance] boot run ${result.refused ? 'refused' : 'failed'}: ${result.error}; the controller starts on the database as it is`);
  } finally {
    result.endedAt = now().toISOString();
    if (path) {
      try { result.afterBytes = fileBytes(path); } catch { /* leave null */ }
    }
    record();
  }
  return result;
}
