// The admin Library download (routes/library/download.ts) through the REAL
// music router on its deterministic mock source, the path a Plex or Jellyfin
// station takes: the router answers Subsonic `download` itself, so the file
// arrives on the first request, with no `stream` fallback, byte for byte the
// source's own file, and a zip names its entries from the tags with the
// source's suffix.
//
// Needs the router's dependencies: `npm --prefix router install` (or `ci`).
//
// Run: npm test -- library-download-router

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';
import { startRouterProcess } from './test-utils/router-process.js';

const USER = 'subwave';
const PASS = 'download-router-password-0123';

const dir = createTempDir(join(tmpdir(), 'subwave-library-download-router-'));
const routerDir = join(dir, 'router');
mkdirSync(routerDir, { recursive: true });
writeFileSync(
  join(routerDir, 'config.json'),
  JSON.stringify({ version: 1, auth: { user: USER, pass: PASS }, merge: false, sources: [{ plugin: 'mock', config: {} }] }),
);
const routerProc = await startRouterProcess(routerDir);

process.env.STATE_DIR = dir;
process.env.ADMIN_USER = 'download-admin';
process.env.ADMIN_PASS = 'download-pass';
process.env.NAVIDROME_URL = routerProc.url;
process.env.NAVIDROME_USER = USER;
process.env.NAVIDROME_PASS = PASS;

const express = (await import('express')).default;
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const subsonic = await import('../src/music/subsonic.js');
const subsonicLog = await import('../src/music/subsonic-log.js');
const { router: downloadRoutes } = await import('../src/routes/library/download.js');

// Three songs of the mock library, mirrored as a walk would store them: the
// tags and the source's own suffix and size.
await library.load();
interface Song { id: string; title: string; artist: string; album: string; duration: number; suffix: string; size: number; path?: string }
const songs = (await subsonic.search('', { songCount: 3 })) as unknown as Song[];
assert.equal(songs.length, 3);
for (const s of songs) {
  db.upsertTrackMeta(s.id, {
    title: s.title, artist: s.artist, album: s.album, genres: ['test'], duration: s.duration,
    fileSuffix: s.suffix ?? null, fileSize: s.size ?? null, filePath: s.path ?? `x/${s.id}.${s.suffix}`,
  });
}

const app = express();
app.use(express.json());
app.use(downloadRoutes);
const { server, url: base } = await listen(app);
server.unref();
after(async () => {
  server.closeAllConnections();
  routerProc.stop();
  await removeTempDir(dir);
});

const json = {
  Authorization: `Basic ${Buffer.from('download-admin:download-pass').toString('base64')}`,
  'Content-Type': 'application/json',
};

async function download(ids: string[]): Promise<{ resp: Response; body: Buffer; name: string }> {
  const r = await fetch(`${base}/library/download`, { method: 'POST', headers: json, body: JSON.stringify({ ids }) });
  assert.equal(r.status, 200, await r.clone().text());
  const link = (await r.json()) as { path: string; name: string };
  const resp = await fetch(`${base}${link.path}`);
  return { resp, body: Buffer.from(await resp.arrayBuffer()), name: link.name };
}

// The source's own file, as the router serves it to the mixer.
async function sourceFile(id: string): Promise<Buffer> {
  const r = await fetch(subsonic.getRawStreamUrl(id));
  assert.equal(r.status, 200);
  return Buffer.from(await r.arrayBuffer());
}

// What the controller asked the music server for, per endpoint.
function downloadAttempts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of subsonicLog.snapshot().httpAttempts.producers) {
    if (p.purpose === 'admin-download') out[p.endpoint] = (out[p.endpoint] ?? 0) + p.attempts;
  }
  return out;
}

beforeEach(() => subsonicLog.reset());

test('one track: the router answers `download` first time, with the source file', async () => {
  const song = songs[0];
  const { resp, body, name } = await download([song.id]);
  assert.equal(resp.status, 200);
  assert.deepEqual(downloadAttempts(), { download: 1 }, 'no stream fallback');
  assert.equal(body.length, song.size);
  assert.ok(body.equals(await sourceFile(song.id)), 'the same bytes as the source file');
  assert.equal(name, `${song.artist} - ${song.title}.${song.suffix}`);
  assert.match(resp.headers.get('content-disposition') ?? '', new RegExp(`\\.${song.suffix}"`));
});

test('several tracks: one zip, each entry fetched by `download`, named from its tags', async () => {
  const { resp, body } = await download(songs.map((s) => s.id));
  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get('content-type'), 'application/zip');
  assert.deepEqual(downloadAttempts(), { download: songs.length }, 'no stream fallback');

  // Python's zipfile reads it back, CRCs included; entries compare by digest.
  const f = join(dir, 'router.zip');
  writeFileSync(f, body);
  const zip = JSON.parse(execFileSync('python3', ['-c', `
import zipfile, sys, json, hashlib
z = zipfile.ZipFile(sys.argv[1])
print(json.dumps({
  "bad": z.testzip(),
  "entries": [[i.filename, i.compress_type, hashlib.sha256(z.read(i)).hexdigest()] for i in z.infolist()],
}))
`, f]).toString()) as { bad: string | null; entries: Array<[string, number, string]> };
  assert.equal(zip.bad, null);
  assert.deepEqual(zip.entries.map((e) => e[0]), songs.map((s) => `${s.artist} - ${s.title}.${s.suffix}`));
  for (const [i, s] of songs.entries()) {
    const [, method, digest] = zip.entries[i];
    assert.equal(method, 0, 'stored');
    assert.equal(digest, createHash('sha256').update(await sourceFile(s.id)).digest('hex'), `${s.id}: the source file`);
  }
});
