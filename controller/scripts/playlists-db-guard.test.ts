// state/playlists.db has one creator, as library.db does, and the controller
// notices when the file at its path is no longer the one it has open
// (docs/internals/infrastructure.md, The library file; #2794).
//
// Pinned here, with a real second process where that is what broke:
//   - a process that did not claim creation (a stand-in for the tagger child,
//     test-utils/playlists-reader.ts) never creates the file: with the store held
//     open and its file deleted, it reads no station playlists, still seeds from
//     the music server's own, and the path stays empty;
//   - nor does it move a damaged file: the bytes stay where they are, and the run
//     still has the server's playlists;
//   - with a healthy file it reads the station's playlists and cannot change them;
//   - a write the holder makes after its file left the path says what happened and
//     what to do first, not "attempt to write a readonly database";
//   - the hourly watch covers playlists.db with library.db's rules: said once, said
//     when it clears, again only if it recurs, never a file touched, a held
//     conversion, an unopened store and a restore raising nothing, and the doctor
//     failing with the advice worded for playlists.
// Run: `npm test -- playlists-db-guard`.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import Database from 'better-sqlite3';

const STATE_DIR = process.env.STATE_DIR!;
const store = await import('../src/music/station-playlists.js');
const playlists = await import('../src/music/playlists.js');
const db = await import('../src/music/library-db.js');
const watch = await import('../src/music/library-file-watch.js');
const { PLAYLISTS_FILE, backupBeforeRestart, fileFinding } = await import('../src/music/library-file-policy.js');

const controller = new URL('..', import.meta.url);
const FILE = join(STATE_DIR, 'playlists.db');
// Read when used, so each test reports its own failure where the module lacks it.
const advice = () => backupBeforeRestart("the station's playlists");

// The music server: one mood-named playlist, so the seed layer that reads
// playlists has something of the server's to find.
const reply = (body: Record<string, unknown>) =>
  JSON.stringify({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...body } });
const server: Server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://music.invalid');
  const method = url.pathname.split('/').at(-1)!.replace(/\.view$/, '');
  res.setHeader('content-type', 'application/json');
  if (method === 'getPlaylists') {
    res.end(reply({ playlists: { playlist: [{ id: 'srv-calm', name: 'Calm Evenings', songCount: 2 }] } }));
  } else if (method === 'getPlaylist') {
    res.end(reply({ playlist: { id: 'srv-calm', entry: [{ id: 'server-song-1', title: 'One' }, { id: 'server-song-2', title: 'Two' }] } }));
  } else {
    res.end(reply({}));
  }
});
let musicUrl = '';

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  musicUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The child opens the library this test (the creator) made, as on a station.
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
});
after(async () => {
  store.close();
  if (db.isOpen()) db.close();
  await new Promise<void>((r) => server.close(() => r()));
});

interface ChildRead {
  station: string[];
  server: string[];
  seeds: string[];
  operatorPlaylists: number;
  writeError: string | null;
}

function runReader(...args: string[]): Promise<ChildRead> {
  return new Promise((resolve, reject) => {
    // Not preloaded, so it holds no claim to create: a child of the controller.
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/test-utils/playlists-reader.ts', ...args], {
      cwd: controller,
      env: { ...process.env, STATE_DIR, NAVIDROME_URL: musicUrl },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`reader exited ${code}: ${err}${out}`));
      const line = out.trim().split('\n').reverse().find((l) => l.startsWith('{'));
      if (!line) return reject(new Error(`reader printed no result: ${err}${out}`));
      resolve(JSON.parse(line) as ChildRead);
    });
  });
}

const sidecars = () => readdirSync(STATE_DIR).filter((n) => n.startsWith('playlists.db'));
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function freshStore(): Promise<void> {
  store.close();
  for (const n of sidecars()) rmSync(join(STATE_DIR, n), { force: true });
  await store.load();
}

// ── a second process creates, moves and changes nothing ────────────────────

test('with the store held open and its file deleted, a second process creates nothing and keeps the server playlists', async () => {
  await freshStore();
  store.create('Held Set', []);
  rmSync(FILE);

  const read = await runReader();
  assert.deepEqual(read.station, [], 'no station playlists to read');
  assert.deepEqual(read.server, ['Calm Evenings'], 'the server playlists still read');
  assert.ok(read.operatorPlaylists > 0, 'and still seed the tagger');
  assert.ok(read.seeds.includes('server-song-1'));
  assert.deepEqual(sidecars(), [], 'no playlists.db (or journal) is made at the path');
  assert.deepEqual(store.list().map((p) => p.name), ['Held Set'], 'the holder still reads its own copy');
});

test('a write after the file left its path says what happened and what to do first', async () => {
  for (const lose of [() => rmSync(FILE), () => renameSync(FILE, `${FILE}.moved`)]) {
    await freshStore();
    const id = store.create('Held Set', []);
    lose();
    await assert.rejects(playlists.createPlaylist('After The Move', [], { store: 'station' }), (err: Error) => {
      assert.doesNotMatch(err.message, /readonly database/);
      assert.match(err.message, /^playlists\.db on disk is no longer the file the controller has open \(it was deleted, moved or replaced\), so this change was not saved\./);
      assert.ok(err.message.endsWith(advice()), err.message);
      return true;
    });
    assert.throws(() => store.updateMeta(id, { name: 'Renamed' }), /no longer the file the controller has open/);
    assert.deepEqual(store.list().map((p) => p.name), ['Held Set'], 'nothing was saved, and the open copy still reads');
  }
});

test('a new station: no file and no store open, a second process reads none and creates none', async () => {
  store.close();
  for (const n of sidecars()) rmSync(join(STATE_DIR, n), { force: true });
  const read = await runReader();
  assert.deepEqual(read.station, []);
  assert.deepEqual(read.server, ['Calm Evenings']);
  assert.ok(read.operatorPlaylists > 0);
  assert.deepEqual(sidecars(), []);
});

test('a damaged file is left where it is for the controller, and the run keeps the server playlists', async () => {
  store.close();
  for (const n of sidecars()) rmSync(join(STATE_DIR, n), { force: true });
  writeFileSync(FILE, 'not a database, but somebody might want it back '.repeat(100));
  const before = digest(FILE);

  const read = await runReader();
  assert.deepEqual(read.station, []);
  assert.deepEqual(read.server, ['Calm Evenings']);
  assert.ok(read.operatorPlaylists > 0);
  assert.deepEqual(sidecars(), ['playlists.db'], 'not set aside, nothing beside it');
  assert.equal(digest(FILE), before, 'not rewritten');
  // The controller, which claimed creation, is the one that sets it aside.
  await store.load();
  assert.ok(sidecars().some((n) => n.startsWith('playlists.db.corrupt-')));
});

test('with a healthy file, a second process reads the station playlists and cannot change them', async () => {
  await freshStore();
  store.create('Calm Station Set', []);
  store.close();                                // as on a station between edits: nothing pending
  const before = { digest: digest(FILE), mtime: statSync(FILE).mtimeMs };

  const read = await runReader('write');
  assert.deepEqual(read.station, ['Calm Station Set']);
  assert.deepEqual(read.server, ['Calm Evenings']);
  assert.match(read.writeError ?? '', /written only by the controller/);
  assert.equal(digest(FILE), before.digest);
  assert.equal(statSync(FILE).mtimeMs, before.mtime);
  assert.deepEqual(sidecars(), ['playlists.db']);
});

// ── the controller's hourly check covers playlists.db ──────────────────────

function listing(): string {
  return readdirSync(STATE_DIR).sort().map((n) => {
    const st = statSync(join(STATE_DIR, n));
    return `${n}:${st.ino}:${st.size}:${st.mtimeMs}`;
  }).join('\n');
}

test('the watch reports a deleted or replaced playlists.db once, worded for playlists, and touches no file', async () => {
  await freshStore();
  const w = watch.playlistsFileWatch;
  assert.ok(watch.STATE_FILE_WATCHES.includes(w), 'the hourly cleanup and the doctor run it');
  let r = w.check(1_000);
  assert.equal(r.check, 'same');
  assert.equal(r.announce, null);
  assert.equal(w.finding(1_000).status, 'ok');

  renameSync(FILE, `${FILE}.aside`);
  const before = listing();
  r = w.check(2_000);
  assert.equal(r.check, 'missing');
  assert.equal(r.announce, `playlists.db on disk is no longer the file the controller has open (it was deleted or moved). ${advice()}`);
  assert.match(advice(), /only copy of the station's playlists, and a restart opens whatever is at the path/);
  assert.equal(w.check(3_000).announce, null, 'said once');
  assert.equal(listing(), before, 'a check moves, deletes and writes nothing');

  new Database(FILE).close();                   // an impostor at the path
  r = w.check(4_000);
  assert.equal(r.check, 'replaced');
  assert.equal(r.announce, null, 'the same alarm, not a second one');
  const fail = w.finding(4_000);
  assert.equal(fail.status, 'fail');
  assert.equal(fail.label, 'playlists file');
  assert.match(fail.detail, /^playlists\.db on disk is not the file the controller has open: another file is at its path/);
  assert.equal(fail.hint, advice());

  rmSync(FILE);
  renameSync(`${FILE}.aside`, FILE);
  r = w.check(5_000);
  assert.equal(r.check, 'same');
  assert.equal(r.cleared, 'playlists.db on disk is the file the controller has open again: the earlier warning about it no longer applies.');
  assert.equal(r.announce, null);

  renameSync(FILE, `${FILE}.aside`);
  assert.notEqual(w.check(6_000).announce, null, 'said again once it recurs');
  renameSync(`${FILE}.aside`, FILE);
  assert.equal(w.check(7_000).check, 'same');
  assert.equal(watch.libraryFileWatch.status().alarm, null, 'the library has its own alarm');
});

test('a held conversion, an unopened store and a restore raise nothing for playlists.db', async () => {
  await freshStore();
  const w = watch.playlistsFileWatch;
  assert.equal(w.check(10_000).check, 'same');

  // One hold covers every watched file: the conversion moves them all.
  const release = watch.holdStateFileCheck('station conversion');
  renameSync(FILE, `${FILE}.converted`);
  let r = w.check(11_000);
  assert.equal(r.check, 'held');
  assert.equal(watch.libraryFileWatch.check(11_000).check, 'held');
  assert.equal(r.announce, null);
  assert.match(w.finding(11_000).detail, /station conversion/);
  renameSync(`${FILE}.converted`, FILE);
  release();
  assert.equal(w.check(12_000).check, 'same');

  // Opened on first use: a store not open judges nothing, with or without a file.
  store.close();
  rmSync(FILE);
  r = w.check(13_000);
  assert.equal(r.check, 'not-open');
  assert.equal(r.announce, null);
  assert.equal(w.finding(13_000).detail, 'the station playlists were not open at the last check');
  assert.equal(existsSync(FILE), false, 'the check creates nothing');

  // A restore rewrites the open store in place (routes/backup.ts: load, then restore).
  await store.load();
  const doc = { version: 1, playlists: [{ id: 'station_restored', name: 'From The Backup', items: [] }] };
  store.restore(doc);
  r = w.check(14_000);
  assert.equal(r.check, 'same');
  assert.equal(w.status().alarm, null);
});

test('the doctor finding reads each file in its own words', () => {
  const f = fileFinding(PLAYLISTS_FILE, { alarm: { kind: 'missing', since: 0 }, last: { check: 'missing', at: 0 }, heldBy: null }, 600_000);
  assert.equal(f.status, 'fail');
  assert.match(f.detail, /playlists\.db .* deleted or moved \(found 10 min ago\)/);
  assert.equal(f.hint, advice());
  assert.equal(fileFinding(PLAYLISTS_FILE, { alarm: null, last: null, heldBy: null }, 0).status, 'skip');
});
