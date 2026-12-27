// The library file has one creator, and the controller notices when the file at
// its path is no longer the one it has open (docs/internals/infrastructure.md,
// The library file).
//
// Pinned here:
//   - only a process that claimed creation makes library.db; any other opens the
//     file that is there or refuses with a message, and creates nothing: the daily
//     original-year child, run for real against a state dir with no library;
//   - the same child, standalone, still runs against a library that exists;
//   - the watch reads 'same' for the open file, and says once, in words that ask
//     for a backup before a restart, when the file is deleted or replaced; again
//     only after it clears and recurs;
//   - a reset, a restore and a held conversion never raise it, a closed handle
//     judges nothing, and a check moves, deletes or writes no file;
//   - a filesystem without inode numbers, or whose numbers drift, raises nothing;
//   - the backup the advice points to holds the open library, a real row included,
//     even with no file at the path, and creates no file when the handle is closed;
//     station playlists the same;
//   - the hourly cleanup, the doctor and the station conversion are wired to it.
// The controller's own boot creating the library is startup-readiness.test.ts.
// Run: `npm test -- library-db-orphan-guard`.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { createLibraryFile } from './test-utils/library-file.js';
import Database from 'better-sqlite3';

const { libraryOpenMode, missingLibraryMessage } = await import('../src/music/library-create-policy.js');
const { fileVerdict, nextAlarm, fileFinding, alarmLine, alarmClearedLine, BACKUP_BEFORE_RESTART, LIBRARY_FILE } =
  await import('../src/music/library-file-policy.js');
const libraryFileFinding = (s: Parameters<typeof fileFinding>[1], now: number) => fileFinding(LIBRARY_FILE, s, now);
const { heldOpenFileIds } = await import('../src/util/file-id.js');
const db = await import('../src/music/library-db.js');
const watch = await import('../src/music/library-file-watch.js');
const { backupZipBuffer, PLAYLISTS_MEMBER } = await import('../src/backup/zip.js');
const stationPlaylists = await import('../src/music/station-playlists.js');
const AdmZip = (await import('adm-zip')).default;

const controller = new URL('..', import.meta.url);
const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const dirs: string[] = [];
after(async () => {
  if (db.isOpen()) db.close();
  for (const d of dirs) await removeTempDir(d);
});

// ── the one creator ────────────────────────────────────────────────────────

test('only a process that claimed creation may make the file', () => {
  assert.equal(libraryOpenMode({ exists: false, creator: 'controller' }), 'open-or-create');
  assert.equal(libraryOpenMode({ exists: true, creator: 'controller' }), 'open-or-create');
  assert.equal(libraryOpenMode({ exists: true, creator: null }), 'open-existing');
  assert.equal(libraryOpenMode({ exists: false, creator: null }), 'refuse');
  const message = missingLibraryMessage('/state/library.db');
  assert.match(message, /Only the controller creates the library/);
  assert.ok(message.includes(BACKUP_BEFORE_RESTART), 'the one wording of the advice');
  assert.match(message, /start the controller once first/);
});

function runYearLookups(stateDir: string): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    // Not preloaded, so it holds no claim: a child of the controller, as on a station.
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/music/year-lookups.ts'], {
      cwd: controller,
      env: { ...process.env, STATE_DIR: stateDir, MUSICBRAINZ_URL: 'http://127.0.0.1:9' },
    });
    let output = '';
    child.stdout.on('data', (c) => { output += c; });
    child.stderr.on('data', (c) => { output += c; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

test('the original-year child refuses a missing library and creates nothing', async () => {
  const dir = createTempDir(join(tmpdir(), 'subwave-orphan-guard-years-'));
  dirs.push(dir);
  const { code, output } = await runYearLookups(dir);
  assert.notEqual(code, 0, output);
  assert.match(output, /library\.db is missing/);
  for (const name of ['library.db', 'library.db-wal', 'library.db-shm']) {
    assert.equal(existsSync(join(dir, name)), false, `${name} must not be created`);
  }
});

test('the same child, run standalone, still opens a library that exists', async () => {
  const dir = createTempDir(join(tmpdir(), 'subwave-orphan-guard-years-ok-'));
  dirs.push(dir);
  createLibraryFile(dir);
  const { code, output } = await runYearLookups(dir);
  assert.equal(code, 0, output);
});

// ── is the file at the path the one we have open ───────────────────────────

const id = (dev: number, ino: number) => ({ dev: BigInt(dev), ino: BigInt(ino) });

test('the verdict trusts only what can tell', () => {
  const opened = id(1, 100);
  assert.equal(fileVerdict({ opened, atPath: id(1, 100), heldOpen: null }), 'same');
  assert.equal(fileVerdict({ opened, atPath: 'missing', heldOpen: null }), 'missing');
  assert.equal(fileVerdict({ opened, atPath: 'unreadable', heldOpen: null }), 'unverifiable');
  assert.equal(fileVerdict({ opened: null, atPath: id(1, 100), heldOpen: null }), 'unverifiable');
  // No inode numbers on this filesystem: it cannot tell.
  assert.equal(fileVerdict({ opened: id(1, 0), atPath: id(1, 0), heldOpen: null }), 'unverifiable');
  assert.equal(fileVerdict({ opened: id(1, 0), atPath: id(1, 7), heldOpen: [id(1, 0)] }), 'unverifiable');
  // Where the OS does not say what is open, recorded numbers are trusted.
  assert.equal(fileVerdict({ opened, atPath: id(1, 200), heldOpen: null }), 'replaced');
  // Our file is still open under its numbers, and another is at the path.
  assert.equal(fileVerdict({ opened, atPath: id(1, 200), heldOpen: [id(1, 100), id(1, 5)] }), 'replaced');
  // Drifting numbers: the file at the path is one this process holds.
  assert.equal(fileVerdict({ opened, atPath: id(1, 200), heldOpen: [id(1, 200), id(1, 5)] }), 'same');
  // Neither: cannot judge.
  assert.equal(fileVerdict({ opened, atPath: id(1, 200), heldOpen: [id(1, 5)] }), 'unverifiable');
});

test('the alarm is said once, and again only after it clears and recurs', () => {
  let s = nextAlarm(null, 'missing', 1000);
  assert.deepEqual(s, { alarm: { kind: 'missing', since: 1000 }, announce: true, cleared: false });
  s = nextAlarm(s.alarm, 'missing', 2000);
  assert.equal(s.announce, false);
  s = nextAlarm(s.alarm, 'replaced', 3000);
  assert.deepEqual(s, { alarm: { kind: 'replaced', since: 1000 }, announce: false, cleared: false });
  for (const quiet of ['unverifiable', 'not-open', 'held'] as const) {
    const kept = nextAlarm(s.alarm, quiet, 4000);
    assert.deepEqual(kept, { alarm: s.alarm, announce: false, cleared: false }, quiet);
    assert.deepEqual(nextAlarm(null, quiet, 4000), { alarm: null, announce: false, cleared: false }, quiet);
  }
  s = nextAlarm(s.alarm, 'same', 5000);
  assert.deepEqual(s, { alarm: null, announce: false, cleared: true });
  assert.deepEqual(nextAlarm(null, 'same', 5500), { alarm: null, announce: false, cleared: false });
  s = nextAlarm(s.alarm, 'replaced', 6000);
  assert.deepEqual(s, { alarm: { kind: 'replaced', since: 6000 }, announce: true, cleared: false });
});

test('the booth line, the doctor and a refusal give the advice in one wording', () => {
  // library.db's words are what they were before playlists.db was watched too (#2794).
  assert.equal(BACKUP_BEFORE_RESTART, 'Download a backup (Settings → Backup → Export) BEFORE restarting the controller: it holds ' +
    'the only copy of the library, and a restart opens whatever is at the path.');
  assert.equal(alarmLine(LIBRARY_FILE, 'missing'),
    `library.db on disk is no longer the file the controller has open (it was deleted or moved). ${BACKUP_BEFORE_RESTART}`);
  assert.equal(alarmLine(LIBRARY_FILE, 'replaced'),
    `library.db on disk is no longer the file the controller has open (another file is at its path). ${BACKUP_BEFORE_RESTART}`);
  const fail = libraryFileFinding({ alarm: { kind: 'replaced', since: 0 }, last: null, heldBy: null }, 0);
  assert.equal(fail.label, 'database file');
  assert.equal(fail.hint, BACKUP_BEFORE_RESTART);
  assert.ok(missingLibraryMessage('/s/library.db').includes(BACKUP_BEFORE_RESTART));
  assert.equal(alarmClearedLine(LIBRARY_FILE),
    'library.db on disk is the file the controller has open again: the earlier warning about it no longer applies.');
  assert.equal(libraryFileFinding({ alarm: null, last: { check: 'not-open', at: 0 }, heldBy: null }, 0).detail,
    'the library was not open at the last check');
});

test('the doctor fails on an alarm and asks for a backup before a restart', () => {
  const fail = libraryFileFinding({ alarm: { kind: 'missing', since: 0 }, last: { check: 'missing', at: 0 }, heldBy: null }, 600_000);
  assert.equal(fail.status, 'fail');
  assert.match(fail.detail, /deleted or moved \(found 10 min ago\)/);
  assert.match(fail.hint ?? '', /backup .*BEFORE restarting the controller/);
  assert.equal(libraryFileFinding({ alarm: null, last: { check: 'same', at: 0 }, heldBy: null }, 0).status, 'ok');
  assert.equal(libraryFileFinding({ alarm: null, last: null, heldBy: null }, 0).status, 'skip');
  assert.equal(libraryFileFinding({ alarm: null, last: { check: 'unverifiable', at: 0 }, heldBy: null }, 0).status, 'skip');
  assert.equal(libraryFileFinding({ alarm: null, last: { check: 'held', at: 0 }, heldBy: 'station conversion' }, 0).status, 'skip');
});

// The real watch, on this file's own library (the preload claimed creation).
function listing(dir: string): string {
  return readdirSync(dir).sort().map((n) => {
    const st = statSync(join(dir, n));
    return `${n}:${st.ino}:${st.size}:${st.mtimeMs}`;
  }).join('\n');
}

test('the watch reports a deleted or replaced file once, and never touches a file', async () => {
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  const path = db.DB_PATH;
  const aside = `${path}.aside`;
  let r = watch.libraryFileWatch.check(1_000);
  assert.equal(r.check, 'same');
  assert.equal(r.announce, null);

  renameSync(path, aside);
  const before = listing(join(path, '..'));
  r = watch.libraryFileWatch.check(2_000);
  assert.equal(r.check, 'missing');
  assert.match(r.announce ?? '', /no longer the file the controller has open.*BEFORE restarting/s);
  assert.equal(watch.libraryFileWatch.check(3_000).announce, null, 'said once');
  assert.equal(listing(join(path, '..')), before, 'a check moves, deletes and writes nothing');

  createLibraryFile(join(path, '..'));            // an impostor at the path
  r = watch.libraryFileWatch.check(4_000);
  assert.equal(r.check, 'replaced');
  assert.equal(r.announce, null, 'the same alarm, not a second one');
  assert.equal(libraryFileFinding(watch.libraryFileWatch.status(), 4_000).status, 'fail');

  renameSync(path, `${path}.impostor`);
  renameSync(aside, path);
  r = watch.libraryFileWatch.check(5_000);
  assert.equal(r.check, 'same');
  assert.equal(r.cleared, alarmClearedLine(LIBRARY_FILE));
  assert.equal(r.announce, null);

  renameSync(path, aside);
  assert.notEqual(watch.libraryFileWatch.check(6_000).announce, null, 'said again once it recurs');
  renameSync(aside, path);
  assert.equal(watch.libraryFileWatch.check(7_000).check, 'same');
});

test('a held conversion, a closed handle, a reset and a restore raise nothing', async () => {
  if (!db.isOpen()) await db.open({ embeddingDim: 8, adoptStoredDim: true });
  const path = db.DB_PATH;
  assert.equal(watch.libraryFileWatch.check(10_000).check, 'same');

  const release = watch.holdStateFileCheck('station conversion');
  renameSync(path, `${path}.converted`);
  let r = watch.libraryFileWatch.check(11_000);
  assert.equal(r.check, 'held');
  assert.equal(r.announce, null);
  assert.match(libraryFileFinding(watch.libraryFileWatch.status(), 11_000).detail, /station conversion/);
  renameSync(`${path}.converted`, path);
  release();
  assert.equal(watch.libraryFileWatch.check(12_000).check, 'same');

  db.close();
  r = watch.libraryFileWatch.check(13_000);
  assert.equal(r.check, 'not-open');
  assert.equal(r.announce, null);

  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  await db.reset();                                  // deletes the file, as Admin → Reset does
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  r = watch.libraryFileWatch.check(14_000);
  assert.equal(r.check, 'same', 'a reset reopens a new file and that is the one watched');
  assert.equal(r.announce, null);

  const dir = createTempDir(join(tmpdir(), 'subwave-orphan-guard-restore-'));
  dirs.push(dir);
  const copy = join(dir, 'library.db');
  await db.backup(copy);
  await db.restoreFromFile(copy);                    // what a backup restore does
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  r = watch.libraryFileWatch.check(15_000);
  assert.equal(r.check, 'same', 'a restore reopens and that file is the one watched');
  assert.equal(r.announce, null);
  assert.equal(watch.libraryFileWatch.status().alarm, null);
});

test('on Linux the open library is among the files this process holds', { skip: process.platform !== 'linux' }, async () => {
  if (!db.isOpen()) await db.open({ embeddingDim: 8, adoptStoredDim: true });
  const opened = db.getOpenedFileId();
  assert.ok(opened);
  const held = heldOpenFileIds();
  assert.ok(held, '/proc/self/fd is readable');
  assert.ok(held.some((h) => h.dev === opened.dev && h.ino === opened.ino));
});

// ── the backup the advice points to ────────────────────────────────────────

function manifestContents(zip: InstanceType<typeof AdmZip>): string[] {
  return JSON.parse(zip.getEntry('manifest.json')!.getData().toString('utf8')).contents;
}

test('the backup holds the open library, with its rows, when its file is gone', async () => {
  if (!db.isOpen()) await db.open({ embeddingDim: 8, adoptStoredDim: true });
  db.upsertTrackMeta('only-in-the-open-handle', { title: 'Held Only By The Controller', artist: 'Witness' });
  const path = db.DB_PATH;
  renameSync(path, `${path}.gone`);
  try {
    assert.equal(watch.libraryFileWatch.check(20_000).check, 'missing');
    const zip = new AdmZip(await backupZipBuffer());
    const entry = zip.getEntry('library.db');
    assert.ok(entry, `library.db must be in the backup, got ${manifestContents(zip).join(', ')}`);
    assert.ok(manifestContents(zip).includes('library.db'));
    const dir = createTempDir(join(tmpdir(), 'subwave-orphan-guard-backup-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'library.db'), entry.getData());
    const copy = new Database(join(dir, 'library.db'), { readonly: true });
    try {
      assert.deepEqual(copy.prepare('SELECT title FROM tracks WHERE id = ?').get('only-in-the-open-handle'),
        { title: 'Held Only By The Controller' });
    } finally {
      copy.close();
    }
    assert.equal(existsSync(path), false, 'the backup must not put a file at the path');
  } finally {
    renameSync(`${path}.gone`, path);
  }
  assert.equal(watch.libraryFileWatch.check(21_000).check, 'same');
});

test('with the handle closed and no file, the backup leaves the library out and creates none', async () => {
  if (db.isOpen()) db.close();
  const path = db.DB_PATH;
  renameSync(path, `${path}.gone`);
  try {
    const zip = new AdmZip(await backupZipBuffer());
    assert.equal(zip.getEntry('library.db'), null);
    for (const name of ['library.db', 'library.db-wal', 'library.db-shm']) {
      assert.equal(existsSync(`${join(path, '..')}/${name}`), false, `${name} must not be created`);
    }
  } finally {
    renameSync(`${path}.gone`, path);
  }
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
});

test('station playlists are backed up from their open store too, and never created', async () => {
  await stationPlaylists.load();
  stationPlaylists.create('Kept In The Open Store', []);
  const file = join(db.DB_PATH, '..', 'playlists.db');
  renameSync(file, `${file}.gone`);
  try {
    let zip = new AdmZip(await backupZipBuffer());
    const doc = zip.getEntry(PLAYLISTS_MEMBER);
    assert.ok(doc, 'the open store must be in the backup');
    assert.match(doc.getData().toString('utf8'), /Kept In The Open Store/);
    stationPlaylists.close();
    zip = new AdmZip(await backupZipBuffer());
    assert.equal(zip.getEntry(PLAYLISTS_MEMBER), null);
    assert.equal(existsSync(file), false, 'a closed store with no file must not be created');
  } finally {
    renameSync(`${file}.gone`, file);
  }
});

// ── wiring ─────────────────────────────────────────────────────────────────

test('the hourly cleanup, the doctor and a station conversion use the watch, for both files', () => {
  assert.deepEqual(watch.STATE_FILE_WATCHES.map((w) => w.file.name), ['library.db', 'playlists.db']);
  const scheduler = src('broadcast/scheduler.ts');
  const cleanup = scheduler.slice(scheduler.indexOf('async function cleanup()'));
  const body = cleanup.slice(0, cleanup.indexOf('\n}\n'));
  assert.match(body, /for \(const watch of STATE_FILE_WATCHES\) \{\s*try \{\s*const file = watch\.check\(\);\s*if \(file\.announce\) queue\.log\('error', file\.announce\);/);
  assert.match(body, /if \(file\.cleared\) queue\.log\('scheduler', file\.cleared\);/, 'the clear is said in the booth log');
  assert.match(src('doctor/checks-services.ts'), /for \(const watch of STATE_FILE_WATCHES\) out\.push\(watch\.finding\(Date\.now\(\)\)\);/);
  const stations = src('routes/stations.ts');
  const create = stations.slice(stations.indexOf("router.post('/stations'"));
  const hold = create.indexOf("holdStateFileCheck('station conversion')");
  assert.ok(hold > 0 && hold < create.indexOf('manager.createStation('), 'held before anything moves');
  assert.match(create, /finally \{\s*if \(!switching\) releaseFileCheck\(\);\s*\}/);
});
