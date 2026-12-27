// A skip pressed while a rendered blend waits behind the track on air.
//
// The clip opens with the outgoing track's own last bars, so a skip that
// leaves it in dj_queue lands there: the song the operator ended jumps ahead
// and plays on until the blend is over. Heard on a live station, with the next
// track still held behind the render of the mix AFTER it, so the skip also
// waited out its whole 20 s first.
//
// Pinned here:
//   * the clip comes back, in one part or two, and the next track plays from
//     its top, whether or not it was sent already with its cue-in;
//   * the rows behind it keep their order;
//   * a clip the mixer has already taken for air stays, with its track's cue-in;
//   * a mixer that will not give a row back leaves the blend whole;
//   * a drain busy with the next track's own mix, or its link, gives that up at
//     once, and the late render's files go;
//   * outside a skip nothing is given up.
//
// The mixer is faked at its two edges, next.txt and telnet.
//
// Run: npm test -- skip-stem-blend

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

let djQueue: { rid: string; uri: string }[] = [];
let nextRid = 1;
let keeps: string | null = null; // a track the mixer refuses to give back
const load = (uri: string) => { djQueue.push({ rid: String(nextRid++), uri }); };
const mixer = createServer(socket => socket.once('data', (data) => {
  const [verb, arg = ''] = data.toString().trim().split(' ');
  let answer = 'OK';
  if (verb === 'dj_queue.queue') answer = djQueue.map(e => e.rid).join(' ');
  else if (verb === 'dj_queue_status') answer = djQueue.length ? 'ready' : 'empty';
  else if (verb === 'request.metadata') answer = djQueue.find(e => e.rid === arg)?.uri ?? '';
  else if (verb === 'dj_queue_remove') {
    const at = djQueue.findIndex(e => e.rid === arg);
    if (at < 0 || (keeps && djQueue[at]!.uri.includes(`/${keeps}.mp3`))) answer = 'NOT_FOUND';
    else djQueue.splice(at, 1);
  }
  socket.end(`${answer}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));

const root = createTempDir(join(tmpdir(), 'subwave-skip-stem-blend-'));
process.env.STATE_DIR = root;
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String((mixer.address() as { port: number }).port);
process.env.LRCLIB_URL = 'http://127.0.0.1:9';
process.env.NAVIDROME_URL = 'http://127.0.0.1:9';

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { getClipUri } = await import('../src/music/subsonic.js');
const { config } = await import('../src/config.js');

const q = queue as any;
q.persist = () => {};
q.persistNow = async () => {};
q.verifyPushResolved = async () => {};
q._stemBlendSuits = () => true;

const poll = setInterval(() => {
  if (!existsSync(config.liquidsoap.queueFile)) return;
  const contents = readFileSync(config.liquidsoap.queueFile, 'utf8');
  rmSync(config.liquidsoap.queueFile, { force: true });
  load(contents);
}, 5);

const CUE_IN = 24;
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  qid: `q-${id}`,
  track: { id, title: `Song ${id}`, artist: `Artist ${id}`, duration: 240 },
  requestedBy: null, sent: false, confirmedInLiquidsoap: false, queuedAt: new Date().toISOString(), ...extra,
}) as any;
const blendInto = (id: string, extra = {}) =>
  ({ clipPath: `/tmp/into-${id}.wav`, clipSec: 20, outCueSec: 200, inCueSec: CUE_IN, incomingTrackId: id, ...extra });
const throughClip = { stemSeam: true, stemCueInSec: CUE_IN };
const clip = (id: string) => load(getClipUri(row(id).track, `/tmp/into-${id}.wav`, 0.3));
const song = (id: string, cueIn = false) => load(`annotate:subsonic_id="${id}"${cueIn ? `,liq_cue_in="${CUE_IN}"` : ''}:/${id}.mp3`);

// What the mixer holds, in air order: `clip:C`, `C`, `C@24` (cued in).
const airOrder = () => djQueue.map(({ uri }) => {
  const id = /subsonic_id="([^"]+)"/.exec(uri)?.[1];
  if (uri.includes('subwave_clip="1"')) return `clip:${id}`;
  const cue = /liq_cue_in="([\d.]+)"/.exec(uri)?.[1];
  return cue ? `${id}@${Number(cue)}` : id;
});

let booth: string[] = [];
const log = q.log.bind(queue);
q.log = (kind: string, text: string, meta?: unknown) => { booth.push(text); return log(kind, text, meta); };

beforeEach(async () => {
  await settings.load();
  await settings.update({
    personas: settings.get().personas.map(p => ({ ...p, djMode: true })),
    transitions: { pairDrain: true },
  } as never);
  djQueue = [];
  keeps = null;
  booth = [];
  q._renderBlend = async () => null;
  q._micHold = null;
  q._pendingVoice = null;
  queue.senderBusy = false;
  queue.pendingForceDrain = false;
  queue.history = [];
  // Song A on air, two minutes to go, cut early for its clip into C.
  queue.current = {
    ...row('A'), sent: true, startedAt: new Date(Date.now() - 80_000).toISOString(),
    stemBlend: blendInto('C'), cueOutSec: 200,
  };
});

after(async () => {
  queue.upcoming = [];
  queue.current = null;
  clearInterval(poll);
  await new Promise<void>(resolve => mixer.close(() => resolve()));
  await removeTempDir(root);
});

async function until(check: () => boolean, what: string) {
  const limit = Date.now() + 5000;
  while (!check()) {
    assert.ok(Date.now() < limit, `${what} (${airOrder().join(', ')})\n${booth.join('\n')}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
const settled = () => until(() =>
  !queue.senderBusy && queue.upcoming.every(i => i.sent) && !existsSync(config.liquidsoap.queueFile), 'the drain settled');

async function skipReady() {
  const prep = await queue.commitBeforeSkip();
  await settled();
  assert.equal(q._skipBy, null, 'the skip leaves no mark behind');
  return prep;
}

for (const sent of [false, true]) {
  test(`the waiting clip comes back and the next song plays from its top (song ${sent ? 'sent' : 'held'})`, async () => {
    queue.upcoming = [row('C', { ...throughClip, sent })];
    clip('C');
    if (sent) song('C', true);
    assert.equal((await skipReady()).committed, true);
    assert.deepEqual(airOrder(), ['C']);
    assert.equal(queue.upcoming[0]!.stemSeam, undefined);
    assert.equal(queue.current!.stemBlend, undefined, 'the song on air no longer leaves through a blend');
  });
}

test('a blend in two parts comes back whole', async () => {
  queue.current!.stemBlend = blendInto('C', { leadPath: '/tmp/lead.wav', entryPath: '/tmp/entry.wav' }) as any;
  queue.upcoming = [row('C', throughClip)];
  load(getClipUri(row('A').track, '/tmp/lead.wav', 0.3, 'C'));
  load(getClipUri(row('C').track, '/tmp/entry.wav', 0.3));
  await skipReady();
  assert.deepEqual(airOrder(), ['C']);
});

test('songs behind the next one keep their order', async () => {
  queue.upcoming = [
    row('C', { ...throughClip, sent: true, stemBlend: blendInto('D'), cueOutSec: 200 }),
    row('D', { ...throughClip, sent: true }),
  ];
  clip('C');
  song('C', true);
  clip('D');
  song('D', true);
  await skipReady();
  assert.deepEqual(airOrder(), ['C', 'D']);
});

test('a clip the mixer has taken for air stays, and so does its song\'s cue-in', async () => {
  queue.upcoming = [row('C', { ...throughClip, sent: true })];
  song('C', true);
  await skipReady();
  assert.deepEqual(airOrder(), [`C@${CUE_IN}`]);
  assert.ok(queue.current!.stemBlend);
});

test('a song the mixer will not give back keeps its clip', async () => {
  queue.upcoming = [row('C', { ...throughClip, sent: true })];
  clip('C');
  song('C', true);
  keeps = 'C';
  await skipReady();
  assert.deepEqual(airOrder(), ['clip:C', `C@${CUE_IN}`]);
  assert.ok(booth.some(line => line.includes('stays in the mixer')), booth.join('\n'));
});

// The live case: C held while the mix out of it renders.
test('a skip does not wait for the next song\'s own mix, and the late render\'s files go', async () => {
  let land: (blend: object) => void = () => {};
  let asked = false;
  q._renderBlend = () => new Promise(resolve => { asked = true; land = resolve; });
  queue.upcoming = [row('C', throughClip), row('D')];
  clip('C');
  void queue.drainToLiquidsoap();
  await until(() => asked, 'the render to start');

  const started = Date.now();
  const prep = await queue.commitBeforeSkip();
  assert.equal(prep.committed, true);
  assert.ok(Date.now() - started < 5000, `ready in ${Date.now() - started} ms`);
  assert.equal(airOrder()[0], 'C');
  assert.ok(!airOrder().some(entry => entry?.startsWith('clip:')), airOrder().join(', '));

  const late = join(root, 'late.wav');
  writeFileSync(late, 'RIFF');
  land({ clipPath: late, clipSec: 20, outCueSec: 200, inCueSec: CUE_IN });
  await until(() => !existsSync(late), 'the late render to be removed');
  await settled();
  assert.deepEqual(airOrder(), ['C', 'D']);
});

test('a skip does not wait for a slow link either', async () => {
  let asked = false;
  let finish: () => void = () => {};
  const start = q.startIntroRender;
  q.startIntroRender = () => new Promise(resolve => { asked = true; finish = () => resolve({ status: 'failed' }); });
  try {
    queue.upcoming = [row('C', { ...throughClip, introScript: 'Here is the next one.', introKind: 'link', introAired: false })];
    clip('C');
    void queue.drainToLiquidsoap(true);
    await until(() => asked, 'the link to start rendering');
    const started = Date.now();
    assert.equal((await skipReady()).committed, true);
    assert.ok(Date.now() - started < 8000, `ready in ${Date.now() - started} ms`);
    assert.deepEqual(airOrder(), ['C']);
  } finally {
    finish();
    q.startIntroRender = start;
  }
});

test('with no skip the drain waits for the mix and sends it', async () => {
  queue.current!.stemBlend = undefined;
  q._renderBlend = async () => {
    await new Promise(resolve => setTimeout(resolve, 700)); // past one poll of the wait
    return { clipPath: '/tmp/into-D.wav', clipSec: 20, outCueSec: 200, inCueSec: CUE_IN };
  };
  queue.upcoming = [row('C'), row('D')];
  void queue.drainToLiquidsoap();
  await until(() => airOrder().length === 2, 'the song and its clip');
  assert.deepEqual(airOrder(), ['C', 'clip:D']);
});
