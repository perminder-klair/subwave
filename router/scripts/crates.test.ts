// The starter-crate source (src/sources/crates): the crate file's reader, the
// plugin against a crate served over HTTP, and what it keeps on disk.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SourceContext, SourcePlugin, StreamResult } from '../src/sdk/index.js';
import factory from '../src/sources/crates/index.js';
import { parseCrate, parseCrateList } from '../src/sources/crates/crate.js';
import { timing } from '../src/sources/crates/timing.js';
import { runConformance } from './conformance.js';
import { wav } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// One host serving both the crate file and its audio, as a mirror would.
const audio: Record<string, Buffer> = { 'one.wav': wav(1), 'two.wav': wav(2), 'three.wav': wav(3) };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let server: Server;
let base = '';
let crateFile: unknown;
let audioHits = 0;
let audioDown = false;
// Crates other than 'starter', by id; and how often each crate file was asked for.
const otherCrates: Record<string, unknown> = {};
const crateHits: Record<string, number> = {};
// While set, two.wav sends a few bytes and holds the rest until it is called.
let stallTwo: Promise<void> | null = null;

function track(id: string, file: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Track ${id}`,
    artist: 'The Fixtures',
    album: 'First Pressing',
    year: 2020,
    genres: ['Electronic'],
    duration: 1,
    size: audio[file]!.length,
    sha256: sha(audio[file]!),
    url: `${base}/audio/${file}`,
    cover: `${base}/cover.png`,
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    ...extra,
  };
}

const starter = () => ({
  schema: 1,
  id: 'starter',
  name: 'Starter',
  tracks: [track('t1', 'one.wav', { track: 1 }), track('t2', 'two.wav', { track: 2 }), track('t3', 'three.wav', { artist: 'Someone Else', album: undefined, genres: ['Jazz'], year: 1999 })],
});

before(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const crate = /^\/([a-z0-9-]+)\.json$/.exec(path)?.[1];
    if (crate) {
      crateHits[crate] = (crateHits[crate] ?? 0) + 1;
      const file = crate === 'starter' ? crateFile : otherCrates[crate];
      if (file === undefined) return void res.writeHead(crate === 'starter' ? 503 : 404).end();
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(file));
    }
    if (path === '/cover.png') return void res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    const body = audio[path.replace('/audio/', '')];
    if (!body || audioDown) return void res.writeHead(404).end();
    audioHits++;
    if (stallTwo && path === '/audio/two.wav') {
      const hold = stallTwo;
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': body.length });
      res.write(body.subarray(0, 8));
      return void hold.then(() => res.end(body.subarray(8)));
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
      return void res
        .writeHead(206, { 'content-type': 'audio/wav', 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${body.length}`, 'accept-ranges': 'bytes' })
        .end(body.subarray(start, end + 1));
    }
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': body.length, 'accept-ranges': 'bytes' }).end(body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  crateFile = starter();
  // Sweeps run as soon as a live list loads, unless a test says otherwise.
  timing.sweepDelayMs = 0;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((ok) => server.close(() => ok()));
});

const dirs: string[] = [];
const open: SourcePlugin[] = [];
after(async () => {
  for (const p of open) await p.close?.();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function source(dataDir?: string, config: Record<string, string> = {}): Promise<{ plugin: SourcePlugin; dataDir: string; warnings: string[] }> {
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), 'crates-test-'));
  if (!dataDir) dirs.push(dir);
  const warnings: string[] = [];
  const log = { info() {}, warn: (...a: unknown[]) => void warnings.push(a.join(' ')), error() {} };
  const ctx: SourceContext = { config: { crates: 'starter', baseUrl: base, ...config }, fetch, log, dataDir: dir };
  const plugin = await factory(ctx);
  open.push(plugin);
  return { plugin, dataDir: dir, warnings };
}

const cached = (dataDir: string) => (existsSync(join(dataDir, 'audio')) ? readdirSync(join(dataDir, 'audio')).sort() : []);

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, ok: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function bytesOf(result: StreamResult | undefined): Promise<Buffer> {
  assert.ok(result && 'body' in result, 'expected a local body');
  const chunks: Buffer[] = [];
  for await (const c of result.body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

test('a crate file is read whole and its bad tracks dropped, each with a reason', () => {
  const crate = parseCrate(
    {
      schema: 1,
      id: 'mix',
      name: 'Mix',
      tracks: [
        track('ok', 'one.wav'),
        track('ok', 'two.wav'),
        track('elsewhere', 'one.wav', { url: 'http://other.example/audio/one.wav' }),
        track('secure', 'one.wav', { url: 'https://cdn.example/audio/one.mp3' }),
        track('page', 'one.wav', { url: `${base}/audio/one.html` }),
        track('unlicensed', 'one.wav', { license: '' }),
        track('nohash', 'one.wav', { sha256: 'abc' }),
        track('bad id!', 'one.wav'),
      ],
    },
    `${base}/mix.json`,
  );
  assert.deepEqual(crate.tracks.map((t) => t.id), ['ok', 'secure']);
  assert.equal(crate.tracks[1]!.contentType, 'audio/mpeg');
  assert.equal(crate.dropped.length, 6);
  assert.match(crate.dropped.join('\n'), /duplicate id/);
  assert.match(crate.dropped.join('\n'), /elsewhere\): url must be https/);
});

test('a file that is not a crate, a newer schema and an empty crate are errors', () => {
  assert.throws(() => parseCrate({ hello: 1 }, `${base}/x.json`), /not a crate file/);
  assert.throws(() => parseCrate({ schema: 2, id: 'x', name: 'X', tracks: [] }, `${base}/x.json`), /newer than this station reads/);
  assert.throws(() => parseCrate({ schema: 1, id: 'x', name: 'X', tracks: [{ id: 'a' }] }, `${base}/x.json`), /holds no usable track/);
});

test('crate ids are split, deduped and checked', () => {
  assert.deepEqual(parseCrateList('starter, Jazz  starter'), { ids: ['starter', 'jazz'], invalid: [] });
  assert.deepEqual(parseCrateList('../etc'), { ids: [], invalid: ['../etc'] });
});

test('the source passes the conformance kit', async () => {
  const report = await runConformance(resolve(here, '../src/sources/crates'), { builtin: true, config: { baseUrl: base } });
  const failed = report.checks.filter((c) => c.outcome === 'fail');
  assert.equal(failed.length, 0, failed.map((c) => `${c.name}: ${c.detail}`).join('\n'));
  assert.equal(report.checks.find((c) => c.name.startsWith('stream honours Range'))?.outcome, 'pass');
});

test('the library is the whole crate: albums, a single as its own album, genres', async () => {
  const { plugin } = await source();
  assert.deepEqual(await plugin.stats!(), { artists: 2, albums: 2, songs: 3, genres: 2 });
  const single = (await plugin.song('t3'))!;
  assert.equal(single.album, 'Track t3');
  assert.deepEqual((await plugin.songsByGenre('jazz', 10, 0)).map((s) => s.id), ['t3']);
  assert.deepEqual((await plugin.randomSongs(10, { fromYear: 2010 })).map((s) => s.id).sort(), ['t1', 't2']);
  assert.deepEqual(await plugin.coverArt('t1', 300), { url: `${base}/cover.png` });
  assert.equal(await plugin.song('nope'), undefined);
});

test('a first play is proxied from the track url, and every later one is the verified copy on disk', async () => {
  const { plugin, dataDir } = await source();
  assert.deepEqual(await plugin.stream('t1', {}), { url: `${base}/audio/one.wav` });
  await until('the copy to land', () => cached(dataDir).length === 1);
  assert.deepEqual(cached(dataDir), [`${sha(audio['one.wav']!)}.wav`]);

  const hits = audioHits;
  assert.deepEqual(await bytesOf(await plugin.stream('t1', {})), audio['one.wav']);
  const ranged = await plugin.stream('t1', { range: 'bytes=4-11' });
  assert.equal(ranged && 'status' in ranged ? ranged.status : 0, 206);
  assert.deepEqual(await bytesOf(ranged), audio['one.wav']!.subarray(4, 12));
  assert.equal(audioHits, hits, 'a cached play asks the host for nothing');
});

test('a download that does not match the crate is never kept, and the track still plays from its url', async () => {
  const good = crateFile;
  crateFile = { ...starter(), tracks: [track('t1', 'one.wav', { sha256: 'f'.repeat(64) }), track('t2', 'two.wav', { size: audio['two.wav']!.length - 1 })] };
  try {
    const { plugin, dataDir, warnings } = await source();
    assert.ok(await plugin.stream('t1', {}));
    assert.ok(await plugin.stream('t2', {}));
    await until('both downloads to be refused', () => warnings.length === 2);
    assert.deepEqual(cached(dataDir), []);
    assert.match(warnings.join('\n'), /SHA-256 does not match/);
    assert.match(warnings.join('\n'), /longer than the \d+ bytes/);
    assert.deepEqual(await plugin.stream('t1', {}), { url: `${base}/audio/one.wav` });
  } finally {
    crateFile = good;
  }
});

test('with the host gone, a station that has played keeps its list and its downloaded tracks', async () => {
  const first = await source();
  await first.plugin.stream('t2', {});
  await until('the copy to land', () => cached(first.dataDir).length === 1);
  const good = crateFile;
  crateFile = undefined;
  audioDown = true;
  try {
    const { plugin, warnings } = await source(first.dataDir);
    assert.equal((await plugin.stats!()).songs, 3);
    assert.match(warnings.join('\n'), /could not be refreshed \(HTTP 503\); playing the copy on disk/);
    assert.deepEqual(await bytesOf(await plugin.stream('t2', {})), audio['two.wav']);

    const never = await source();
    await assert.rejects(() => never.plugin.stats!(), /crate 'starter' .*HTTP 503/);
  } finally {
    crateFile = good;
    audioDown = false;
  }
});

test('a track taken out of its crate leaves the disk, on a current list only', async () => {
  const first = await source();
  await first.plugin.stream('t1', {});
  await first.plugin.stream('t2', {});
  await until('both copies to land', () => cached(first.dataDir).length === 2);
  await first.plugin.close?.();
  const good = crateFile;
  try {
    crateFile = undefined;
    const held = await source(first.dataDir);
    await held.plugin.stats!();
    await pause(100);
    assert.equal(cached(first.dataDir).length, 2, 'a kept list removes nothing');
    await held.plugin.close?.();

    crateFile = { ...starter(), tracks: [track('t2', 'two.wav')] };
    const { plugin } = await source(first.dataDir);
    assert.equal((await plugin.stats!()).songs, 1);
    await until('the taken-down copy to go', () => cached(first.dataDir).length === 1);
    assert.deepEqual(cached(first.dataDir), [`${sha(audio['two.wav']!)}.wav`]);
  } finally {
    crateFile = good;
  }
});

test('a second instance with other crates leaves the first one\'s files and its download in flight', async () => {
  otherCrates.jazz = { schema: 1, id: 'jazz', name: 'Jazz', tracks: [track('j1', 'three.wav')] };
  let release!: () => void;
  stallTwo = new Promise<void>((go) => (release = go));
  try {
    const live = await source();
    await live.plugin.stream('t1', {});
    await until('t1 to land', () => cached(live.dataDir).length === 1);
    await live.plugin.stream('t2', {});
    await until('t2 to be downloading', () => cached(live.dataDir).some((n) => n.endsWith('.part')));

    // Admin -> Test on a draft naming another crate: a second instance on the same disk.
    const draft = await source(live.dataDir, { crates: 'jazz' });
    assert.equal((await draft.plugin.stats!()).songs, 1);
    await pause(100);
    assert.deepEqual(cached(live.dataDir), [`${sha(audio['one.wav']!)}.wav`, `${sha(audio['two.wav']!)}.wav.part`]);
    await draft.plugin.close?.();

    release();
    await until('t2 to land', () => cached(live.dataDir).length === 2 && !cached(live.dataDir).some((n) => n.endsWith('.part')));
    assert.deepEqual(await bytesOf(await live.plugin.stream('t2', {})), audio['two.wav']);
  } finally {
    release();
    stallTwo = null;
    delete otherCrates.jazz;
  }
});

test('an instance closed soon after it loads, as a Test is, never sweeps', async () => {
  otherCrates.jazz = { schema: 1, id: 'jazz', name: 'Jazz', tracks: [track('j1', 'three.wav')] };
  const delay = timing.sweepDelayMs;
  try {
    const live = await source();
    await live.plugin.stream('t1', {});
    await until('t1 to land', () => cached(live.dataDir).length === 1);
    await live.plugin.close?.();

    timing.sweepDelayMs = 150;
    const probe = await source(live.dataDir, { crates: 'jazz' });
    await probe.plugin.stats!();
    await probe.plugin.close?.();
    await pause(300);
    assert.equal(cached(live.dataDir).length, 1, 'the probe removed nothing');
  } finally {
    timing.sweepDelayMs = delay;
    delete otherCrates.jazz;
  }
});

test('before any list has loaded, a failed load is not fetched again until its backoff ends', async () => {
  const steps = timing.firstLoadBackoffMs;
  timing.firstLoadBackoffMs = [200];
  try {
    const { plugin } = await source(undefined, { crates: 'gone' });
    await assert.rejects(() => plugin.stats!(), /crate 'gone' .*no such crate/);
    await assert.rejects(() => plugin.stats!(), /crate 'gone' .*no such crate/);
    await assert.rejects(() => plugin.song('t1'), /no such crate/);
    assert.equal(crateHits.gone, 1, 'one fetch for three calls inside the backoff');
    await pause(250);
    await assert.rejects(() => plugin.stats!(), /no such crate/);
    assert.equal(crateHits.gone, 2, 'tried again once the backoff ended');

    otherCrates.gone = { ...starter(), id: 'gone' };
    await pause(250);
    assert.equal((await plugin.stats!()).songs, 3, 'a crate published meanwhile loads at the next try');
  } finally {
    timing.firstLoadBackoffMs = steps;
    delete otherCrates.gone;
  }
});

test('a failed refresh is logged once, however many calls were waiting, and the held list plays on', async () => {
  const refresh = timing.refreshMs;
  timing.refreshMs = 0;
  try {
    const { plugin, dataDir, warnings } = await source();
    assert.equal((await plugin.stats!()).songs, 3);
    rmSync(join(dataDir, 'crates'), { recursive: true, force: true });
    const good = crateFile;
    crateFile = undefined;
    try {
      const songs = await Promise.all(Array.from({ length: 6 }, () => plugin.song('t1')));
      assert.ok(songs.every((s) => s?.id === 't1'), 'every caller is answered from the held list');
      await until('the refresh to fail', () => warnings.some((w) => /refresh failed/.test(w)));
      await pause(50);
      assert.equal(warnings.filter((w) => /refresh failed/.test(w)).length, 1);
      const hits = crateHits.starter;
      await plugin.song('t2');
      assert.equal(crateHits.starter, hits, 'no new fetch before the retry wait');
    } finally {
      crateFile = good;
    }
  } finally {
    timing.refreshMs = refresh;
  }
});

test('two crates giving one id to different audio is warned about; the same audio in both is one track', async () => {
  otherCrates.dupe = { schema: 1, id: 'dupe', name: 'Dupe', tracks: [track('t1', 'two.wav'), track('t2', 'two.wav'), track('d1', 'three.wav')] };
  try {
    const { plugin, warnings } = await source(undefined, { crates: 'starter, dupe' });
    assert.equal((await plugin.stats!()).songs, 4);
    const clashes = warnings.filter((w) => /different audio/.test(w));
    assert.equal(clashes.length, 1, clashes.join('\n'));
    assert.match(clashes[0]!, /track id 't1' is in 'starter' and 'dupe' with different audio; playing the one in 'starter'/);
    assert.equal((await plugin.song('t1'))!.size, audio['one.wav']!.length);
  } finally {
    delete otherCrates.dupe;
  }
});

test('a crate file that names another crate is refused', async () => {
  assert.throws(() => parseCrate({ ...starter(), id: 'x' }, `${base}/y.json`, 'y'), /is crate 'x', not 'y'/);
  otherCrates.alias = starter();
  try {
    await assert.rejects(async () => (await source(undefined, { crates: 'alias' })).plugin.stats!(), /is crate 'starter', not 'alias'/);
  } finally {
    delete otherCrates.alias;
  }
});

test('random picks are a fair shuffle: every order of three tracks about as often', async () => {
  const { plugin } = await source();
  const counts = new Map<string, number>();
  const runs = 3000;
  for (let i = 0; i < runs; i++) {
    const order = (await plugin.randomSongs(3, {})).map((s) => s.id).join(',');
    counts.set(order, (counts.get(order) ?? 0) + 1);
  }
  assert.equal(counts.size, 6);
  // Expected 500 each (sd about 20); a sort on a random key gives some orders 1 in 4.
  for (const [order, n] of counts) assert.ok(n > 400 && n < 600, `${order} came ${n} times in ${runs}`);
});

test('an unknown or malformed crate id is an error, never an empty library', async () => {
  await assert.rejects(async () => (await source(undefined, { crates: 'missing' })).plugin.stats!(), /crate 'missing' .*no such crate/);
  await assert.rejects(async () => (await source(undefined, { crates: '../x' })).plugin.stats!(), /not a crate id/);
  await assert.rejects(async () => (await source(undefined, { crates: ' ' })).plugin.stats!(), /no crate chosen/);
});
