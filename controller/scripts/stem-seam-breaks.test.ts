// Nothing goes between a rendered blend's clip and the song it opens (#2799).
// The clip already plays that song's opening, so an instrumental bed or a live
// mic's hold written after it starts the song, stops it, then resumes it.
//
// Pinned here:
//   * no bed for a link, a listener request or a placed drop on a song that
//     arrives through a clip; the same three keep theirs on an ordinary seam;
//   * a live mic takes a clip still in dj_queue back, and the song plays from
//     its top after the break;
//   * once the mixer has taken the clip, the song follows it and the hold goes
//     after the song, with no new clip rendered across the hold;
//   * every song the mixer holds is taken back, so none plays ahead of the
//     hold, or starts partway in with its clip gone;
//   * a song whose clip was taken back is judged by the drain again, and a hold
//     whose song leaves the queue is placed again.
//
// The mixer is faked at its two edges, next.txt and telnet, so the mic cases
// read the order dj_queue ends up in.
//
// Run: npm test -- stem-seam-breaks

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

let djQueue: { rid: string; uri: string }[] = [];
let nextRid = 1;
const load = (uri: string) => { djQueue.push({ rid: String(nextRid++), uri }); };
const mixer = createServer(socket => socket.once('data', (data) => {
  const [verb, arg = ''] = data.toString().trim().split(' ');
  let answer = 'OK';
  if (verb === 'dj_queue.queue') answer = djQueue.map(e => e.rid).join(' ');
  else if (verb === 'request.metadata') answer = djQueue.find(e => e.rid === arg)?.uri ?? '';
  else if (verb === 'dj_queue_remove') {
    const at = djQueue.findIndex(e => e.rid === arg);
    if (at < 0) answer = 'NOT_FOUND';
    else djQueue.splice(at, 1);
  }
  socket.end(`${answer}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));

const root = createTempDir(join(tmpdir(), 'subwave-stem-seam-breaks-'));
process.env.STATE_DIR = root;
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String((mixer.address() as { port: number }).port);

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { getClipUri } = await import('../src/music/subsonic.js');
const { config } = await import('../src/config.js');

const q = queue as any;
q.persist = () => {};
q.persistNow = async () => {};
q.verifyPushResolved = async () => {};
q._bedCatalog = async () => [{ name: 'test-bed', durationSec: 600 }];
q._bedGetPath = async () => '/tmp/test-bed.mp3';
let blendsInto: string[] = [];
q._renderBlend = async (_out: any, incoming: any) => { blendsInto.push(incoming.id); return null; };

const poll = setInterval(() => {
  if (!existsSync(config.liquidsoap.queueFile)) return;
  const contents = readFileSync(config.liquidsoap.queueFile, 'utf8');
  rmSync(config.liquidsoap.queueFile, { force: true });
  load(contents);
}, 5);

const CUE_IN = 24;
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  qid: `q-${id}`,
  track: { id, title: `Song ${id}`, artist: 'Artist', duration: 240 },
  requestedBy: null, sent: false, confirmedInLiquidsoap: false, queuedAt: new Date().toISOString(), ...extra,
}) as any;
const blendInto = (id: string) => ({ clipPath: `/tmp/into-${id}.wav`, clipSec: 20, outCueSec: 200, inCueSec: CUE_IN, incomingTrackId: id });
const throughClip = { stemSeam: true, stemCueInSec: CUE_IN };
const clip = (id: string) => load(getClipUri(row(id).track, `/tmp/into-${id}.wav`, 0.3));
const song = (id: string, cueIn = false) => load(`annotate:subsonic_id="${id}"${cueIn ? `,liq_cue_in="${CUE_IN}"` : ''}:/${id}.mp3`);

// What the mixer holds, in air order: `clip:C`, `C`, `C@24` (cued in), `hold`.
const airOrder = () => djQueue.map(({ uri }) => {
  if (uri.includes('subwave_kind="mic-hold"')) return 'hold';
  if (uri.includes('subwave_kind="bed"')) return 'bed';
  const id = /subsonic_id="([^"]+)"/.exec(uri)?.[1];
  if (uri.includes('subwave_clip="1"')) return `clip:${id}`;
  const cue = /liq_cue_in="([\d.]+)"/.exec(uri)?.[1];
  return cue ? `${id}@${Number(cue)}` : id;
});

const LINK = {
  introScript: 'A long spoken link, with enough words in it that it wants an instrumental bed under it before this incoming song starts for the listeners tonight.',
  introWav: '/tmp/stem-seam-breaks.wav', introKind: 'link', introAired: false,
};

// Song A on air, two minutes to go, cut early for its clip when it has one.
function onAir(blend?: ReturnType<typeof blendInto>) {
  queue.current = {
    ...row('A'), sent: true, startedAt: new Date(Date.now() - 80_000).toISOString(),
    ...(blend ? { stemBlend: blend, cueOutSec: blend.outCueSec } : {}),
  };
}

beforeEach(async () => {
  await settings.load();
  await settings.update({ beds: { enabled: true, thresholdSec: 1, requestIntros: true } } as never);
  djQueue = [];
  blendsInto = [];
  q._micHold = null;
  q._pendingVoice = null;
  queue.senderBusy = false;
  queue.pendingForceDrain = false;
  queue.history = [];
});

after(async () => {
  queue.upcoming = [];
  queue.current = null;
  clearInterval(poll);
  await new Promise<void>(resolve => mixer.close(() => resolve()));
  await removeTempDir(root);
});

for (const [what, extra] of [
  ['a long link', LINK],
  ['a listener request', { ...LINK, introKind: 'dj-speak', requestedBy: 'Ann' }],
  ['a placed voice drop', { drops: [{ id: 'd', wavPath: '/tmp/d.wav', durationSec: 20 }] }],
] as const) {
  test(`${what} takes a bed on an ordinary seam, and none on a song its clip opens`, async () => {
    const written: string[] = [];
    const write = q._writeHandoff;
    q._writeHandoff = async (_file: string, uri: string) => { written.push(uri); return true; };
    try {
      onAir();
      const plain = row('C', extra);
      queue.upcoming = [plain];
      await queue.maybePushBed(plain);
      assert.equal(plain.bedded, true);
      assert.equal(written.length, 1);

      onAir(blendInto('C'));
      const blended = row('C', { ...extra, ...throughClip });
      queue.upcoming = [blended];
      await queue.maybePushBed(blended);
      assert.equal(written.length, 1, 'nothing goes between the clip and its song');
      assert.equal(blended.bedded, undefined);
      assert.equal(blended.bedDelaySec, undefined, 'the running order is not told of a bed');
      assert.equal(blended.introScript, (extra as any).introScript, 'the words still air, over the blend');
    } finally {
      q._writeHandoff = write;
    }
  });
}

let holds = 0;
async function settled() {
  const until = Date.now() + 5000;
  while (queue.senderBusy || queue.upcoming.some(i => !i.sent) || !q._micHold?.pushed || existsSync(config.liquidsoap.queueFile)) {
    assert.ok(Date.now() < until, `the drain settled (${airOrder().join(', ')})`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function armAndDrain() {
  const armed = await queue.armMicHold((++holds).toString(16).padStart(16, '0'), 30);
  assert.equal(armed.ok, true);
  await queue.drainToLiquidsoap(true);
  await settled();
  return armed.ok ? armed.before?.track.id ?? null : null;
}

test('a live mic takes a waiting clip back, and the song plays from its top after the break', async () => {
  onAir(blendInto('C'));
  queue.upcoming = [row('C', throughClip)];
  clip('C');
  assert.equal(await armAndDrain(), 'C');
  assert.deepEqual(airOrder(), ['hold', 'C']);
});

test('the same when the song itself was already sent', async () => {
  onAir(blendInto('C'));
  queue.upcoming = [row('C', { ...throughClip, sent: true })];
  clip('C');
  song('C', true);
  assert.equal(await armAndDrain(), 'C');
  assert.deepEqual(airOrder(), ['hold', 'C']);
});

test('a clip the mixer has taken keeps its song: the hold goes ahead of the one after, with no clip across it', async () => {
  onAir(blendInto('C'));
  queue.upcoming = [row('C', throughClip), row('D')];
  assert.equal(await armAndDrain(), 'D');
  assert.deepEqual(airOrder(), [`C@${CUE_IN}`, 'hold', 'D']);
  assert.deepEqual(blendsInto, [], 'no blend is rendered into the song after the break');
});

test('the same with nothing behind the song: it is sent at once, then the hold', async () => {
  onAir(blendInto('C'));
  queue.upcoming = [row('C', throughClip)];
  assert.equal(await armAndDrain(), null);
  assert.deepEqual(airOrder(), [`C@${CUE_IN}`, 'hold']);
});

test('a sent song whose clip the mixer has taken stays put, ahead of the hold', async () => {
  onAir(blendInto('C'));
  queue.upcoming = [row('C', { ...throughClip, sent: true })];
  song('C', true);
  assert.equal(await armAndDrain(), null);
  assert.deepEqual(airOrder(), [`C@${CUE_IN}`, 'hold']);
});

test('two songs with the mixer both come back, so neither plays ahead of the hold or starts partway in', async () => {
  onAir();
  queue.upcoming = [
    row('C', { sent: true, stemBlend: blendInto('D'), cueOutSec: 200 }),
    row('D', { ...throughClip, sent: true }),
  ];
  song('C');
  clip('D');
  song('D', true);
  assert.equal(await armAndDrain(), 'C');
  assert.deepEqual(airOrder(), ['hold', 'C', 'D']);
});

// Only the named songs are above the length ceiling.
async function withCeilingOver(ids: string[], fn: () => Promise<void>) {
  const real = q.aboveAutomaticCeiling;
  q.aboveAutomaticCeiling = (item: any) => q.droppableAutomatic(item, false) && ids.includes(item.track.id);
  try { await fn(); } finally { q.aboveAutomaticCeiling = real; }
}

for (const sent of [false, true]) {
  test(`a song whose clip came back is judged again, and the hold moves on when it is dropped (song ${sent ? 'sent' : 'not sent'})`, async () => {
    await withCeilingOver(['C'], async () => {
      onAir(blendInto('C'));
      queue.upcoming = [row('C', { ...throughClip, sent, lengthPolicyCommitted: true }), row('D', LINK)];
      clip('C');
      if (sent) song('C', true);
      await armAndDrain();
      assert.deepEqual(airOrder(), ['hold', 'D']);
      assert.equal(queue.micHold()?.before?.track.id, 'D');
      assert.equal(queue.upcoming[0]!.introScript, null, 'the host does not link into the song after the break');
    });
  });
}

test('a hold whose only song is dropped goes to the mixer at once', async () => {
  await withCeilingOver(['C'], async () => {
    onAir(blendInto('C'));
    queue.upcoming = [row('C', { ...throughClip, lengthPolicyCommitted: true })];
    clip('C');
    await armAndDrain();
    assert.deepEqual(airOrder(), ['hold']);
  });
});

test('a hold whose song is removed goes after the one its clip has already opened, with no clip across it', async () => {
  onAir(blendInto('C'));
  const [c, d, e] = [row('C', { ...throughClip, lengthPolicyCommitted: true }), row('D'), row('E')];
  queue.upcoming = [c, d];
  // Held back so the drain that follows the arming does not send C and D first.
  queue.senderBusy = false;
  const drain = queue.drainToLiquidsoap;
  queue.drainToLiquidsoap = async () => {};
  try {
    const armed = await queue.armMicHold((++holds).toString(16).padStart(16, '0'), 30);
    assert.equal(armed.ok && armed.before?.track.id, 'D');
    assert.equal((await queue.removeUpcomingItem(d)).ok, true);
  } finally {
    queue.drainToLiquidsoap = drain;
  }
  await q.resettleMicHold();
  assert.equal(q._micHold.after, c);
  queue.upcoming.push(e);
  await queue.drainToLiquidsoap(true);
  await settled();
  assert.deepEqual(airOrder(), [`C@${CUE_IN}`, 'hold', 'E']);
  assert.ok(!blendsInto.includes('E'), 'no blend is rendered across the hold');
});
