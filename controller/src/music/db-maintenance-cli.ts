// `npm run db-maintenance`: look after any SQLite file in the state dir
// (library.db by default). Decisions live in db-maintenance-policy.ts.
//
//   report [--measure]          read-only, safe while the station runs: per
//                               table and index the disk it takes, its payload,
//                               the unused bytes inside its pages, its fill and
//                               overflow pages; the file, page size and free
//                               list; WITHOUT ROWID tables whose rows are too
//                               big for that layout, with what a rowid rebuild
//                               would save; and what VACUUM could give back.
//                               --measure writes a VACUUM INTO copy beside the
//                               database for the exact figure, then deletes it.
//   rebuild <table…> | --auto   WITHOUT ROWID table(s) to rowid tables, from
//                               their own CREATE statement (policy header).
//                               --auto takes exactly the tables report flags.
//   vacuum                      VACUUM, then PRAGMA integrity_check (must say
//                               ok), sizes before and after.
//
// Every write needs the database to itself. It first takes an exclusive lock
// with a short busy timeout, then (a WAL database) leaves WAL mode, which
// SQLite refuses while any other connection is open: the running controller
// holds one for its whole life, so either step failing means "stop the
// controller first". From there the tool keeps the lock (locking_mode
// EXCLUSIVE) until it is done, writes a rollback copy (VACUUM INTO
// <db>.pre-maintenance-<UTC stamp>.db, after checking the disk has the
// database's size + 10 % free) unless --no-backup, runs the change, puts the
// database back in WAL mode and prints the rollback copy's path. It never
// deletes a rollback copy: the operator does, once the station runs fine.
// --dry-run opens the database read-only and prints what would happen.
//
// The file is opened with better-sqlite3 and the sqlite-vec extension, the
// same build the controller uses, but never through library-db's open(): a
// maintenance run must not migrate the schema it is measuring.
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync, statfsSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  type BtreeStat, type MaintenanceArgs, type ScratchDisk, REPORT_FILE, USAGE, judgeWithoutRowid, mb, measureCopyName, parseArgs,
  quoteIdent, rebuildTempName, resolveDbPath, rollbackCopyName, rowidCreateSql, spaceRefusal,
  sqliteTempDirCandidates, vacuumBytesNeeded, vacuumEstimateBytes, vacuumSpaceRefusal,
} from './db-maintenance-policy.js';

export type Log = (line: string) => void;

export interface RunEnv {
  stateDir: string;
  log: Log;
  now?: () => Date;
  // Free bytes on the filesystem holding `dir` (tests force a full disk).
  freeBytes?: (dir: string) => number;
  // The exclusive-lock probe's busy timeout, ms.
  busyTimeoutMs?: number;
  // SQLite's temp dir as the disk check sees it (tests force one on another,
  // full disk); resolved by scratchDisk() when absent.
  scratch?: ScratchDisk | null;
}

export const STOP_CONTROLLER = 'stop the controller first (compose: docker compose stop controller), '
  + 'run this again, then start it';

export class Refusal extends Error {}

export function diskFree(dir: string): number {
  const s = statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
}

// SQLite's own pick of its temp dir (policy sqliteTempDirCandidates): the
// first candidate that is a directory it may write and enter.
export function findSqliteTempDir(candidates: readonly string[]): string | null {
  for (const dir of candidates) {
    try {
      if (!statSync(dir).isDirectory()) continue;
      accessSync(dir, constants.W_OK | constants.X_OK);
      return dir;
    } catch { /* not usable: SQLite tries the next */ }
  }
  return null;
}

// Where VACUUM's scratch copy lands, its free bytes, and whether it shares the
// database's filesystem. null when that cannot be judged (Windows, where
// SQLite asks the OS for its temp path; no candidate; a failed stat): the
// check then covers the database's disk alone.
export function scratchDisk(dbDir: string, freeBytes: (dir: string) => number = diskFree): ScratchDisk | null {
  if (process.platform === 'win32') return null;
  const dir = findSqliteTempDir(sqliteTempDirCandidates(process.env, process.cwd()));
  if (!dir) return null;
  try {
    return { dir, freeBytes: freeBytes(dir), sameDisk: statSync(dir).dev === statSync(dbDir).dev };
  } catch {
    return null;
  }
}

function scratchFor(dbDir: string, env: RunEnv): ScratchDisk | null {
  return env.scratch !== undefined ? env.scratch : scratchDisk(dbDir, env.freeBytes ?? diskFree);
}

// The admin card's stored report describes the file as it was: a write that
// changed the file (a rebuild, a vacuum, a backup restore through
// db-maintenance-state.ts forgetLibraryReport) drops it, so the card never
// offers a vacuum's figure for pages already given back. Kept when it names
// another database; dropped when it cannot be read, since it then says
// nothing either way.
export function forgetStoredReport(stateDir: string, path: string): void {
  const file = join(stateDir, REPORT_FILE);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return; // none stored
  }
  let db: unknown;
  try {
    db = (JSON.parse(text) as { db?: unknown } | null)?.db;
  } catch { /* unreadable */ }
  if (typeof db === 'string' && db !== relative(resolve(stateDir), resolve(path))) return;
  try { unlinkSync(file); } catch { /* gone meanwhile */ }
}

// The database plus its WAL sidecar: what it takes on disk now.
export function fileBytes(path: string): number {
  let total = 0;
  for (const suffix of ['', '-wal']) {
    try { total += statSync(path + suffix).size; } catch { /* absent */ }
  }
  return total;
}

function loadVec(d: Database.Database): void {
  // Not every SQLite file in the state dir needs it; library.db's vec0 tables do.
  try { sqliteVec.load(d); } catch { /* extension unavailable: plain tables still work */ }
}

export function openReadOnly(path: string): Database.Database {
  if (!existsSync(path)) throw new Refusal(`no database at ${path}`);
  const d = new Database(path, { readonly: true, fileMustExist: true });
  loadVec(d);
  return d;
}

// ── Report ─────────────────────────────────────────────────────────────────

export interface Report {
  path: string;
  fileBytes: number;
  pageSize: number;
  pageCount: number;
  freelistBytes: number;
  journalMode: string;
  btrees: BtreeStat[];
  flagged: Array<{ table: string; diskBytes: number; avgRowPayload: number; reason: string; estimatedSavingBytes: number }>;
  unusedBytes: number;
  vacuumEstimateBytes: number;
  measuredBytes?: number;
}

function requireDbstat(d: Database.Database): void {
  try {
    d.prepare('SELECT 1 FROM dbstat LIMIT 1').all();
  } catch (err) {
    throw new Refusal(`this SQLite build has no DBSTAT virtual table (SQLITE_ENABLE_DBSTAT_VTAB), which report needs: ${(err as Error).message}`);
  }
}

export function collectReport(d: Database.Database, path: string): Report {
  requireDbstat(d);
  const pageSize = d.pragma('page_size', { simple: true }) as number;
  const pageCount = d.pragma('page_count', { simple: true }) as number;
  const freelist = d.pragma('freelist_count', { simple: true }) as number;
  const journalMode = String(d.pragma('journal_mode', { simple: true }));
  const owners = new Map<string, { kind: 'table' | 'index'; table: string }>();
  for (const r of d.prepare("SELECT type, name, tbl_name AS tbl FROM sqlite_master WHERE type IN ('table','index')").all() as Array<{ type: string; name: string; tbl: string }>) {
    owners.set(r.name, { kind: r.type === 'index' ? 'index' : 'table', table: r.tbl });
  }
  const withoutRowid = new Set<string>();
  for (const r of d.prepare('SELECT name, wr FROM pragma_table_list WHERE schema = \'main\'').all() as Array<{ name: string; wr: number }>) {
    if (r.wr) withoutRowid.add(r.name);
  }
  const rows = d.prepare(`SELECT name, count(*) AS pages, sum(pgsize) AS disk, sum(payload) AS payload, sum(unused) AS unused,
      sum(pagetype = 'overflow') AS overflow, sum(CASE WHEN pagetype = 'leaf' THEN ncell ELSE 0 END) AS leafCells,
      sum(CASE WHEN pagetype = 'internal' THEN ncell ELSE 0 END) AS internalCells
    FROM dbstat WHERE schema = 'main' GROUP BY name`).all() as Array<{ name: string; pages: number; disk: number; payload: number; unused: number; overflow: number; leafCells: number; internalCells: number }>;
  const btrees: BtreeStat[] = rows.map((r) => {
    const owner = owners.get(r.name) ?? { kind: 'table' as const, table: r.name };
    const indexShaped = owner.kind === 'index' || withoutRowid.has(r.name);
    return {
      name: r.name,
      kind: owner.kind,
      table: owner.table,
      withoutRowid: owner.kind === 'table' && withoutRowid.has(r.name),
      pages: r.pages,
      diskBytes: r.disk,
      payloadBytes: r.payload,
      unusedBytes: r.unused,
      overflowPages: r.overflow,
      entries: r.leafCells + (indexShaped ? r.internalCells : 0),
    };
  }).sort((a, b) => b.diskBytes - a.diskBytes);
  const flagged = btrees
    .map((b) => ({ b, v: judgeWithoutRowid(b, pageSize) }))
    .filter(({ v }) => v.flagged)
    .map(({ b, v }) => ({ table: b.name, diskBytes: b.diskBytes, avgRowPayload: v.avgRowPayload, reason: v.reason, estimatedSavingBytes: v.estimatedSavingBytes }));
  const unusedBytes = btrees.reduce((s, b) => s + b.unusedBytes, 0);
  const freelistBytes = freelist * pageSize;
  return {
    path,
    fileBytes: fileBytes(path),
    pageSize,
    pageCount,
    freelistBytes,
    journalMode,
    btrees,
    flagged,
    unusedBytes,
    vacuumEstimateBytes: vacuumEstimateBytes(freelistBytes, unusedBytes),
  };
}

export function formatReport(r: Report): string[] {
  const lines: string[] = [];
  lines.push(`[db-maintenance] ${r.path}: ${mb(r.fileBytes)} on disk (journal ${r.journalMode}), page size ${r.pageSize} B, ${r.pageCount} pages, free list ${mb(r.freelistBytes)}`);
  const head = `${'name'.padEnd(44)} ${'kind'.padEnd(13)} ${'disk MB'.padStart(9)} ${'payload MB'.padStart(10)} ${'unused MB'.padStart(9)} ${'fill %'.padStart(6)} ${'overflow'.padStart(8)}`;
  lines.push(head);
  for (const b of r.btrees) {
    const fill = b.diskBytes ? (100 * b.payloadBytes / b.diskBytes).toFixed(0) : '-';
    const kind = b.kind === 'index' ? 'index' : b.withoutRowid ? 'table (w/o rd)' : 'table';
    lines.push(`${b.name.padEnd(44)} ${kind.padEnd(13)} ${(b.diskBytes / 1048576).toFixed(1).padStart(9)} ${(b.payloadBytes / 1048576).toFixed(1).padStart(10)} ${(b.unusedBytes / 1048576).toFixed(1).padStart(9)} ${fill.padStart(6)} ${String(b.overflowPages).padStart(8)}`);
  }
  const wr = r.btrees.filter((b) => b.withoutRowid).map((b) => b.name);
  if (!r.flagged.length) {
    lines.push(`[db-maintenance] WITHOUT ROWID tables too big for that layout: none${wr.length ? ` (WITHOUT ROWID with small rows, fine: ${wr.join(', ')})` : ''}`);
  } else {
    for (const f of r.flagged) {
      lines.push(`[db-maintenance] TOO BIG FOR WITHOUT ROWID: ${f.table} (${mb(f.diskBytes)}): ${f.reason}; a rowid rebuild would save about ${mb(f.estimatedSavingBytes)} (estimate). Run: rebuild ${f.table} (or rebuild --auto), then vacuum`);
    }
  }
  lines.push(`[db-maintenance] VACUUM could give back up to ${mb(r.vacuumEstimateBytes)} (free list ${mb(r.freelistBytes)} + unused in pages ${mb(r.unusedBytes)}; an upper bound, --measure for the exact size)`);
  if (r.measuredBytes != null) {
    lines.push(`[db-maintenance] measured: a vacuumed copy takes ${mb(r.measuredBytes)}, ${mb(Math.max(0, r.fileBytes - r.measuredBytes))} less than now`);
  }
  return lines;
}

// VACUUM INTO a temp file beside the database for the exact compacted size.
// Read-only on the source; the temp file goes whatever happens.
export function measureVacuum(d: Database.Database, path: string, env: RunEnv): number {
  const dir = dirname(path);
  const refusal = spaceRefusal((env.freeBytes ?? diskFree)(dir), fileBytes(path), 'the --measure copy');
  if (refusal) throw new Refusal(refusal);
  const tmp = `${dir}/${measureCopyName(basename(path), (env.now ?? (() => new Date()))())}`;
  if (existsSync(tmp)) throw new Refusal(`${tmp} already exists`);
  try {
    d.prepare('VACUUM INTO ?').run(tmp);
    return statSync(tmp).size;
  } finally {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      try { unlinkSync(tmp + suffix); } catch { /* absent */ }
    }
  }
}

// ── Exclusive access for writes ────────────────────────────────────────────

function isBusy(err: unknown): boolean {
  const code = (err as { code?: string })?.code ?? '';
  return code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED');
}

export interface ExclusiveDb {
  db: Database.Database;
  wasWal: boolean;
  release: () => void;
}

// Refuses (Refusal, STOP_CONTROLLER) unless no other connection holds the file.
export function takeExclusive(path: string, env: RunEnv): ExclusiveDb {
  if (!existsSync(path)) throw new Refusal(`no database at ${path}`);
  const d = new Database(path, { fileMustExist: true, timeout: env.busyTimeoutMs ?? 250 });
  try {
    loadVec(d);
    try {
      d.exec('BEGIN EXCLUSIVE');
      d.exec('COMMIT');
    } catch (err) {
      if (isBusy(err)) throw new Refusal(`another process is using ${basename(path)}: ${STOP_CONTROLLER}`);
      throw err;
    }
    const wasWal = String(d.pragma('journal_mode', { simple: true })).toLowerCase() === 'wal';
    if (wasWal) {
      // SQLite leaves WAL mode only when no other connection has the file open.
      let mode: string;
      try {
        mode = String(d.pragma('journal_mode = DELETE', { simple: true })).toLowerCase();
      } catch (err) {
        if (isBusy(err)) throw new Refusal(`another process has ${basename(path)} open: ${STOP_CONTROLLER}`);
        throw err;
      }
      if (mode !== 'delete') throw new Refusal(`another process has ${basename(path)} open (journal mode stayed ${mode}): ${STOP_CONTROLLER}`);
    }
    // Hold the lock from here to the end: nobody opens it meanwhile.
    d.pragma('locking_mode = EXCLUSIVE');
    d.exec('BEGIN EXCLUSIVE');
    d.exec('COMMIT');
    const release = () => {
      try {
        if (wasWal) d.pragma('journal_mode = WAL');
      } finally {
        d.close();
      }
    };
    return { db: d, wasWal, release };
  } catch (err) {
    d.close();
    throw err;
  }
}

// The rollback copy: a compacted, consistent copy beside the database.
export function writeRollbackCopy(x: ExclusiveDb, path: string, env: RunEnv): string {
  const dir = dirname(path);
  const refusal = spaceRefusal((env.freeBytes ?? diskFree)(dir), fileBytes(path), 'the rollback copy');
  if (refusal) throw new Refusal(`${refusal}. Free some disk, or pass --no-backup if you have another copy`);
  const at = (env.now ?? (() => new Date()))();
  let attempt = 1;
  let copy = `${dir}/${rollbackCopyName(basename(path), at)}`;
  while (existsSync(copy)) copy = `${dir}/${rollbackCopyName(basename(path), at, ++attempt)}`;
  x.db.prepare('VACUUM INTO ?').run(copy);
  return copy;
}

// ── Rebuild ────────────────────────────────────────────────────────────────

export interface RebuildPlan {
  table: string;
  rows: number;
  createSql: string;
  indexSql: string[];
  triggerSql: string[];
}

export function planRebuild(d: Database.Database, table: string): RebuildPlan {
  const entry = d.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE").get(table) as { name: string; sql: string | null } | undefined;
  if (!entry) throw new Refusal(`no table named ${table}`);
  const name = entry.name;
  if (/^sqlite_/i.test(name)) throw new Refusal(`${name} is SQLite's own table`);
  const listed = d.prepare("SELECT type, wr FROM pragma_table_list WHERE schema = 'main' AND name = ?").get(name) as { type: string; wr: number } | undefined;
  if (!listed || listed.type !== 'table') throw new Refusal(`${name} is a ${listed?.type ?? 'special'} table (a virtual table's storage), not one to rebuild`);
  if (!listed.wr) throw new Refusal(`${name} is already a rowid table: nothing to rebuild`);
  if (!entry.sql) throw new Refusal(`${name} has no CREATE statement in sqlite_master`);
  const cols = d.prepare('SELECT name, pk FROM pragma_table_info(?) ORDER BY pk').all(name) as Array<{ name: string; pk: number }>;
  const pk = cols.filter((c) => c.pk > 0).map((c) => c.name);
  const temp = rebuildTempName(name);
  if (d.prepare("SELECT 1 FROM sqlite_master WHERE name = ? COLLATE NOCASE").get(temp)) throw new Refusal(`${temp} already exists (a previous rebuild left it?); look at it and drop it first`);
  let createSql: string;
  try {
    createSql = rowidCreateSql(entry.sql, temp, pk);
  } catch (err) {
    throw new Refusal(`${name}: ${(err as Error).message}`);
  }
  const rows = (d.prepare(`SELECT count(*) AS n FROM ${quoteIdent(name)}`).get() as { n: number }).n;
  const companions = (type: string) => (d.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND tbl_name = ? AND sql IS NOT NULL ORDER BY name').all(type, name) as Array<{ sql: string }>).map((r) => r.sql);
  return { table: name, rows, createSql, indexSql: companions('index'), triggerSql: companions('trigger') };
}

interface ColumnShape { name: string; type: string; notnull: number; dflt_value: string | null; pk: number; hidden: number }

function columnsOf(d: Database.Database, table: string): ColumnShape[] {
  return d.prepare('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid').all(table) as ColumnShape[];
}

function fkViolations(d: Database.Database, table: string): number {
  const rows = d.prepare('PRAGMA foreign_key_check').all() as Array<{ table: string; parent: string }>;
  return rows.filter((r) => r.table === table || r.parent === table).length;
}

// One table, one transaction: build the twin, copy, check, swap. Throws (and
// rolls back) on any mismatch, leaving the table as it was.
export function applyRebuild(d: Database.Database, plan: RebuildPlan): { rows: number } {
  const name = plan.table;
  const temp = rebuildTempName(name);
  const before = columnsOf(d, name);
  const fkBefore = fkViolations(d, name);
  const fkSetting = d.pragma('foreign_keys', { simple: true });
  const legacyAlter = d.pragma('legacy_alter_table', { simple: true });
  // Both are no-ops inside a transaction, so they are set around it. Foreign
  // keys off: dropping the old table must not cascade or check; the check
  // runs explicitly before the commit. Legacy ALTER: the rename must not try
  // to rewrite views over a name that is gone for a moment.
  d.pragma('foreign_keys = OFF');
  d.pragma('legacy_alter_table = ON');
  try {
    d.transaction(() => {
      d.exec(plan.createSql);
      const shape = columnsOf(d, temp);
      const same = shape.length === before.length && shape.every((c, i) => {
        const o = before[i];
        return c.name === o.name && c.type === o.type && c.dflt_value === o.dflt_value && c.pk === o.pk
          && c.hidden === o.hidden && (c.pk > 0 ? c.notnull === 1 : c.notnull === o.notnull);
      });
      if (!same) throw new Error(`${name}: the rebuilt table's columns differ from the original; nothing changed`);
      const copied = shape.filter((c) => c.hidden === 0).map((c) => quoteIdent(c.name)).join(', ');
      d.exec(`INSERT INTO ${quoteIdent(temp)} (${copied}) SELECT ${copied} FROM ${quoteIdent(name)}`);
      const n = (d.prepare(`SELECT count(*) AS n FROM ${quoteIdent(temp)}`).get() as { n: number }).n;
      if (n !== plan.rows) throw new Error(`${name}: copied ${n} rows of ${plan.rows}; nothing changed`);
      d.exec(`DROP TABLE ${quoteIdent(name)}`);
      d.exec(`ALTER TABLE ${quoteIdent(temp)} RENAME TO ${quoteIdent(name)}`);
      for (const sql of plan.indexSql) d.exec(sql);
      for (const sql of plan.triggerSql) d.exec(sql);
      const fkAfter = fkViolations(d, name);
      if (fkAfter > fkBefore) throw new Error(`${name}: foreign_key_check found ${fkAfter} violations (${fkBefore} before); nothing changed`);
      const check = d.prepare('SELECT * FROM pragma_integrity_check(?)').all(name) as Array<{ integrity_check: string }>;
      if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new Error(`${name}: integrity_check after the rebuild: ${check.map((c) => c.integrity_check).join('; ')}; nothing changed`);
    }).exclusive();
  } finally {
    d.pragma(`legacy_alter_table = ${legacyAlter ? 'ON' : 'OFF'}`);
    d.pragma(`foreign_keys = ${fkSetting ? 'ON' : 'OFF'}`);
  }
  return { rows: plan.rows };
}

export function flaggedTables(d: Database.Database, path: string): string[] {
  return collectReport(d, path).flagged.map((f) => f.table);
}

// ── Commands ───────────────────────────────────────────────────────────────

export interface WriteResult {
  rollbackCopy: string | null;
  beforeBytes: number;
  afterBytes: number;
  tables?: string[];
  integrity?: string;
}

function printPlan(log: Log, p: RebuildPlan): void {
  log(`[db-maintenance] ${p.table}: ${p.rows} rows; would create:\n  ${p.createSql}`);
  for (const s of p.indexSql) log(`  then re-create: ${s}`);
  for (const s of p.triggerSql) log(`  then re-create: ${s}`);
}

export function runRebuild(path: string, args: Pick<MaintenanceArgs, 'tables' | 'auto' | 'dryRun' | 'backup'>, env: RunEnv): WriteResult | null {
  const { log } = env;
  if (args.dryRun) {
    const ro = openReadOnly(path);
    try {
      const tables = args.auto ? flaggedTables(ro, path) : args.tables;
      if (!tables.length) { log('[db-maintenance] no WITHOUT ROWID table is too big for that layout: nothing to rebuild'); return null; }
      for (const t of tables) printPlan(log, planRebuild(ro, t));
      log(`[db-maintenance] dry run: nothing written. A real run needs the database to itself (${STOP_CONTROLLER})`
        + (args.backup ? `, and first writes a rollback copy (needs ${mb(fileBytes(path) * 1.1)} free)` : ', with no rollback copy (--no-backup)'));
      return null;
    } finally {
      ro.close();
    }
  }
  const x = takeExclusive(path, env);
  try {
    const tables = args.auto ? flaggedTables(x.db, path) : args.tables;
    if (!tables.length) { log('[db-maintenance] no WITHOUT ROWID table is too big for that layout: nothing to rebuild'); return null; }
    const plans = tables.map((t) => planRebuild(x.db, t));
    const beforeBytes = fileBytes(path);
    const rollbackCopy = args.backup ? writeRollbackCopy(x, path, env) : null;
    if (rollbackCopy) log(`[db-maintenance] rollback copy: ${rollbackCopy}`);
    const done: string[] = [];
    for (const p of plans) {
      applyRebuild(x.db, p);
      done.push(p.table);
      log(`[db-maintenance] rebuilt ${p.table} as a rowid table: ${p.rows} rows, ${p.indexSql.length} indexes, ${p.triggerSql.length} triggers`);
    }
    forgetStoredReport(env.stateDir, path);
    const afterBytes = fileBytes(path);
    log(`[db-maintenance] ${basename(path)}: ${mb(beforeBytes)} → ${mb(afterBytes)}; the old pages are on the free list now: run vacuum to give them back to the disk`);
    if (rollbackCopy) log(`[db-maintenance] keep ${rollbackCopy} until the station runs fine, then delete it by hand`);
    return { rollbackCopy, beforeBytes, afterBytes, tables: done };
  } finally {
    x.release();
  }
}

export function runVacuum(path: string, args: Pick<MaintenanceArgs, 'dryRun' | 'backup'>, env: RunEnv): WriteResult | null {
  const { log } = env;
  if (args.dryRun) {
    const ro = openReadOnly(path);
    try {
      const r = collectReport(ro, path);
      log(`[db-maintenance] dry run: would VACUUM ${basename(path)} (${mb(r.fileBytes)}; up to ${mb(r.vacuumEstimateBytes)} back) then run integrity_check. Nothing written.`);
      log(`[db-maintenance] a real run needs the database to itself (${STOP_CONTROLLER})`
        + (args.backup ? `, and first writes a rollback copy (needs ${mb(r.fileBytes * 1.1)} free)` : ', with no rollback copy (--no-backup)'));
      const scratch = scratchFor(dirname(path), env);
      log(`[db-maintenance] the VACUUM then needs ${mb(vacuumBytesNeeded(r.fileBytes, { backup: false, scratch }))} free beside the database`
        + (scratch == null ? ', plus the database\'s size in SQLite\'s temp dir (SQLITE_TMPDIR, else TMPDIR, /var/tmp, /usr/tmp, /tmp), which could not be checked'
          : scratch.sameDisk ? ` (its journal, and its scratch copy in ${scratch.dir} on the same disk)`
            : ` (its journal), and ${mb(r.fileBytes * 1.1)} in ${scratch.dir} for its scratch copy`));
      return null;
    } finally {
      ro.close();
    }
  }
  const x = takeExclusive(path, env);
  let rollbackCopy: string | null = null;
  try {
    const beforeBytes = fileBytes(path);
    rollbackCopy = args.backup ? writeRollbackCopy(x, path, env) : null;
    if (rollbackCopy) log(`[db-maintenance] rollback copy: ${rollbackCopy}`);
    // The rollback copy is on disk by now: the VACUUM's journal and its
    // scratch copy are what is left to fit.
    const refusal = vacuumSpaceRefusal((env.freeBytes ?? diskFree)(dirname(path)), beforeBytes, { backup: false, scratch: scratchFor(dirname(path), env) });
    if (refusal) throw new Refusal(refusal);
    x.db.exec('VACUUM');
    const check = (x.db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>).map((r) => r.integrity_check);
    const integrity = check.join('; ');
    if (check.length !== 1 || check[0] !== 'ok') {
      throw new Error(`integrity_check after VACUUM: ${integrity}.${rollbackCopy ? ` Restore the rollback copy ${rollbackCopy} over ${path} before starting the controller.` : ''}`);
    }
    forgetStoredReport(env.stateDir, path);
    const afterBytes = fileBytes(path);
    log(`[db-maintenance] VACUUM done, integrity_check ok: ${mb(beforeBytes)} → ${mb(afterBytes)} (${mb(beforeBytes - afterBytes)} back)`);
    if (rollbackCopy) log(`[db-maintenance] keep ${rollbackCopy} until the station runs fine, then delete it by hand`);
    return { rollbackCopy, beforeBytes, afterBytes, integrity };
  } finally {
    x.release();
  }
}

export function runReport(path: string, measure: boolean, env: RunEnv): Report {
  const d = openReadOnly(path);
  try {
    const r = collectReport(d, path);
    if (measure) r.measuredBytes = measureVacuum(d, path, env);
    for (const line of formatReport(r)) env.log(line);
    return r;
  } finally {
    d.close();
  }
}

// Exit code: 0 done, 1 refused or failed (message printed), 2 bad arguments.
export function main(argv: readonly string[], env: RunEnv): number {
  let args: MaintenanceArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    env.log(`[db-maintenance] ${(err as Error).message}\n${USAGE}`);
    return 2;
  }
  try {
    const path = resolveDbPath(env.stateDir, args.db, realpathSync);
    if (args.command === 'report') runReport(path, args.measure, env);
    else if (args.command === 'rebuild') runRebuild(path, args, env);
    else runVacuum(path, args, env);
    return 0;
  } catch (err) {
    env.log(`[db-maintenance] ${err instanceof Refusal ? 'refused' : 'failed'}: ${(err as Error).message}`);
    return 1;
  }
}

if (process.argv[1]?.endsWith('db-maintenance-cli.ts')) {
  const { STATE_DIR } = await import('../config.js');
  process.exitCode = main(process.argv.slice(2), { stateDir: STATE_DIR, log: (l) => console.log(l) });
}
