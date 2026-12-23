// Database maintenance from the admin: the stored report and its
// single-flight background refresh, the "vacuum on next restart" flag and its
// never-fatal boot hook, and the rollback copies' anchored delete
// (music/db-maintenance-state.ts, routes/library/db-maintenance.ts). Real
// better-sqlite3 files in a temp STATE_DIR; the boot run is the CLI's own
// runRebuild()/runVacuum() (db-maintenance.test.ts pins those).
// Run: npm test -- db-maintenance-ui

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const root = createTempDir(join(tmpdir(), 'subwave-db-maint-ui-'));
process.env.STATE_DIR = root;

const express = (await import('express')).default;
const state = await import('../src/music/db-maintenance-state.js');
const policy = await import('../src/music/db-maintenance-policy.js');
const cli = await import('../src/music/db-maintenance-cli.js');
const { createDbMaintenanceRouter } = await import('../src/routes/library/db-maintenance.js');
const { dbMaintenanceStateSchema } = await import('../src/schemas/db-maintenance.js');

after(async () => {
  await removeTempDir(root);
});

let dirSeq = 0;
function freshDir(): string {
  const d = join(root, `s${dirSeq++}`);
  mkdirSync(d);
  return d;
}

let clock = Date.UTC(2026, 11, 17, 10, 0, 0);
const now = () => new Date(clock += 1000);

// `big`: WITHOUT ROWID with ~1.5 KB rows (flagged by the report); `plain`: a
// rowid table. A row deleted from `plain` leaves free pages for the VACUUM.
function makeDb(dir: string, file = 'library.db'): string {
  const path = join(dir, file);
  const d = new Database(path);
  d.pragma('journal_mode = WAL');
  d.exec(`
    CREATE TABLE big (track_id TEXT PRIMARY KEY, payload TEXT) WITHOUT ROWID;
    CREATE TABLE plain (id INTEGER PRIMARY KEY, v TEXT);
  `);
  const putBig = d.prepare('INSERT INTO big VALUES (?, ?)');
  const putPlain = d.prepare('INSERT INTO plain (v) VALUES (?)');
  d.transaction(() => {
    for (let i = 0; i < 300; i++) {
      putBig.run(`t${String(i).padStart(5, '0')}`, 'x'.repeat(1500));
      putPlain.run('y'.repeat(800));
    }
  })();
  d.exec('DELETE FROM plain WHERE id % 2 = 0');
  d.close();
  return path;
}

function flag(dir: string, over: Record<string, unknown> = {}): void {
  writeFileSync(join(dir, state.PENDING_FILE), JSON.stringify({
    requestedAt: '2026-12-17T09:00:00.000Z', db: 'library.db', rebuild: true, vacuum: true, backup: true, ...over,
  }));
}

function withoutRowid(path: string): boolean {
  const d = new Database(path, { readonly: true });
  try {
    return Boolean((d.prepare("SELECT wr FROM pragma_table_list WHERE name = 'big'").get() as { wr: number }).wr);
  } finally {
    d.close();
  }
}

const quiet = { log: () => {} };
const lastRunOf = (dir: string) => JSON.parse(readFileSync(join(dir, state.LAST_RUN_FILE), 'utf8'));
const getState = async (url: string) => dbMaintenanceStateSchema.parse(await (await fetch(`${url}/library/db-maintenance`)).json());
type Pending = { pending: { rebuild: boolean; backup: boolean } | null; restarting: boolean };
const copiesIn = (dir: string) => readdirSync(dir).filter((f) => f.includes('.pre-maintenance-'));

// ── Policy ────────────────────────────────────────────────────────────────

test('rollback copy names: the CLI grammar, anchored, and nothing else', () => {
  const at = new Date(Date.UTC(2026, 11, 17, 10, 0, 0));
  assert.ok(policy.isRollbackCopyName(policy.rollbackCopyName('library.db', at), 'library.db'));
  assert.ok(policy.isRollbackCopyName(policy.rollbackCopyName('library.db', at, 2), 'library.db'));
  assert.ok(policy.isRollbackCopyName('library.db.pre-maintenance-20261217T100000Z.db', 'library.db'));
  for (const bad of [
    'library.db',
    'library.db-wal',
    'xlibrary.db.pre-maintenance-20261217T100000Z.db',
    'library.db.pre-maintenance-20261217T100000Z.db.bak',
    'library.db.pre-maintenance-2026121T100000Z.db',
    'library.db.pre-maintenance-20261217T100000.db',
    'library.db.pre-maintenance-20261217T100000Z-.db',
    'libraryXdb.pre-maintenance-20261217T100000Z.db',
    '../library.db.pre-maintenance-20261217T100000Z.db',
    'sub/library.db.pre-maintenance-20261217T100000Z.db',
    'other.db.pre-maintenance-20261217T100000Z.db',
    'library.db.measure-20261217T100000Z.tmp.db',
    'subwave-auto-backup-20261217.zip',
  ]) {
    assert.equal(policy.isRollbackCopyName(bad, 'library.db'), false, bad);
  }
  // Another --db file gets its own grammar.
  assert.ok(policy.isRollbackCopyName('other.db.pre-maintenance-20261217T100000Z.db', 'other.db'));
  assert.throws(() => policy.rollbackCopyPattern('sub/x.db'));
});

test('the boot run needs room for the rollback copy and the VACUUM at once, its scratch copy included', () => {
  const db = 1000 * 1048576;
  const MB = 1048576;
  const elsewhere = (freeBytes: number) => ({ dir: '/scratch', freeBytes, sameDisk: false });
  const sameDisk = { dir: '/var/tmp', freeBytes: 0, sameDisk: true };
  const refuse = (free: number, backup: boolean, scratch: Parameters<typeof policy.vacuumSpaceRefusal>[2]['scratch']) =>
    policy.vacuumSpaceRefusal(free, db, { backup, scratch });
  // Scratch on another disk with room: the copy and the journal here.
  assert.equal(refuse(2200 * MB, true, elsewhere(1100 * MB)), null);
  assert.match(refuse(2199 * MB, true, elsewhere(1100 * MB)) ?? '', /not enough free disk for the rollback copy and the VACUUM \(its journal\).*2 × the database size/);
  assert.equal(refuse(1100 * MB, false, elsewhere(1100 * MB)), null);
  assert.match(refuse(1099 * MB, false, elsewhere(1100 * MB)) ?? '', /not enough free disk for VACUUM/);
  // That other disk short of the scratch copy: refused, naming it.
  assert.match(refuse(2200 * MB, true, elsewhere(1099 * MB)) ?? '', /not enough free disk for VACUUM's scratch copy in \/scratch.*SQLITE_TMPDIR/);
  // Scratch on the database's own disk: it holds all three (two without the copy).
  assert.equal(refuse(3300 * MB, true, sameDisk), null);
  assert.match(refuse(3299 * MB, true, sameDisk) ?? '', /the rollback copy and the VACUUM \(its journal, and its scratch copy in \/var\/tmp on the same disk\).*3 × the database size/);
  assert.equal(refuse(2200 * MB, false, sameDisk), null);
  assert.ok(refuse(2199 * MB, false, sameDisk));
  // Unknown scratch: only the database's disk is judged (the docs name the rest).
  assert.equal(refuse(2200 * MB, true, null), null);
  assert.equal(policy.vacuumBytesNeeded(db, { backup: true, scratch: sameDisk }), 3300 * MB);
  assert.equal(policy.vacuumBytesNeeded(db, { backup: true, scratch: elsewhere(0) }), 2200 * MB);
});

test('SQLite\'s temp dir: its own search order, the first usable directory', () => {
  assert.deepEqual(policy.sqliteTempDirCandidates({ SQLITE_TMPDIR: '/a', TMPDIR: '/b' }, '/cwd'), ['/a', '/b', '/var/tmp', '/usr/tmp', '/tmp', '/cwd']);
  assert.deepEqual(policy.sqliteTempDirCandidates({}, '/cwd'), ['/var/tmp', '/usr/tmp', '/tmp', '/cwd']);
  const dir = freshDir();
  const file = join(dir, 'not-a-dir');
  writeFileSync(file, '');
  const usable = join(dir, 'tmp');
  mkdirSync(usable);
  assert.equal(cli.findSqliteTempDir([join(dir, 'missing'), file, usable]), usable);
  assert.equal(cli.findSqliteTempDir([join(dir, 'missing')]), null);
});

test('a scratch disk short of the VACUUM\'s copy refuses the boot run before anything is written', () => {
  const dir = freshDir();
  const path = makeDb(dir);
  flag(dir, { rebuild: false });
  const r = state.runPendingDbMaintenance({
    stateDir: dir, ...quiet, now, busyTimeoutMs: 50,
    scratch: { dir: '/full-scratch', freeBytes: 0, sameDisk: false },
  });
  assert.equal(r?.refused, true);
  assert.match(r?.error ?? '', /VACUUM's scratch copy in \/full-scratch/);
  assert.deepEqual(copiesIn(dir), [], 'no rollback copy left behind');
  assert.equal(withoutRowid(path), true);
});

// ── Boot hook ─────────────────────────────────────────────────────────────

test('no flag: the boot hook does nothing and writes nothing', () => {
  const dir = freshDir();
  makeDb(dir);
  assert.equal(state.runPendingDbMaintenance({ stateDir: dir, ...quiet }), null);
  assert.equal(existsSync(join(dir, state.LAST_RUN_FILE)), false);
  assert.deepEqual(copiesIn(dir), []);
});

test('flagged: rollback copy, rebuild --auto, VACUUM, integrity_check; the flag goes and the result is recorded', () => {
  const dir = freshDir();
  const path = makeDb(dir);
  flag(dir);
  writeFileSync(join(dir, state.REPORT_FILE), '{}');
  const lines: string[] = [];
  const r = state.runPendingDbMaintenance({ stateDir: dir, log: (l) => lines.push(l), now, busyTimeoutMs: 50 });
  assert.ok(r);
  assert.equal(r.ok, true, r.error ?? '');
  assert.equal(r.refused, false);
  assert.deepEqual(r.rebuiltTables, ['big']);
  assert.equal(r.integrity, 'ok');
  assert.ok(r.beforeBytes && r.afterBytes && r.afterBytes < r.beforeBytes, `${r.beforeBytes} → ${r.afterBytes}`);
  assert.ok(r.rollbackCopy && policy.isRollbackCopyName(r.rollbackCopy, 'library.db'));
  assert.deepEqual(copiesIn(dir), [r.rollbackCopy], 'one copy: the vacuum reuses the rebuild\'s');
  assert.equal(withoutRowid(path), false, 'big is a rowid table now');
  assert.equal(existsSync(join(dir, state.PENDING_FILE)), false, 'flag cleared');
  assert.equal(existsSync(join(dir, state.REPORT_FILE)), false, 'the stale report goes');
  const stored = lastRunOf(dir);
  assert.equal(stored.ok, true);
  assert.ok(stored.endedAt);
  assert.ok(lines.some((l) => /VACUUM done, integrity_check ok/.test(l)));
  // Nothing left to run on the next boot.
  assert.equal(state.runPendingDbMaintenance({ stateDir: dir, ...quiet }), null);
});

test('flagged without a rebuild: VACUUM with its own rollback copy, WITHOUT ROWID kept', () => {
  const dir = freshDir();
  const path = makeDb(dir);
  flag(dir, { rebuild: false });
  const r = state.runPendingDbMaintenance({ stateDir: dir, ...quiet, now, busyTimeoutMs: 50 });
  assert.equal(r?.ok, true, r?.error ?? '');
  assert.deepEqual(r?.rebuiltTables, []);
  assert.equal(copiesIn(dir).length, 1);
  assert.equal(withoutRowid(path), true);
});

test('not enough disk: refused before anything is written, the flag still cleared, the boot goes on', () => {
  const dir = freshDir();
  const path = makeDb(dir);
  flag(dir);
  const r = state.runPendingDbMaintenance({ stateDir: dir, ...quiet, now, freeBytes: () => 0 });
  assert.equal(r?.ok, false);
  assert.equal(r?.refused, true);
  assert.match(r?.error ?? '', /not enough free disk/);
  assert.equal(existsSync(join(dir, state.PENDING_FILE)), false, 'flag cleared on refusal');
  assert.deepEqual(copiesIn(dir), [], 'no copy written');
  assert.equal(withoutRowid(path), true, 'nothing rebuilt');
  assert.equal(lastRunOf(dir).refused, true);
  // Room for the copy but not for the copy and the VACUUM: still refused up
  // front, so no copy is left behind by a VACUUM the CLI would then refuse.
  flag(dir);
  const size = statSync(path).size + (existsSync(`${path}-wal`) ? statSync(`${path}-wal`).size : 0);
  const half = state.runPendingDbMaintenance({ stateDir: dir, ...quiet, now, freeBytes: () => Math.ceil(size * 1.5) });
  assert.equal(half?.refused, true);
  assert.match(half?.error ?? '', /the rollback copy and the VACUUM/);
  assert.deepEqual(copiesIn(dir), []);
});

test('a throwing VACUUM: recorded as failed, the flag cleared, never thrown', () => {
  const dir = freshDir();
  makeDb(dir);
  flag(dir, { rebuild: false });
  const r = state.runPendingDbMaintenance({
    stateDir: dir, ...quiet, now,
    steps: { vacuum: () => { throw new Error('disk I/O error'); } },
  });
  assert.equal(r?.ok, false);
  assert.equal(r?.refused, false);
  assert.equal(r?.error, 'disk I/O error');
  assert.equal(existsSync(join(dir, state.PENDING_FILE)), false);
  const stored = lastRunOf(dir);
  assert.equal(stored.ok, false);
  assert.equal(stored.error, 'disk I/O error');
  assert.ok(stored.endedAt);
});

test('the database in use: refused, the flag cleared', () => {
  const dir = freshDir();
  const path = makeDb(dir);
  flag(dir);
  const holder = new Database(path);
  holder.prepare('SELECT count(*) FROM plain').get();
  try {
    const r = state.runPendingDbMaintenance({ stateDir: dir, ...quiet, now, busyTimeoutMs: 50 });
    assert.equal(r?.ok, false);
    assert.equal(r?.refused, true);
    assert.match(r?.error ?? '', /stop the controller first/);
  } finally {
    holder.close();
  }
  assert.equal(existsSync(join(dir, state.PENDING_FILE)), false);
});

test('an unreadable flag: refused, removed, nothing run', () => {
  const dir = freshDir();
  makeDb(dir);
  writeFileSync(join(dir, state.PENDING_FILE), '{not json');
  const r = state.runPendingDbMaintenance({ stateDir: dir, ...quiet, now });
  assert.equal(r?.ok, false);
  assert.equal(r?.refused, true);
  assert.match(r?.error ?? '', /could not be read/);
  assert.equal(existsSync(join(dir, state.PENDING_FILE)), false);
  assert.deepEqual(copiesIn(dir), []);
});

test('a failure outside the run itself is caught too: null, the flag gone, no throw', () => {
  const dir = freshDir();
  makeDb(dir);
  flag(dir);
  const r = state.runPendingDbMaintenance({ stateDir: dir, ...quiet, now: () => { throw new Error('clock broke'); } });
  assert.equal(r, null);
  assert.equal(existsSync(join(dir, state.PENDING_FILE)), false);
});

// ── Routes ────────────────────────────────────────────────────────────────

async function serve(dir: string, opts: Parameters<typeof createDbMaintenanceRouter>[0] = {}) {
  const app = express();
  app.use(express.json());
  app.use(createDbMaintenanceRouter({ stateDir: () => dir, now, ...opts }));
  return listen(app);
}

test('GET serves the stored figures and never scans', async () => {
  const dir = freshDir();
  makeDb(dir);
  let scans = 0;
  const s = await serve(dir, { runner: async () => { scans++; throw new Error('no scan on GET'); } });
  try {
    const res = await fetch(`${s.url}/library/db-maintenance`);
    assert.equal(res.status, 200);
    const body = dbMaintenanceStateSchema.parse(await res.json());
    assert.equal(body.report, null);
    assert.equal(body.refreshing, false);
    assert.equal(body.pending, null);
    assert.equal(body.lastRun, null);
    assert.deepEqual(body.rollbackCopies, []);
    assert.ok(body.dbBytes && body.dbBytes > 0, 'a stat, not a scan');
    assert.equal(body.runNeedsBytes, policy.vacuumBytesNeeded(body.dbBytes, { backup: true, scratch: cli.scratchDisk(dir) }));
    assert.equal(scans, 0);
    assert.equal(existsSync(join(dir, state.REPORT_FILE)), false);
  } finally {
    await s.close();
  }
});

test('POST report: a background refresh, one at a time, then GET serves it', async () => {
  const dir = freshDir();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const report = {
    db: 'library.db', takenAt: '2026-12-17T10:00:00.000Z', durationMs: 1200, fileBytes: 10, pageSize: 4096, pageCount: 3,
    freelistBytes: 0, journalMode: 'wal', unusedBytes: 0, vacuumEstimateBytes: 0, btreeCount: 0, top: [], flagged: [], withoutRowidFine: [],
  };
  const s = await serve(dir, { runner: async () => { calls++; await gate; return report; } });
  try {
    const first = await fetch(`${s.url}/library/db-maintenance/report`, { method: 'POST' });
    assert.equal(first.status, 202);
    assert.deepEqual(await first.json(), { refreshing: true, started: true });
    const second = await fetch(`${s.url}/library/db-maintenance/report`, { method: 'POST' });
    assert.deepEqual(await second.json(), { refreshing: true, started: false });
    const during = await getState(s.url);
    assert.equal(during.refreshing, true);
    assert.equal(during.report, null);
    release();
    await state.reportRefreshSettled();
    assert.equal(calls, 1);
    const done = await getState(s.url);
    assert.equal(done.refreshing, false);
    assert.deepEqual(done.report, report);
  } finally {
    await s.close();
  }
});

test('a restore drops the stored report, and a scan still running over the old file stores nothing', async () => {
  const dir = freshDir();
  writeFileSync(join(dir, state.REPORT_FILE), JSON.stringify({ db: 'library.db' }));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const report = {
    db: 'library.db', takenAt: '2026-12-17T10:00:00.000Z', durationMs: 1, fileBytes: 10, pageSize: 4096, pageCount: 3,
    freelistBytes: 0, journalMode: 'wal', unusedBytes: 0, vacuumEstimateBytes: 0, btreeCount: 0, top: [], flagged: [], withoutRowidFine: [],
  };
  assert.equal(state.requestReportRefresh({ stateDir: dir, runner: async () => { await gate; return report; } }).started, true);
  state.forgetLibraryReport(dir);
  assert.equal(existsSync(join(dir, state.REPORT_FILE)), false, 'the old report goes at once');
  release();
  await state.reportRefreshSettled();
  assert.equal(existsSync(join(dir, state.REPORT_FILE)), false, 'the scan of the replaced file is not stored');
  // The next scan stores as usual.
  state.requestReportRefresh({ stateDir: dir, runner: async () => report });
  await state.reportRefreshSettled();
  assert.equal(state.readStoredReport(dir)?.durationMs, 1);
});

test('a failed refresh says why and keeps the last report', async () => {
  const dir = freshDir();
  const s = await serve(dir, { runner: async () => { throw new Error('no dbstat'); } });
  try {
    await fetch(`${s.url}/library/db-maintenance/report`, { method: 'POST' });
    await state.reportRefreshSettled();
    const body = await getState(s.url);
    assert.equal(body.refreshError, 'no dbstat');
    assert.equal(body.report, null);
  } finally {
    await s.close();
  }
});

test('the real refresh runs the CLI report in a worker thread', async () => {
  const dir = freshDir();
  makeDb(dir);
  const s = await serve(dir);
  try {
    await fetch(`${s.url}/library/db-maintenance/report`, { method: 'POST' });
    await state.reportRefreshSettled();
    const body = dbMaintenanceStateSchema.parse(await (await fetch(`${s.url}/library/db-maintenance`)).json());
    assert.equal(body.refreshError, null);
    assert.ok(body.report);
    assert.deepEqual(body.report.flagged.map((f) => f.table), ['big']);
    assert.ok(body.report.top.length > 0 && body.report.top.length <= 8);
    assert.ok(body.report.vacuumEstimateBytes > 0);
    assert.equal(body.report.top[0].name, 'big');
  } finally {
    await s.close();
  }
});

test('vacuum on restart: the flag, rebuild only when the report flags a table, and the cancel', async () => {
  const dir = freshDir();
  let exits = 0;
  const s = await serve(dir, { exit: () => { exits++; } });
  try {
    const post = (body: unknown) => fetch(`${s.url}/library/db-maintenance/vacuum-on-restart`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ restartNow: 'yes' })).status, 400);
    const later = await post({ restartNow: false });
    assert.equal(later.status, 200);
    const b = await later.json() as Pending;
    assert.equal(b.restarting, false);
    assert.equal(b.pending?.rebuild, true, 'no report: rebuild --auto decides');
    assert.equal(b.pending?.backup, true);
    assert.deepEqual(state.readPending(dir), b.pending);
    // A report with nothing flagged: VACUUM alone.
    writeFileSync(join(dir, state.REPORT_FILE), JSON.stringify({
      db: 'library.db', takenAt: '2026-12-17T10:00:00.000Z', durationMs: 1, fileBytes: 10, pageSize: 4096, pageCount: 3,
      freelistBytes: 0, journalMode: 'wal', unusedBytes: 0, vacuumEstimateBytes: 0, btreeCount: 0, top: [], flagged: [], withoutRowidFine: ['small'],
    }));
    assert.equal((await (await post({ restartNow: false })).json() as Pending).pending?.rebuild, false);
    const cancel = await fetch(`${s.url}/library/db-maintenance/vacuum-on-restart`, { method: 'DELETE' });
    assert.deepEqual(await cancel.json(), { pending: null });
    assert.equal(existsSync(join(dir, state.PENDING_FILE)), false);
    assert.equal(exits, 0);
  } finally {
    await s.close();
  }
});

test('restart now: 202 first, the exit only after the answer has gone', async () => {
  const dir = freshDir();
  let exits = 0;
  const s = await serve(dir, { exit: () => { exits++; }, restartDelayMs: 60 });
  try {
    const res = await fetch(`${s.url}/library/db-maintenance/vacuum-on-restart`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ restartNow: true }),
    });
    assert.equal(res.status, 202);
    assert.equal((await res.json() as Pending).restarting, true);
    assert.equal(exits, 0, 'not before the answer');
    assert.ok(state.readPending(dir), 'flag written before the exit');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(exits, 1);
  } finally {
    await s.close();
  }
});

test('rollback copies: listed and deleted by the anchored name only, never a link, a path or another file', async () => {
  const dir = freshDir();
  makeDb(dir);
  const outside = freshDir();
  const victim = join(outside, 'precious.db');
  writeFileSync(victim, 'keep');
  const good = 'library.db.pre-maintenance-20261217T100000Z.db';
  const good2 = 'library.db.pre-maintenance-20261217T100000Z-2.db';
  writeFileSync(join(dir, good), 'copy');
  writeFileSync(join(dir, good2), 'copy2');
  writeFileSync(join(dir, 'library.db.pre-maintenance-20261217T100000Z.db.bak'), 'not ours');
  const linkName = 'library.db.pre-maintenance-20261217T110000Z.db';
  symlinkSync(victim, join(dir, linkName));
  const dirName = 'library.db.pre-maintenance-20261217T120000Z.db';
  mkdirSync(join(dir, dirName));
  const s = await serve(dir);
  try {
    const body = await getState(s.url);
    assert.deepEqual(body.rollbackCopies.map((c) => c.name), [good2, good], 'regular files matching the grammar only');
    assert.equal(body.rollbackCopies[1].bytes, 4);
    const del = (name: string) => fetch(`${s.url}/library/db-maintenance/rollback/${name}`, { method: 'DELETE' });
    for (const name of ['library.db', encodeURIComponent('../s0/library.db'), encodeURIComponent(`../${dir.split('/').pop()}/${good}`), 'library.db.pre-maintenance-20261217T100000Z.db.bak', '..%2F..%2Fetc%2Fpasswd']) {
      assert.equal((await del(name)).status, 400, name);
    }
    assert.ok(existsSync(join(dir, 'library.db')), 'the live database is never deleted');
    assert.equal((await del(linkName)).status, 400, 'a link is refused');
    assert.ok(existsSync(victim), 'the link target is untouched');
    assert.equal((await del(dirName)).status, 400, 'a directory is refused');
    assert.equal((await del('library.db.pre-maintenance-20261217T130000Z.db')).status, 404);
    const ok = await del(good);
    assert.equal(ok.status, 200);
    const after = await ok.json() as { deleted: string; rollbackCopies: Array<{ name: string }> };
    assert.equal(after.deleted, good);
    assert.deepEqual(after.rollbackCopies.map((c) => c.name), [good2]);
    assert.equal(existsSync(join(dir, good)), false);
  } finally {
    await s.close();
  }
});
