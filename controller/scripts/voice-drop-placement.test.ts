// Voice drops placed in the queue (broadcast/voice-drop.ts, POST /dj/drop
// with `before`): the operator's recording waits before a queued track and
// airs at the change into it, in place of its link (S4,
// getsubwave/subwave-pro#56, the desktop's board V3).
//
// Pinned here:
//   * a drop placed before a row shows on that row in GET /state, and the
//     row's link goes (the host never talks at that change);
//   * it airs when that track starts, as the clip itself (gain 0, verbatim),
//     with the operator's line beside it, and the link does not;
//   * it is tied to the gap: removing its track passes it to the next one,
//     removing the last track deletes it, and a clear deletes it;
//   * a row the queue drops by itself (a push the mixer never resolved) passes
//     its drop on too, rather than losing it (drop-placement-policy.ts);
//   * DELETE /dj/drop/:id takes it out; a row that is gone or airing refuses;
//   * a bed is sized for the drops when the row drains, and a row whose bed is
//     already queued and no longer fits its drops (placed, taken back, passed
//     on) is taken back from the mixer, with every sent row behind it, so the
//     drain sends it again with a bed that fits;
//   * the sweep deletes only an hour-old file no queued track holds.
//
// Driven over HTTP against the real router with the mixer faked, as
// queue-edit.test.ts does. Needs ffmpeg and ffprobe, as the route does.
//
// Run: npm test -- voice-drop-placement

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const mixer = createServer(socket => socket.once('data', () => socket.end('OK\r\nEND\r\n')));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-voice-drop-placement-'));
process.env.STATE_DIR = root;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { queue } = await import('../src/broadcast/queue.js');
const session = await import('../src/broadcast/session.js');
const { PLACED_DIR, sweepPlacedDrops } = await import('../src/broadcast/voice-drop.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: publicRouter } = await import('../src/routes/public.js');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
q.runPickCycle = () => {};
q.handOverToCoast = () => {};
q._considerIdRotationRecovery = async () => {};
const realAirVoice = q._airVoice;
const realTakeBack = q.takeBackForResend;
let takenBack: string[] = [];
let takeBackAnswer = 'ok';
const settings = await import('../src/settings.js');
const { paddedSpeechMs } = await import('../src/broadcast/queue/voice-io.js');
let aired: { wavPath: string; text: string; gainDb: number }[] = [];

const app = express();
app.use(express.json());
app.use(djRouter);
app.use(publicRouter);
const http = await listen(app);

after(async () => {
  q._airVoice = realAirVoice;
  q.takeBackForResend = realTakeBack;
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

const tone = (() => {
  const out = join(root, 'tone.wav');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', out]);
  assert.equal(r.status, 0, r.stderr?.toString());
  return readFileSync(out);
})();

type Row = Record<string, any>;
const row = (id: string, extra: Row = {}): Row => ({
  qid: `q-${id}`,
  track: { id, title: `Song ${id}`, artist: 'Artist', duration: 200 },
  requestedBy: 'studio', operator: true, sent: false, ...extra,
});

async function place(before: string) {
  const form = new FormData();
  form.append('file', new Blob([tone]), 'take.wav');
  form.append('before', before);
  const res = await fetch(`${http.url}/dj/drop`, { method: 'POST', body: form });
  return { status: res.status, body: await res.json() as any };
}

const state = async () => (await (await fetch(`${http.url}/state`)).json()) as any;
const rowOf = async (qid: string) => (await state()).upcoming.find((r: any) => r.qid === qid);
const item = (qid: string) => queue.upcoming.find((i: any) => i.qid === qid) as any;

const context = () => ({
  at: new Date().toISOString(),
  time: { period: 'day', vibe: 'day', mood: 'calm' },
  weather: null, festival: null, dominantMood: 'calm', activeShow: null,
}) as any;

beforeEach(() => {
  aired = [];
  takenBack = [];
  takeBackAnswer = 'ok';
  q.takeBackForResend = async (r: any) => {
    if (takeBackAnswer !== 'ok') return takeBackAnswer;
    takenBack.push(r.qid);
    r.sent = false;
    delete r.bedded;
    delete r.bedVoiceMs;
    return 'ok';
  };
  queue.senderBusy = false;
  queue.current = null;
  queue.upcoming = [
    row('A'),
    row('B', { introScript: 'Here comes B.', introWav: join(root, 'link-b.wav') }),
    row('C', { introScript: 'And now C.' }),
  ] as any;
  writeFileSync(join(root, 'link-b.wav'), 'x');
  q._airVoice = async (_path: string, wavPath: string, text: string, gainDb: number) => {
    aired.push({ wavPath, text, gainDb });
    return { voiceId: 'voice-test', clipMs: 1000, aired: Promise.resolve(Date.now()) };
  };
  session.start(context());
});

test('a drop placed before a row shows on it, and its link goes', async () => {
  const r = await place('q-B');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.placed.before, 'q-B');
  const shown = await rowOf('q-B');
  assert.deepEqual(shown.drops, [{ id: r.body.placed.id, kind: 'drop', durationSec: r.body.placed.durationSec }]);
  assert.equal((await rowOf('q-A')).drops, undefined);
  assert.equal(item('q-B').introScript, null, 'the host does not talk at that change');
  assert.equal(existsSync(join(root, 'link-b.wav')), false, 'the rendered link is deleted');
  assert.ok(item('q-B').drops[0].wavPath.startsWith(PLACED_DIR));
  assert.equal(aired.length, 0, 'nothing airs until the change');
});

test('it airs as that track starts, as the clip itself, with the operator line beside it', async () => {
  await place('q-B');
  const b = item('q-B');
  await queue.airIntro(b, null);
  assert.equal(aired.length, 1, 'the drop, not the link');
  assert.equal(aired[0].wavPath, b.drops[0].wavPath);
  assert.equal(aired[0].gainDb, 0);
  assert.equal(aired[0].text, 'Voice drop (0:01)');
  await new Promise(resolve => setImmediate(resolve));
  const body = await (await fetch(`${http.url}/session`)).json() as any;
  const spoken = body.messages.findIndex((m: any) => m.role === 'segment' && m.text === 'Voice drop (0:01)');
  assert.ok(spoken >= 0);
  assert.equal(body.messages[spoken + 1].meta.action, 'drop');
  // Started once, it can't be placed before or taken back.
  assert.equal((await place('q-B')).status, 409);
  assert.equal((await fetch(`${http.url}/dj/drop/${b.drops[0].id}`, { method: 'DELETE' })).status, 409);
});

test('removing its track passes the drop to the next one; removing the last deletes it', async () => {
  const placed = (await place('q-B')).body.placed;
  const file = item('q-B').drops[0].wavPath;
  assert.equal((await queue.removeUpcomingItem(item('q-B'))).ok, true);
  assert.deepEqual((await rowOf('q-C')).drops.map((d: any) => d.id), [placed.id]);
  assert.equal(item('q-C').introScript, null, 'C gives its change to the drop');

  assert.equal((await queue.removeUpcomingItem(item('q-C'))).ok, true);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(existsSync(file), false, 'no track after it: the drop goes');
});

test('a push the mixer never resolved passes its drop to the next row, not loses it', async () => {
  const placed = (await place('q-B')).body.placed;
  const file = item('q-B').drops[0].wavPath;
  queue.onPushResolveFailed(item('q-B'));
  assert.equal(item('q-B'), undefined);
  assert.deepEqual((await rowOf('q-C')).drops.map((d: any) => d.id), [placed.id]);
  assert.equal(item('q-C').introScript, null, 'C gives its change to the drop');
  assert.ok(existsSync(file), 'the file waits with it');
});

test('a clear deletes the drops on the rows it removes', async () => {
  await place('q-A');
  const file = item('q-A').drops[0].wavPath;
  const r = await fetch(`${http.url}/dj/queue/clear`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectRev: queue.queueRevision() }),
  });
  assert.equal(r.status, 200, await r.text());
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(existsSync(file), false);
});

test('DELETE takes a placed drop out and deletes it; a row that is gone refuses a drop', async () => {
  const placed = (await place('q-C')).body.placed;
  const file = item('q-C').drops[0].wavPath;
  const res = await fetch(`${http.url}/dj/drop/${placed.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal((await rowOf('q-C')).drops, undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(existsSync(file), false);
  const again = await fetch(`${http.url}/dj/drop/${placed.id}`, { method: 'DELETE' });
  assert.equal(again.status, 409);
  assert.equal(((await again.json()) as any).reason, 'not-queued');

  const before = existsSync(PLACED_DIR) ? (await import('node:fs')).readdirSync(PLACED_DIR).length : 0;
  const gone = await place('q-nope');
  assert.equal(gone.status, 409);
  assert.equal(gone.body.reason, 'not-queued');
  assert.equal((await import('node:fs')).readdirSync(PLACED_DIR).length, before, 'nothing left behind');
});

test('the sweep deletes only an hour-old file no queued track holds', async () => {
  mkdirSync(PLACED_DIR, { recursive: true });
  const old = join(PLACED_DIR, 'drop-0000aa.wav');
  const held = join(PLACED_DIR, 'drop-0000bb.wav');
  const fresh = join(PLACED_DIR, 'drop-0000cc.wav');
  const other = join(PLACED_DIR, 'notes.txt');
  for (const f of [old, held, fresh, other]) writeFileSync(f, 'x');
  const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
  for (const f of [old, held, other]) utimesSync(f, twoHoursAgo, twoHoursAgo);
  assert.equal(await sweepPlacedDrops(new Set([held])), 1);
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(held) && existsSync(fresh) && existsSync(other));
});

// A row whose bed is already in the mixer, sized for `voiceMs` of speech.
function bedded(qid: string, voiceMs: number) {
  for (const r of queue.upcoming as any[]) r.sent = true;
  Object.assign(item(qid), { bedded: true, bedVoiceMs: voiceMs });
}

test('a row drained with drops gets a bed sized for them', async () => {
  await settings.update({ beds: { enabled: true } });
  q._bedCatalog = async () => [{ name: 'bed-1', durationSec: 600 }];
  q._bedGetPath = async () => '/beds/bed-1.mp3';
  const writes: string[] = [];
  q._writeHandoff = async (_file: string, uri: string) => { writes.push(uri); return true; };
  try {
    const placed = (await place('q-A')).body.placed;
    const a = item('q-A');
    await q.maybePushBed(a);
    assert.equal(a.bedded, true, 'the drops took a bed');
    assert.equal(a.bedVoiceMs, paddedSpeechMs(Math.round(placed.durationSec * 1000)));
    assert.equal(writes.length, 1);
  } finally {
    await settings.update({ beds: { enabled: false } });
  }
});

test('a drop that outlasts the bed already queued takes the row and those behind it back', async () => {
  bedded('q-B', 1_000);
  const r = await place('q-B');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(takenBack, ['q-C', 'q-B'], 'last first, from the row to the end');
  assert.equal(item('q-B').bedded, undefined);
  assert.equal(item('q-A').sent, true, 'a row ahead stays in the mixer');
});

test('a drop the queued bed holds leaves the mixer alone', async () => {
  bedded('q-B', 60_000);
  assert.equal((await place('q-B')).status, 200);
  assert.deepEqual(takenBack, []);
  assert.equal(item('q-B').bedded, true);
});

test('a bed the mixer has already taken refuses the drop, and nothing changes', async () => {
  bedded('q-B', 1_000);
  takeBackAnswer = 'committed';
  const fs = await import('node:fs');
  const files = existsSync(PLACED_DIR) ? fs.readdirSync(PLACED_DIR).length : 0;
  const r = await place('q-B');
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'airing');
  assert.equal(item('q-B').drops, undefined);
  assert.equal(item('q-B').introScript, 'Here comes B.', 'the link stays');
  assert.equal(fs.readdirSync(PLACED_DIR).length, files, 'nothing left behind');
});

test('taking back the last drop on a bedded row takes the row back, so its bed never airs bare', async () => {
  bedded('q-B', 60_000);
  const placed = (await place('q-B')).body.placed;
  assert.deepEqual(takenBack, []);
  const res = await fetch(`${http.url}/dj/drop/${placed.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.deepEqual(takenBack, ['q-C', 'q-B']);
});

test('drops passed onto a row with a short bed queued take that row back', async () => {
  await place('q-A');
  bedded('q-B', 1_000);
  // A is sent now too; the remove itself goes through the faked mixer.
  item('q-A').sent = false;
  assert.equal((await queue.removeUpcomingItem(item('q-A'))).ok, true);
  for (let i = 0; i < 40 && !takenBack.length; i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(takenBack, ['q-C', 'q-B']);
  assert.equal(item('q-B').drops.length, 1);
});
