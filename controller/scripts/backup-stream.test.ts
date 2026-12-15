// A station backup is streamed, never built in memory (backup/zip.ts).
//
// adm-zip read each source file into one Buffer and built the archive in
// memory, and Node refuses a file read or a single write past 2 GiB, so a
// station whose library.db grew past 2 GiB could neither back up ("File size
// (…) is greater than 2 GiB") nor restore (extractEntryTo wrote the DB in one
// call). This pins what replaced it:
//
//  - the streaming writer's deflated entries and directory entries read back
//    in adm-zip (the restore's reader) and Python's zipfile, ZIP64 included;
//  - the media folders are walked the way adm-zip's addLocalFolder walked
//    them: same member names, directory entries, a symlink that escapes the
//    folder left out, names kept byte for byte (no NFC folding);
//  - a damaged library.db member refuses the restore BEFORE anything is
//    written (it used to fail at the last step, with media and settings
//    already replaced);
//  - the export's response sink waits on back-pressure without leaving a
//    listener behind per wait (a large export waits tens of thousands of times);
//  - the real size: with SUBWAVE_BIG_BACKUP_TEST=1, a library.db over 2 GiB
//    goes through the scheduled run and back through POST /backup/import-file.
//    Opt-in because it writes ~11 GB of temp files and holds a 2.2 GB archive
//    in memory; run it alone, with TMPDIR on a disk that has the room.
//
// Run: `npm test -- backup-stream`.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { listen as listenHttp } from './test-utils/http.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(path.join(tmpdir(), 'subwave-backup-stream-'));
after(() => removeTempDir(root));
const stateRoot = path.join(root, 'state');
mkdirSync(stateRoot);
process.env.STATE_DIR = stateRoot;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const AdmZip = (await import('adm-zip')).default;
const express = (await import('express')).default;
const { StoreZipWriter } = await import('../src/util/zip-stream.js');
const { backupZipBuffer, BACKUP_FORMAT, BACKUP_VERSION } = await import('../src/backup/zip.js');
const { router, responseSink } = await import('../src/routes/backup.js');

const app = express();
app.use(express.json());
app.use(router);
const { server, url: base } = await listenHttp(app);
server.unref();

async function zipOf(
  fill: (z: InstanceType<typeof StoreZipWriter>) => Promise<void>,
  opts?: { forceZip64?: boolean },
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const z = new StoreZipWriter(async (c) => { chunks.push(c); }, opts);
  await fill(z);
  await z.finish();
  return Buffer.concat(chunks);
}

function pythonReads(buf: Buffer): { names: string[]; bad: string | null } {
  const f = path.join(root, `py-${Math.random().toString(16).slice(2)}.zip`);
  writeFileSync(f, buf);
  const out = execFileSync('python3', ['-c',
    'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({"names":[i.filename for i in z.infolist()],"bad":z.testzip()}))',
    f]).toString();
  return JSON.parse(out);
}

const text = Buffer.from('{"hello":"station"}\n'.repeat(5000));
const noise = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 7919 + (i >> 3)) & 0xff));

test('deflated, stored and directory entries read back in adm-zip and Python', async () => {
  for (const forceZip64 of [false, true]) {
    const buf = await zipOf(async (z) => {
      await z.add('settings.json', [text], { size: text.length, deflate: true });
      // Fed in pieces, and larger than one zlib chunk: the drain loop runs.
      await z.add('library.db', [noise.subarray(0, 30_000), noise.subarray(30_000)], { size: noise.length, deflate: true });
      await z.add('jingles/', [], { deflate: true });
      await z.add('jingles/a.mp3', [noise], { size: noise.length });
      await z.add('empty.json', [], { size: 0, deflate: true });
    }, { forceZip64 });
    const zip = new AdmZip(buf);
    const byName = new Map(zip.getEntries().map(e => [e.entryName, e]));
    assert.deepEqual(byName.get('settings.json')!.getData(), text, `forceZip64=${forceZip64}`);
    assert.equal(byName.get('settings.json')!.header.method, 8);
    assert.ok(byName.get('settings.json')!.header.compressedSize < text.length / 10, 'JSON really is deflated');
    assert.deepEqual(byName.get('library.db')!.getData(), noise);
    assert.equal(byName.get('jingles/')!.isDirectory, true);
    assert.equal(byName.get('jingles/a.mp3')!.header.method, 0);
    assert.deepEqual(byName.get('jingles/a.mp3')!.getData(), noise);
    assert.equal(byName.get('empty.json')!.getData().length, 0);
    const py = pythonReads(buf);
    assert.equal(py.bad, null, `Python's CRC check, forceZip64=${forceZip64}`);
    assert.deepEqual(py.names, ['settings.json', 'library.db', 'jingles/', 'jingles/a.mp3', 'empty.json']);
  }
});

test('a source that fails mid-entry rejects the add, and releases the source', async () => {
  let closed = false;
  async function* failing() {
    try {
      yield noise;
      throw new Error('disk went away');
    } finally {
      closed = true;
    }
  }
  const z = new StoreZipWriter(async () => {});
  await assert.rejects(z.add('library.db', failing(), { size: 1e6, deflate: true }), /disk went away/);
  assert.equal(closed, true);
});

test('a sink that fails stops the deflate and releases the source', async () => {
  let closed = false;
  async function* endless() {
    try {
      for (;;) yield noise;
    } finally {
      closed = true;
    }
  }
  let calls = 0;
  const z = new StoreZipWriter(async () => {
    if (++calls > 3) throw new Error('download closed');
  });
  await assert.rejects(z.add('library.db', endless(), { size: 1e6, deflate: true }), /download closed/);
  assert.equal(closed, true);
});

test('media folders are archived under the names adm-zip gave them', async () => {
  const outside = path.join(root, 'outside.txt');
  writeFileSync(outside, 'not the station\'s');
  const jingles = path.join(stateRoot, 'jingles');
  mkdirSync(path.join(jingles, 'nested', 'deeper'), { recursive: true });
  mkdirSync(path.join(jingles, 'empty-dir'));
  writeFileSync(path.join(jingles, 'top.mp3'), noise);
  // A decomposed (NFD) name, as a Mac writes it: restored byte for byte.
  writeFileSync(path.join(jingles, 'Cafe\u0301.wav'), 'nfd');
  writeFileSync(path.join(jingles, 'nested', 'deeper', 'x.wav'), 'deep');
  symlinkSync(path.join(jingles, 'top.mp3'), path.join(jingles, 'inside-link.mp3'));
  symlinkSync(outside, path.join(jingles, 'escape-link.txt'));
  writeFileSync(path.join(stateRoot, 'jingles.json'), JSON.stringify({ items: {} }));

  const ours = new AdmZip(await backupZipBuffer());
  const reference = new AdmZip();
  reference.addLocalFolder(jingles, 'jingles');
  reference.addLocalFile(path.join(stateRoot, 'jingles.json'), '', 'jingles.json');

  const oursNames = ours.getEntries().map(e => e.entryName).filter(n => n.startsWith('jingles'));
  const refNames = reference.getEntries().map(e => e.entryName);
  assert.deepEqual([...oursNames].sort(), [...refNames].sort());
  assert.ok(oursNames.includes('jingles/Cafe\u0301.wav'), 'the NFD name is kept as it is on disk');
  assert.ok(!oursNames.some(n => n.includes('escape-link')), 'a link out of the folder is not followed');
  for (const e of reference.getEntries()) {
    if (e.isDirectory) continue;
    assert.deepEqual(ours.getEntry(e.entryName)!.getData(), e.getData(), e.entryName);
  }

  const manifest = JSON.parse(ours.getEntry('manifest.json')!.getData().toString('utf8'));
  assert.equal(manifest.format, BACKUP_FORMAT);
  assert.deepEqual(manifest.contents, ours.getEntries().map(e => e.entryName).filter(n => n !== 'manifest.json'));
});

test('a damaged library.db refuses the restore before anything is written', async () => {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION })));
  zip.addFile('sfx/landed-too-early.mp3', Buffer.from('media'));
  zip.addFile('library.db', Buffer.from('SQLite format 3\0'.repeat(4096)));
  const buf = zip.toBuffer();
  // Flip one byte inside the DB member's data.
  const entry = new AdmZip(buf).getEntry('library.db')!;
  const at = buf.indexOf(entry.getCompressedData()) + 5;
  buf[at] ^= 0xff;

  const res = await fetch(`${base}/backup/import`, { method: 'POST', body: new Uint8Array(buf) });
  const body = await res.json() as any;
  assert.equal(res.status, 400, JSON.stringify(body));
  assert.match(body.error, /library\.db/);
  assert.equal(existsSync(path.join(stateRoot, 'sfx', 'landed-too-early.mp3')), false);
});

test('GET /backup/file streams a stored archive byte for byte', async () => {
  const name = 'subwave-backup-stream-probe.zip';
  const bytes = Buffer.concat([noise, noise, noise]);
  writeFileSync(path.join(stateRoot, name), bytes);
  const res = await fetch(`${base}/backup/file/${name}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), String(bytes.length));
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
});

test('the export sink leaves no listener behind per back-pressured write', async () => {
  // A bare once('close') per wait stayed on the response until it closed: 400
  // waits left 400 'close' and 400 'error' listeners and a MaxListeners warning.
  const http = await import('node:http');
  const warnings: string[] = [];
  const onWarning = (w: Error) => { if (w.name === 'MaxListenersExceededWarning') warnings.push(w.message); };
  process.on('warning', onWarning);
  const counts: { waits: number; close: number; error: number } = { waits: 0, close: 0, error: 0 };
  const srv = http.createServer(async (_req, res) => {
    // Counts the writes the response pushed back on, each one a wait.
    const write = res.write.bind(res) as (chunk: Buffer) => boolean;
    (res as any).write = (chunk: Buffer) => {
      const ok = write(chunk);
      if (!ok) counts.waits++;
      return ok;
    };
    const sink = responseSink(res as any, () => res.setHeader('Content-Type', 'application/zip'));
    const chunk = Buffer.alloc(64 * 1024);
    for (let i = 0; i < 400; i++) await sink(chunk);
    counts.close = res.listenerCount('close');
    counts.error = res.listenerCount('error');
    res.end();
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = srv.address() as import('node:net').AddressInfo;
    const body = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.arrayBuffer());
    assert.equal(body.byteLength, 400 * 64 * 1024);
    await new Promise((r) => setImmediate(r)); // let a late warning land
    assert.ok(counts.waits > 10, `the client pushed back (${counts.waits} waits)`);
    assert.ok(counts.close <= 3 && counts.error <= 3,
      `listeners stay bounded (close ${counts.close}, error ${counts.error})`);
    assert.deepEqual(warnings, []);
  } finally {
    process.off('warning', onWarning);
    await new Promise((r) => srv.close(r));
  }
});

test('the export sink rejects once the client goes away mid-wait', async () => {
  const http = await import('node:http');
  let outcome: Promise<unknown> | null = null;
  const srv = http.createServer((_req, res) => {
    const sink = responseSink(res as any, () => {});
    outcome = (async () => {
      const chunk = Buffer.alloc(256 * 1024);
      for (let i = 0; i < 10_000; i++) await sink(chunk);
    })();
    outcome.catch(() => {});
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = srv.address() as import('node:net').AddressInfo;
    await new Promise<void>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port }, (r) => {
        r.once('data', () => { req.destroy(); resolve(); }); // read one chunk, then hang up
      });
      req.on('error', () => {});
    });
    await assert.rejects(outcome!, /the download was closed/);
  } finally {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});

test('a library.db over 2 GiB backs up on schedule and restores', {
  skip: process.env.SUBWAVE_BIG_BACKUP_TEST === '1' ? false : 'opt-in: SUBWAVE_BIG_BACKUP_TEST=1',
  timeout: 30 * 60_000,
}, async () => {
  const { randomBytes } = await import('node:crypto');
  const Database = (await import('better-sqlite3')).default;
  const library = await import('../src/music/library.js');
  const settings = await import('../src/settings.js');
  const { runScheduledBackup } = await import('../src/backup/scheduled.js');

  // The folder test's links stay out of this one: extracting over a symlink is
  // adm-zip's refusal, and not what this test is about.
  const { rmSync } = await import('node:fs');
  rmSync(path.join(stateRoot, 'jingles'), { recursive: true, force: true });

  // Random bytes, so the archive itself passes 2 GiB too and the restore's
  // whole-file read is exercised past fs.readFile's limit.
  const dbPath = path.join(stateRoot, 'library.db');
  const MB = 1024 * 1024;
  const ROWS = 2200;
  {
    const db = new Database(dbPath);
    db.exec('CREATE TABLE big_probe (id INTEGER PRIMARY KEY, b BLOB)');
    const put = db.prepare('INSERT INTO big_probe (id, b) VALUES (?, ?)');
    const tx = db.transaction((from: number) => { for (let i = from; i < from + 100; i++) put.run(i, randomBytes(MB)); });
    for (let i = 0; i < ROWS; i += 100) tx(i);
    db.close();
  }
  assert.ok(statSync(dbPath).size > 2 ** 31, `fixture is ${statSync(dbPath).size} bytes`);
  await library.load();
  const fingerprint = () => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return db.prepare(`SELECT COUNT(*) n, SUM(length(b)) total,
        (SELECT hex(substr(b, 1, 16)) FROM big_probe ORDER BY id DESC LIMIT 1) last FROM big_probe`).get();
    } finally {
      db.close();
    }
  };
  const before = fingerprint();

  await settings.load();
  await settings.update({ backups: { cadence: 'daily', keep: 2 } } as never);
  const rss0 = process.memoryUsage().rss;
  const run = await runScheduledBackup(new Date());
  const rssGrowth = process.memoryUsage().rss - rss0;
  assert.deepEqual(run.errors, []);
  assert.ok(run.written, 'the run wrote an archive');
  assert.ok(run.bytes > 2 ** 31, `the archive is ${run.bytes} bytes`);
  assert.ok(rssGrowth < 512 * MB, `writing the backup grew RSS by ${Math.round(rssGrowth / MB)} MB`);

  // Damage the live DB, then restore it from the archive on disk.
  {
    const db = new Database(dbPath);
    db.exec('DELETE FROM big_probe WHERE id % 2 = 0');
    db.close();
  }
  const res = await fetch(`${base}/backup/import-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file: run.written }),
  });
  const outcome = await res.json() as any;
  assert.equal(res.status, 200, JSON.stringify(outcome));
  assert.ok(outcome.restored.includes('library.db'));
  assert.deepEqual(fingerprint(), before);
});
