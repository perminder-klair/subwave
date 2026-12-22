// One decode shared by everyone waiting for it (util/shared-work.ts), driven
// through the Mixing Desk's waveform route: GET /now-playing/waveform-peaks
// with decode=1, for a track the whole-file pass has not read; and which stored
// readings that route decodes past (#2735). The music server here counts what is
// asked of it and answers when the test says so.
//
// Run: `npm test -- desk-shared-decode`. Needs ffmpeg on PATH for the decodes.
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const RATE = 8000;
const noFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg is not on PATH';

// 2 s of stereo tone.
function wav(): Buffer {
  const pcm = Buffer.alloc(2 * RATE * 4);
  for (let i = 0; i < 4 * RATE; i++) pcm.writeInt16LE(Math.round(Math.sin(i * 0.3) * 16_000), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

// The music server: every stream is held until the test lets it go. Anything
// else the controller asks is refused at once.
const held: ServerResponse[] = [];
const closed: ServerResponse[] = [];
const music = await listen((req, res) => {
  if (!/\/rest\/(stream|download)/.test(req.url ?? '')) { res.writeHead(500).end(); return; }
  held.push(res);
  res.on('close', () => { if (!res.writableEnded) closed.push(res); });
});
const send = (res: ServerResponse) => { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(wav()); };

const stateDir = createTempDir(join(tmpdir(), 'subwave-desk-waveform-'));
Object.assign(process.env, {
  STATE_DIR: stateDir, ADMIN_USER: 'admin', ADMIN_PASS: 'admin-pass',
  NAVIDROME_URL: music.url, NAVIDROME_USER: 'x', NAVIDROME_PASS: 'x',
});

const express = (await import('express')).default;
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const { queue } = await import('../src/broadcast/queue.js');
const { router } = await import('../src/routes/mixing-desk.js');
const { fineLevelsBlob } = await import('../src/music/fine-levels.js');
const { SharedWork } = await import('../src/util/shared-work.js');

await library.load();
const ids = ['on-air', 'shared', 'alone', 'curve', 'levels', 'broken', 'long'];
for (const id of ids) db.upsertTrackMeta(id, { title: id, artist: 'A', album: 'B', duration: 2 });

const app = express();
app.use(router);
const desk = await listen(app);

after(async () => {
  for (const s of [desk.server, music.server]) { s.closeAllConnections(); s.close(); }
  library.shutdown();
  await removeTempDir(stateDir);
});

beforeEach(() => {
  held.length = 0;
  closed.length = 0;
  queue.current = { track: { id: ids[0], title: 'x', artist: 'A' }, sent: true } as never;
  queue.history = [];
  queue.upcoming = ids.slice(1).map(id => ({ track: { id, title: id, artist: 'A' }, sent: false })) as never;
});

const headers = { Authorization: `Basic ${Buffer.from('admin:admin-pass').toString('base64')}` };
async function lane(id: string, leaves?: AbortSignal, query = 'decode=1&') {
  // A held stream would hold the test with it.
  const signal = AbortSignal.any([AbortSignal.timeout(10_000), ...(leaves ? [leaves] : [])]);
  const res = await fetch(`${desk.url}/now-playing/waveform-peaks?${query}id=${id}`, { headers, signal });
  return { status: res.status, body: await res.json() as any };
}
async function until(what: string, ready: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (ready()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`never happened: ${what}`);
}

test('a page that closes leaves the decode to the page still waiting', { skip: noFfmpeg }, async () => {
  const leaving = new AbortController();
  const gone = lane('shared', leaving.signal).catch(() => 'gone');
  await until('the stream is asked for', () => held.length === 1);
  const staying = lane('shared');
  // Its request has to be in before the first one goes.
  await new Promise(resolve => setTimeout(resolve, 100));
  leaving.abort();
  assert.equal(await gone, 'gone');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(closed.length, 0, 'the download goes on');
  send(held[0]!);
  const { status, body } = await staying;
  assert.equal(status, 200);
  assert.deepEqual([body.scale, body.durationSec, body.peaks.length], ['sample-peak', 2, 20]);
  assert.equal(held.length, 1, 'one decode for both');
});

test('nobody left stops the download, and the next page starts afresh', { skip: noFfmpeg }, async () => {
  const leaving = new AbortController();
  const gone = lane('alone', leaving.signal).catch(() => 'gone');
  await until('the stream is asked for', () => held.length === 1);
  leaving.abort();
  await gone;
  await until('the download stops', () => closed.length === 1);
  const again = lane('alone');
  await until('it is asked for again', () => held.length === 2);
  send(held[1]!);
  assert.equal((await again).status, 200);
});

// What the whole-file pass stored: the curve, a point a second, and with
// `levels` the 25 ms levels beside it.
function measured(id: string, sec: number, levels = false) {
  const curve = JSON.stringify({ whole: { startMs: 3000, stepMs: 1000, lufs: Array(sec - 2).fill(-100) } });
  const fine = levels ? fineLevelsBlob({ frameMs: 25, floorDb: -80, levels: new Uint8Array(sec * 40).fill(150) }) : null;
  db.requireDb().prepare('UPDATE tracks SET loudness_curve_json = ?, decoded_duration_ms = ?, fine_levels = ? WHERE id = ?')
    .run(curve, sec * 1000, fine, id);
}

test('a curve alone is decoded past, and only when asked', { skip: noFfmpeg }, async () => {
  measured('curve', 240);
  assert.equal((await lane('curve', undefined, '')).body.scale, 'loudness');
  assert.equal(held.length, 0, 'an ordinary read never decodes');
  const asked = lane('curve');
  await until('the stream is asked for', () => held.length === 1);
  send(held[0]!);
  const { status, body } = await asked;
  assert.deepEqual([status, body.scale, body.peaks.length], [200, 'sample-peak', 20]);
});

test('stored 25 ms levels answer without a decode', async () => {
  measured('levels', 240, true);
  assert.equal((await lane('levels')).body.scale, 'rms');
  assert.equal(held.length, 0);
});

test('a failed decode falls back to the curve', async () => {
  measured('broken', 240);
  const asked = lane('broken');
  await until('the stream is asked for', () => held.length === 1);
  held[0]!.writeHead(500).end();
  const { status, body } = await asked;
  assert.deepEqual([status, body.scale, body.durationSec], [200, 'loudness', 240]);
});

test('a track too long to decode keeps its curve, and nothing is fetched', async () => {
  for (const levels of [false, true]) {
    measured('long', 2400, levels);
    const { status, body } = await lane('long');
    assert.deepEqual([status, body.scale], [200, 'loudness']);
  }
  assert.equal(held.length, 0);
});

test('shared work: a failure reaches everyone and is not kept', async () => {
  const work = new SharedWork<number>();
  const on = new AbortController().signal;
  let runs = 0;
  const fail = async () => { runs += 1; throw new Error('no'); };
  const both = await Promise.allSettled([work.run('k', on, fail), work.run('k', on, fail)]);
  assert.deepEqual(both.map(r => r.status), ['rejected', 'rejected']);
  assert.equal(runs, 1);
  assert.equal(await work.run('k', on, async () => 7), 7);
  await assert.rejects(work.run('k', AbortSignal.abort(new Error('left')), async () => 7), /left/);
});
