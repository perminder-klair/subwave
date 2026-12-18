// npm run db-maintenance (music/db-maintenance-cli.ts, decisions in
// music/db-maintenance-policy.ts): the read-only report, the WITHOUT ROWID →
// rowid rebuild and the VACUUM, each write behind the exclusive-access probe
// and the rollback copy. Real better-sqlite3 files in a temp STATE_DIR, plus
// one database built by the station's own opener (sqlite-vec tables) to prove
// a VACUUM and a report work on it.
// Run: npm test -- db-maintenance

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-db-maint-'));
process.env.STATE_DIR = stateDir;

const cli = await import('../src/music/db-maintenance-cli.js');
const policy = await import('../src/music/db-maintenance-policy.js');

after(async () => {
  await removeTempDir(stateDir);
});

let seq = 0;
function envFor(extra: Partial<Parameters<typeof cli.main>[1]> = {}) {
  const logs: string[] = [];
  // Distinct stamps, so two runs in one second never collide on a copy name.
  const base = Date.UTC(2026, 11, 17, 10, 0, 0) + (seq++) * 1000;
  return { logs, env: { stateDir, log: (l: string) => logs.push(l), now: () => new Date(base), busyTimeoutMs: 50, ...extra } };
}

const BIG_ROW = 1500;

// `big`: WITHOUT ROWID with ~1.5 KB rows (flagged); `small`: WITHOUT ROWID
// with tiny rows (not flagged); `plain`: a rowid table. `big` carries an index
// and a trigger, and a child table references it.
function makeLibraryLike(file: string, opts: { wal?: boolean } = {}): string {
  const path = join(stateDir, file);
  const d = new Database(path);
  if (opts.wal !== false) d.pragma('journal_mode = WAL');
  d.exec(`
    CREATE TABLE big (
      track_id   TEXT    PRIMARY KEY,
      revision   TEXT    DEFAULT 'r1',
      payload    TEXT,
      n          INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID;
    CREATE INDEX big_by_revision ON big(revision);
    CREATE TABLE big_log (id INTEGER PRIMARY KEY, track_id TEXT, at TEXT);
    CREATE TRIGGER big_touch AFTER UPDATE OF payload ON big BEGIN
      INSERT INTO big_log (track_id, at) VALUES (NEW.track_id, 'now');
    END;
    CREATE TABLE small (track_id TEXT NOT NULL, facet TEXT NOT NULL, status TEXT, PRIMARY KEY (track_id, facet)) WITHOUT ROWID;
    CREATE TABLE plain (id INTEGER PRIMARY KEY, v TEXT);
    CREATE TABLE child (id INTEGER PRIMARY KEY, track_id TEXT REFERENCES big(track_id));
  `);
  const putBig = d.prepare('INSERT INTO big (track_id, revision, payload, n) VALUES (?, ?, ?, ?)');
  const putSmall = d.prepare('INSERT INTO small VALUES (?, ?, ?)');
  d.transaction(() => {
    for (let i = 0; i < 400; i++) {
      const id = `t${String(i).padStart(5, '0')}`;
      putBig.run(id, `r${i % 3}`, `${id}:`.padEnd(BIG_ROW, String.fromCharCode(97 + (i % 26))), i);
      putSmall.run(id, 'loudness', 'ok');
      d.prepare('INSERT INTO plain (v) VALUES (?)').run(`v${i}`);
    }
    d.prepare("INSERT INTO child (track_id) VALUES ('t00001')").run();
  })();
  d.close();
  return path;
}

function copies(prefix: string): string[] {
  return readdirSync(stateDir).filter((f) => f.startsWith(`${prefix}.pre-maintenance-`));
}

// ── Policy ────────────────────────────────────────────────────────────────

test('policy: --db stays inside the state dir', () => {
  assert.equal(policy.resolveDbPath('/s', 'library.db'), '/s/library.db');
  assert.equal(policy.resolveDbPath('/s', 'stations/a/library.db'), '/s/stations/a/library.db');
  assert.throws(() => policy.resolveDbPath('/s', '../library.db'), /outside the state dir/);
  assert.throws(() => policy.resolveDbPath('/s', 'a/../../x.db'), /outside the state dir/);
  assert.throws(() => policy.resolveDbPath('/s', '/etc/passwd'), /absolute path/);
  assert.throws(() => policy.resolveDbPath('/s', '.'), /outside the state dir/);
  assert.throws(() => policy.resolveDbPath('/s', ''), /file name/);
});

test('policy: arguments', () => {
  assert.deepEqual(policy.parseArgs(['report']), { command: 'report', db: 'library.db', tables: [], auto: false, measure: false, dryRun: false, backup: true });
  const r = policy.parseArgs(['rebuild', 'a', 'b', '--db', 'x.db', '--no-backup', '--dry-run']);
  assert.deepEqual([r.tables, r.db, r.backup, r.dryRun], [['a', 'b'], 'x.db', false, true]);
  assert.equal(policy.parseArgs(['rebuild', '--auto']).auto, true);
  assert.throws(() => policy.parseArgs([]), /command is needed/);
  assert.throws(() => policy.parseArgs(['rebuild']), /name a table/);
  assert.throws(() => policy.parseArgs(['rebuild', 'a', '--auto']), /not both/);
  assert.throws(() => policy.parseArgs(['vacuum', 'a']), /no table names/);
  assert.throws(() => policy.parseArgs(['vacuum', '--measure']), /belongs to report/);
  assert.throws(() => policy.parseArgs(['report', '--no-backup']), /writes nothing/);
  assert.throws(() => policy.parseArgs(['drop']), /unknown command/);
  assert.throws(() => policy.parseArgs(['report', '--db']), /needs a file name/);
});

test('policy: the WITHOUT ROWID verdict', () => {
  const stat = (o: Partial<import('../src/music/db-maintenance-policy.js').BtreeStat>) => ({
    name: 't', kind: 'table' as const, table: 't', withoutRowid: true, pages: 100, diskBytes: 409600,
    payloadBytes: 0, unusedBytes: 0, overflowPages: 0, entries: 100, ...o,
  });
  assert.equal(policy.judgeWithoutRowid(stat({ payloadBytes: 100 * 1100 }), 4096).flagged, true, 'average row past 1/4 page');
  assert.equal(policy.judgeWithoutRowid(stat({ payloadBytes: 100 * 1000 }), 4096).flagged, false, 'average row under 1/4 page');
  assert.equal(policy.judgeWithoutRowid(stat({ payloadBytes: 100 * 50, overflowPages: 1 }), 4096).flagged, true, 'any overflow page');
  assert.equal(policy.judgeWithoutRowid(stat({ withoutRowid: false, payloadBytes: 100 * 3000 }), 4096).flagged, false, 'rowid table');
  assert.equal(policy.judgeWithoutRowid(stat({ kind: 'index', payloadBytes: 100 * 3000 }), 4096).flagged, false, 'index');
  assert.equal(policy.judgeWithoutRowid(stat({ entries: 0, payloadBytes: 0, overflowPages: 2 }), 4096).flagged, false, 'empty table');
  const v = policy.judgeWithoutRowid(stat({ payloadBytes: 100 * 1500, pages: 200, diskBytes: 200 * 4096, overflowPages: 100 }), 4096);
  assert.equal(v.estimatedRowidBytes, Math.ceil(Math.ceil(100 / 2) * 1.01) * 4096, 'two 1.5 KB rows per rowid page');
  assert.equal(v.estimatedSavingBytes, 200 * 4096 - v.estimatedRowidBytes);
  assert.equal(policy.vacuumEstimateBytes(10, 32), 42);
  assert.equal(policy.spaceRefusal(1100, 1000, 'x'), null);
  assert.match(policy.spaceRefusal(1099, 1000, 'the rollback copy') ?? '', /not enough free disk for the rollback copy/);
});

test('policy: rowid CREATE keeps the declaration, drops WITHOUT ROWID, makes the pk NOT NULL', () => {
  const sql = `CREATE TABLE  "pad"  (
      "Key Name"    TEXT   COLLATE NOCASE   , -- the key
      other   BLOB DEFAULT 'NOT NULL',
      chk     TEXT CHECK (chk IS NOT NULL),
      PRIMARY   KEY  ( "Key Name" , chk )
    )   WITHOUT   ROWID ,  STRICT`;
  const out = policy.rowidCreateSql(sql, 'pad__rowid_rebuild', ['Key Name', 'chk']);
  assert.match(out, /^CREATE TABLE "pad__rowid_rebuild" \(/);
  assert.match(out, /"Key Name" {4}TEXT {3}COLLATE NOCASE NOT NULL {3}, -- the key/);
  assert.match(out, /chk {5}TEXT CHECK \(chk IS NOT NULL\) NOT NULL,/, 'a NOT NULL inside CHECK is not the column constraint');
  assert.match(out, /other {3}BLOB DEFAULT 'NOT NULL',/, 'a non-key column is untouched');
  assert.match(out, /\) STRICT$/);
  assert.doesNotMatch(out, /WITHOUT\s+ROWID/i);
  // Already NOT NULL: not doubled. A trailing line comment never swallows it.
  assert.equal(policy.rowidCreateSql('CREATE TABLE t (k TEXT NOT NULL PRIMARY KEY) WITHOUT ROWID', 'x', ['k']),
    'CREATE TABLE "x" (k TEXT NOT NULL PRIMARY KEY)');
  assert.equal(policy.rowidCreateSql('CREATE TABLE t (k TEXT PRIMARY KEY -- key\n) WITHOUT ROWID', 'x', ['k']),
    'CREATE TABLE "x" (k TEXT PRIMARY KEY -- key\n  NOT NULL\n)');
  assert.throws(() => policy.rowidCreateSql('CREATE TABLE t (k TEXT PRIMARY KEY)', 'x', ['k']), /not WITHOUT ROWID/);
  assert.throws(() => policy.rowidCreateSql('CREATE TABLE t (k TEXT PRIMARY KEY) WITHOUT ROWID', 'x', ['q']), /not found/);
  const made = new Database(':memory:');
  made.exec(policy.rowidCreateSql(sql, 'pad2', ['Key Name', 'chk']));
  const cols = made.prepare("SELECT name, pk, \"notnull\" FROM pragma_table_info('pad2')").all();
  assert.deepEqual(cols, [
    { name: 'Key Name', pk: 1, notnull: 1 }, { name: 'other', pk: 0, notnull: 0 }, { name: 'chk', pk: 2, notnull: 1 },
  ]);
  made.close();
});

// ── Report ────────────────────────────────────────────────────────────────

test('report: sizes per b-tree, flags the big WITHOUT ROWID table only, and never writes', () => {
  const path = makeLibraryLike('report.db');
  const before = statSync(path).mtimeMs;
  const { logs, env } = envFor();
  const r = cli.runReport(path, false, env);
  const big = r.btrees.find((b) => b.name === 'big')!;
  const small = r.btrees.find((b) => b.name === 'small')!;
  assert.equal(big.withoutRowid, true);
  assert.equal(big.entries, 400);
  assert.equal(r.btrees.find((b) => b.name === 'plain')!.entries, 400);
  assert.equal(r.btrees.find((b) => b.name === 'big_by_revision')!.entries, 400);
  assert.ok(big.payloadBytes >= 400 * BIG_ROW, 'payload covers every row');
  assert.ok(big.overflowPages > 0, 'rows past 1/4 page spill');
  assert.equal(big.diskBytes, big.pages * r.pageSize);
  assert.equal(r.btrees.find((b) => b.name === 'big_by_revision')?.kind, 'index');
  assert.equal(r.btrees.find((b) => b.name === 'big_by_revision')?.table, 'big');
  assert.equal(small.withoutRowid, true);
  assert.deepEqual(r.flagged.map((f) => f.table), ['big']);
  assert.ok(r.flagged[0].estimatedSavingBytes > big.diskBytes / 3, `saving ${r.flagged[0].estimatedSavingBytes} of ${big.diskBytes}`);
  assert.equal(r.vacuumEstimateBytes, r.freelistBytes + r.btrees.reduce((s, b) => s + b.unusedBytes, 0));
  const text = logs.join('\n');
  assert.match(text, /TOO BIG FOR WITHOUT ROWID: big /);
  assert.doesNotMatch(text, /TOO BIG FOR WITHOUT ROWID: small/);
  assert.match(text, /VACUUM could give back up to/);
  assert.equal(statSync(path).mtimeMs, before);
});

test('report --measure: exact vacuumed size from a temp copy that is deleted after', () => {
  const path = makeLibraryLike('measure.db');
  const d = new Database(path);
  d.exec("DELETE FROM big WHERE n % 2 = 0");
  d.close();
  const { env } = envFor();
  const r = cli.runReport(path, true, env);
  assert.ok(r.measuredBytes! > 0 && r.measuredBytes! < r.fileBytes, `${r.measuredBytes} < ${r.fileBytes}`);
  assert.deepEqual(readdirSync(stateDir).filter((f) => f.includes('.measure-')), []);
  // Not enough disk: refused before writing anything.
  const tight = envFor({ freeBytes: () => 1000 });
  assert.throws(() => cli.runReport(path, true, tight.env), /not enough free disk for the --measure copy/);
});

// ── Rebuild ───────────────────────────────────────────────────────────────

test('rebuild: rows, columns, pk, indexes and triggers survive; the table is a rowid table after', () => {
  const path = makeLibraryLike('rebuild.db');
  const snapshot = (p: string, table: string) => {
    const d = new Database(p, { readonly: true });
    try {
      return {
        rows: d.prepare(`SELECT * FROM ${table} ORDER BY track_id`).all(),
        cols: d.prepare(`SELECT name, type, dflt_value, pk FROM pragma_table_info('${table}')`).all(),
        indexes: d.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name").all(table),
        triggers: d.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY name").all(table),
        wr: (d.prepare("SELECT wr FROM pragma_table_list WHERE name = ?").get(table) as { wr: number }).wr,
      };
    } finally {
      d.close();
    }
  };
  const before = snapshot(path, 'big');
  const { logs, env } = envFor();
  const res = cli.runRebuild(path, { tables: ['big'], auto: false, dryRun: false, backup: true }, env)!;
  const after = snapshot(path, 'big');
  assert.deepEqual(after.rows, before.rows);
  assert.deepEqual(after.cols, before.cols);
  assert.deepEqual(after.indexes, before.indexes);
  assert.deepEqual(after.triggers, before.triggers);
  assert.equal(before.wr, 1);
  assert.equal(after.wr, 0);
  const d = new Database(path);
  try {
    assert.equal(String(d.pragma('journal_mode', { simple: true })), 'wal', 'WAL mode restored');
    assert.throws(() => d.prepare("INSERT INTO big (track_id) VALUES ('t00001')").run(), /UNIQUE/);
    assert.throws(() => d.prepare('INSERT INTO big (track_id) VALUES (NULL)').run(), /NOT NULL/);
    d.prepare("UPDATE big SET payload = 'x' WHERE track_id = 't00002'").run();
    assert.equal((d.prepare("SELECT count(*) AS n FROM big_log WHERE track_id = 't00002'").get() as { n: number }).n, 1, 'trigger fires');
    assert.equal(d.pragma('integrity_check', { simple: true }), 'ok');
  } finally {
    d.close();
  }
  // The rollback copy: written first, readable, the table still as it was there, never deleted.
  assert.ok(res.rollbackCopy && existsSync(res.rollbackCopy));
  assert.deepEqual(copies('rebuild.db').map((f) => join(stateDir, f)), [res.rollbackCopy]);
  assert.deepEqual(snapshot(res.rollbackCopy, 'big').rows, before.rows);
  assert.equal(snapshot(res.rollbackCopy, 'big').wr, 1);
  assert.match(logs.join('\n'), /rollback copy: .*rebuild\.db\.pre-maintenance-20261217T\d{6}Z\.db/);
  assert.match(logs.join('\n'), /delete it by hand/);
});

test('rebuild --auto takes only the flagged table; a whitespace-padded pk declaration rebuilds', () => {
  const path = makeLibraryLike('auto.db');
  const d = new Database(path);
  d.exec(`CREATE TABLE   padded   (
       "Track Id"     TEXT  ,   -- spaced key
       body    TEXT ,
       PRIMARY     KEY   (   "Track Id"   )
     )    WITHOUT    ROWID`);
  const put = d.prepare('INSERT INTO padded VALUES (?, ?)');
  for (let i = 0; i < 50; i++) put.run(`k${i}`, 'z'.repeat(2000));
  d.close();
  const { logs, env } = envFor();
  const res = cli.runRebuild(path, { tables: [], auto: true, dryRun: false, backup: false }, env)!;
  assert.deepEqual(res.tables!.sort(), ['big', 'padded']);
  assert.equal(res.rollbackCopy, null);
  assert.deepEqual(copies('auto.db'), [], '--no-backup writes no copy');
  const r = new Database(path, { readonly: true });
  try {
    const wr = Object.fromEntries((r.prepare("SELECT name, wr FROM pragma_table_list WHERE name IN ('big','small','padded')").all() as Array<{ name: string; wr: number }>).map((x) => [x.name, x.wr]));
    assert.deepEqual(wr, { big: 0, padded: 0, small: 1 }, 'small rows stay WITHOUT ROWID');
    assert.equal((r.prepare('SELECT count(*) AS n FROM padded').get() as { n: number }).n, 50);
    assert.deepEqual(r.prepare("SELECT name, pk, \"notnull\" FROM pragma_table_info('padded')").all(),
      [{ name: 'Track Id', pk: 1, notnull: 1 }, { name: 'body', pk: 0, notnull: 0 }]);
  } finally {
    r.close();
  }
  assert.match(logs.join('\n'), /run vacuum/);
  // Nothing left to do now.
  const again = envFor();
  assert.equal(cli.runRebuild(path, { tables: [], auto: true, dryRun: false, backup: false }, again.env), null);
  assert.match(again.logs.join('\n'), /nothing to rebuild/);
});

test('rebuild refuses an unknown table, a rowid table and SQLite\'s own tables, writing nothing', () => {
  makeLibraryLike('refuse.db');
  for (const [table, msg] of [['nope', /no table named nope/], ['plain', /already a rowid table/], ['sqlite_master', /no table named|SQLite's own/]] as const) {
    const { logs, env } = envFor();
    assert.equal(cli.main(['rebuild', table, '--db', 'refuse.db'], env), 1);
    assert.match(logs.join('\n'), msg);
  }
  assert.deepEqual(copies('refuse.db'), [], 'a refused rebuild writes no rollback copy');
});

test('rebuild: a copy short of rows, a new FK violation, a changed column or a failed integrity_check rolls back', () => {
  const path = makeLibraryLike('guards.db');
  const x = cli.takeExclusive(path, envFor().env);
  try {
    const plan = cli.planRebuild(x.db, 'big');
    const isStill = () => (x.db.prepare("SELECT wr FROM pragma_table_list WHERE name = 'big'").get() as { wr: number }).wr === 1
      && (x.db.prepare('SELECT count(*) AS n FROM big').get() as { n: number }).n === 400
      && !x.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'big__rowid_rebuild'").get();
    assert.throws(() => cli.applyRebuild(x.db, { ...plan, rows: plan.rows + 1 }), /copied 400 rows of 401/);
    assert.ok(isStill());
    x.db.exec('CREATE TABLE parent (id TEXT PRIMARY KEY)');
    const fk = { ...plan, createSql: plan.createSql.replace(/track_id {3}TEXT {4}PRIMARY KEY/, 'track_id TEXT PRIMARY KEY REFERENCES parent(id)') };
    assert.notEqual(fk.createSql, plan.createSql);
    assert.throws(() => cli.applyRebuild(x.db, fk), /foreign_key_check found/);
    assert.ok(isStill());
    const shape = { ...plan, createSql: plan.createSql.replace(/n {10}INTEGER/, 'n REAL') };
    assert.notEqual(shape.createSql, plan.createSql);
    assert.throws(() => cli.applyRebuild(x.db, shape), /columns differ/);
    assert.ok(isStill());
    // An index whose entries the integrity_check cannot find again: a function
    // that lies about being deterministic answers differently on the re-read.
    let calls = 0;
    x.db.function('drifts', { deterministic: true }, (v: unknown) => `${String(v)}:${calls++}`);
    const bad = { ...plan, indexSql: [...plan.indexSql, 'CREATE INDEX big_drift ON big(drifts(n))'] };
    assert.throws(() => cli.applyRebuild(x.db, bad), /integrity_check after the rebuild/);
    assert.ok(isStill());
    assert.equal(x.db.pragma('foreign_keys', { simple: true }), 1, 'foreign_keys setting restored');
  } finally {
    x.release();
  }
});

test('rebuild --dry-run prints the plan and writes nothing', () => {
  const path = makeLibraryLike('dry.db');
  const size = statSync(path).size;
  const { logs, env } = envFor();
  assert.equal(cli.main(['rebuild', 'big', '--db', 'dry.db', '--dry-run'], env), 0);
  assert.match(logs.join('\n'), /big: 400 rows; would create:\n {2}CREATE TABLE "big__rowid_rebuild"/);
  assert.match(logs.join('\n'), /re-create: CREATE INDEX big_by_revision/);
  assert.match(logs.join('\n'), /re-create: CREATE TRIGGER big_touch/);
  assert.equal(statSync(path).size, size);
  assert.deepEqual(copies('dry.db'), []);
  const r = new Database(path, { readonly: true });
  assert.equal((r.prepare("SELECT wr FROM pragma_table_list WHERE name = 'big'").get() as { wr: number }).wr, 1);
  r.close();
});

// ── Vacuum and the write guards ───────────────────────────────────────────

test('vacuum: shrinks a database after deletes, integrity ok, rollback copy kept', () => {
  const path = makeLibraryLike('vac.db');
  const d = new Database(path);
  d.exec('DELETE FROM big WHERE n >= 40');
  d.close();
  const { logs, env } = envFor();
  const res = cli.runVacuum(path, { dryRun: false, backup: true }, env)!;
  assert.ok(res.afterBytes < res.beforeBytes / 2, `${res.beforeBytes} → ${res.afterBytes}`);
  assert.equal(res.integrity, 'ok');
  assert.ok(res.rollbackCopy && existsSync(res.rollbackCopy));
  const c = new Database(res.rollbackCopy, { readonly: true });
  assert.equal((c.prepare('SELECT count(*) AS n FROM big').get() as { n: number }).n, 40);
  c.close();
  assert.match(logs.join('\n'), /integrity_check ok/);
  // A second run (no backup) leaves the first copy alone; one in the same
  // second takes the next name instead of overwriting it.
  assert.ok(cli.runVacuum(path, { dryRun: false, backup: false }, envFor().env));
  assert.ok(existsSync(res.rollbackCopy));
  const sameSecond = { ...env, log: () => {} };
  const again = cli.runVacuum(path, { dryRun: false, backup: true }, sameSecond)!;
  assert.equal(again.rollbackCopy, res.rollbackCopy.replace(/\.db$/, '-2.db'));
  assert.equal(copies('vac.db').length, 2);
});

test('a rebuild or a vacuum drops the admin card\'s stored report of that database, and only of that one', () => {
  const report = join(stateDir, policy.REPORT_FILE);
  makeLibraryLike('stale.db');
  writeFileSync(report, JSON.stringify({ db: 'stale.db' }));
  assert.equal(cli.main(['vacuum', '--db', 'stale.db', '--no-backup'], envFor().env), 0);
  assert.equal(existsSync(report), false, 'gone after a vacuum');
  writeFileSync(report, JSON.stringify({ db: 'stale.db' }));
  assert.equal(cli.main(['rebuild', 'big', '--db', 'stale.db', '--no-backup'], envFor().env), 0);
  assert.equal(existsSync(report), false, 'gone after a rebuild');
  // Another database's report stays; a dry run and a refusal leave it too.
  writeFileSync(report, JSON.stringify({ db: 'library.db' }));
  assert.equal(cli.main(['vacuum', '--db', 'stale.db', '--no-backup'], envFor().env), 0);
  assert.equal(existsSync(report), true, 'another database\'s report kept');
  writeFileSync(report, JSON.stringify({ db: 'stale.db' }));
  assert.equal(cli.main(['vacuum', '--db', 'stale.db', '--dry-run'], envFor().env), 0);
  assert.equal(cli.main(['vacuum', '--db', 'stale.db'], envFor({ freeBytes: () => 0 }).env), 1);
  assert.equal(existsSync(report), true, 'kept when nothing was written');
  // Unreadable: it says nothing either way, so it goes with the write.
  writeFileSync(report, '{ not json');
  assert.equal(cli.main(['vacuum', '--db', 'stale.db', '--no-backup'], envFor().env), 0);
  assert.equal(existsSync(report), false);
});

test('vacuum: SQLite\'s temp dir short of the scratch copy refuses after the rollback copy, writing nothing else', () => {
  const path = makeLibraryLike('scratch.db');
  const before = statSync(path).size;
  const { logs, env } = envFor({ scratch: { dir: '/full-scratch', freeBytes: 0, sameDisk: false } });
  assert.equal(cli.main(['vacuum', '--db', 'scratch.db', '--no-backup'], env), 1);
  assert.match(logs.join('\n'), /refused: not enough free disk for VACUUM's scratch copy in \/full-scratch/);
  assert.equal(statSync(path).size, before, 'not vacuumed');
  // The dry run names what the VACUUM needs and where.
  const dry = envFor({ scratch: { dir: '/other-disk', freeBytes: 0, sameDisk: false } });
  assert.equal(cli.main(['vacuum', '--db', 'scratch.db', '--dry-run'], dry.env), 0);
  assert.match(dry.logs.join('\n'), /for its scratch copy/);
  assert.match(dry.logs.join('\n'), /\/other-disk/);
  const unknown = envFor({ scratch: null });
  assert.equal(cli.main(['vacuum', '--db', 'scratch.db', '--dry-run'], unknown.env), 0);
  assert.match(unknown.logs.join('\n'), /could not be checked/);
});

test('vacuum: an integrity_check failure is reported with the restore instruction', () => {
  const path = join(stateDir, 'broken.db');
  const d = new Database(path);
  d.exec('CREATE TABLE t (v INTEGER CHECK (v > 0))');
  d.pragma('ignore_check_constraints = ON');
  d.exec('INSERT INTO t VALUES (-1)');
  d.close();
  const { logs, env } = envFor();
  assert.equal(cli.main(['vacuum', '--db', 'broken.db'], env), 1);
  assert.match(logs.join('\n'), /failed: integrity_check after VACUUM: .*CHECK.*Restore the rollback copy .*broken\.db\.pre-maintenance-/);
  assert.equal(copies('broken.db').length, 1, 'the copy stays for the restore');
});

test('writes refuse while another connection holds the database', () => {
  // WAL: an idle controller-style connection that has read once.
  const walPath = makeLibraryLike('held-wal.db');
  const other = new Database(walPath);
  other.prepare('SELECT count(*) FROM big').get();
  for (const argv of [['vacuum'], ['rebuild', 'big']]) {
    const { logs, env } = envFor();
    assert.equal(cli.main([...argv, '--db', 'held-wal.db'], env), 1);
    assert.match(logs.join('\n'), /refused: another process has held-wal\.db open: stop the controller first \(compose: docker compose stop controller\)/);
  }
  other.close();
  // Rollback journal: a connection inside a write transaction.
  const delPath = makeLibraryLike('held-del.db', { wal: false });
  const writer = new Database(delPath);
  writer.exec('BEGIN IMMEDIATE');
  const { logs, env } = envFor();
  assert.equal(cli.main(['vacuum', '--db', 'held-del.db'], env), 1);
  assert.match(logs.join('\n'), /another process is using held-del\.db: stop the controller first/);
  writer.exec('ROLLBACK');
  writer.close();
  assert.deepEqual([...copies('held-wal.db'), ...copies('held-del.db')], [], 'no rollback copy on a refusal');
  // Free again: the same command goes through.
  assert.equal(cli.main(['vacuum', '--db', 'held-del.db', '--no-backup'], envFor().env), 0);
});

test('the rollback copy is the default, and a full disk refuses the write', () => {
  const path = makeLibraryLike('disk.db');
  const size = statSync(path).size;
  const { logs, env } = envFor({ freeBytes: () => size });
  assert.equal(cli.main(['vacuum', '--db', 'disk.db'], env), 1);
  assert.match(logs.join('\n'), /not enough free disk for the rollback copy.*--no-backup/);
  assert.deepEqual(copies('disk.db'), []);
  assert.equal(cli.main(['vacuum', '--db', 'disk.db'], envFor().env), 0);
  assert.equal(copies('disk.db').length, 1, 'no flag: a copy is written');
});

test('--db outside the state dir is refused', () => {
  const outside = createTempDir(join(tmpdir(), 'subwave-db-maint-out-'));
  writeFileSync(join(outside, 'x.db'), '');
  symlinkSync(join(outside, 'x.db'), join(stateDir, 'link.db'));
  for (const db of ['../x.db', join(outside, 'x.db'), 'link.db']) {
    const { logs, env } = envFor();
    assert.equal(cli.main(['report', '--db', db], env), 1, db);
    assert.match(logs.join('\n'), /refusing|absolute path/);
  }
  const bad = envFor();
  assert.equal(cli.main(['frobnicate'], bad.env), 2);
  assert.match(bad.logs.join('\n'), /usage: npm run db-maintenance/);
});

// ── The station's own database ────────────────────────────────────────────

test('a library.db built by the station opener (sqlite-vec tables) reports, vacuums and reopens', async () => {
  const db = await import('../src/music/library-db.js');
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  const d = db.requireDb();
  const put = d.prepare('INSERT INTO track_vectors (id, embedding) VALUES (?, ?)');
  for (let i = 0; i < 300; i++) put.run(`v${i}`, Buffer.from(new Float32Array(8).map((_, j) => (i + 1) * (j + 1)).buffer));
  d.exec("DELETE FROM track_vectors WHERE id > 'v2'");
  const kept = (d.prepare('SELECT count(*) AS n FROM track_vectors').get() as { n: number }).n;
  db.close();

  const report = cli.runReport(join(stateDir, 'library.db'), false, envFor().env);
  assert.ok(report.btrees.some((b) => b.name.startsWith('track_vectors_')), 'vec0 storage tables are measured');
  assert.deepEqual(report.flagged, []);
  const shadow = envFor();
  assert.equal(cli.main(['rebuild', 'track_vectors_rowids'], shadow.env), 1);
  assert.match(shadow.logs.join('\n'), /refused: .*(shadow|already a rowid)/);

  const res = cli.runVacuum(join(stateDir, 'library.db'), { dryRun: false, backup: true }, envFor().env)!;
  assert.equal(res.integrity, 'ok');
  assert.ok(existsSync(res.rollbackCopy!));

  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  try {
    assert.equal(db.vectorCount(), kept);
    const hits = db.knnByVector(new Float32Array(8).map((_, j) => j + 1), 3);
    assert.equal(hits.length, 3);
  } finally {
    db.close();
  }
});
