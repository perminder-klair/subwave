// The operator's entry ask after a queue edit (#2518; rules in
// broadcast/seam-ask-policy.ts), driven through the real routes and the real
// drain, never by editing the queue array. What regresses here airs an effect
// on a pair nobody pressed it for, or drops one with nothing to say why:
//
//  - An entry ask is for the pair it was pressed on. A move, a Play next or a
//    remove that gives the track another predecessor lapses it, with pair
//    drains on and off: the mixer gets the track without the gesture, the
//    seam read says why (`operatorAskLapsed`), and no drop is recorded (a
//    lapse is not a strip). An order that comes back before the drain brings
//    the ask back; after the drain resent it, it does not.
//  - Removing a SENT row takes the sent rows behind it back (a behaviour
//    change in #2518): before, the row behind stayed in the mixer with the
//    gesture stamped for the track just removed.
//  - A row a queue edit took back after its drain, whose operator entry ask
//    lapsed, takes a fresh entry ask for its new pair (only the entry side),
//    and the drain sends it with that gesture.
//  - The seam read never reports a lapse its `armed` contradicts: a sent row
//    shows the ask it was sent with.
//
// A fake Liquidsoap keeps a real dj_queue, filled from the drain's own
// next.txt handoffs, so "the mixer got it without the sweep" is read off the
// annotation the drain wrote.
//
// Run: npm test -- seam-ask-reorder

import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen, failingMusicServer } from './test-utils/http.js';

// ── a fake Liquidsoap with a dj_queue ───────────────────────────────────────
let djQueue: { rid: string; id: string; uri: string }[] = [];
let nextRid = 1;
let refuseRemove: string | null = null;
const mixer = createServer(socket => socket.once('data', data => {
  const cmd = data.toString().trim();
  let reply = 'OK';
  if (cmd === 'dj_queue.queue') reply = djQueue.map(e => e.rid).join(' ');
  else if (cmd.startsWith('request.metadata ')) {
    const e = djQueue.find(x => x.rid === cmd.split(' ')[1]);
    reply = e ? `subsonic_id="${e.id}"` : '';
  } else if (cmd.startsWith('dj_queue_remove ')) {
    const rid = cmd.split(' ')[1];
    const at = djQueue.findIndex(x => x.rid === rid);
    if (at >= 0 && djQueue[at].id !== refuseRemove) {
      djQueue.splice(at, 1);
      reply = 'OK';
    } else reply = 'NOT_FOUND';
  }
  socket.end(`${reply}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-seam-ask-reorder-'));
process.env.STATE_DIR = root;
process.env.LRCLIB_URL = 'http://127.0.0.1:9';
// It answers every call with an error at once (test-utils/http.ts).
process.env.NAVIDROME_URL = await failingMusicServer();
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const settings = await import('../src/settings.js');
const { TRANSITION_EFFECTS } = await import('../src/settings/vocab.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');
const mode = await import('../src/broadcast/station-mode.js');
const policy = await import('../src/broadcast/seam-ask-policy.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');

// The mixer's 1 s poll, faster: each handoff the drain writes joins dj_queue.
const consumer = setInterval(() => {
  let uri: string;
  try { uri = readFileSync(config.liquidsoap.queueFile, 'utf8').trim(); } catch { return; }
  rmSync(config.liquidsoap.queueFile, { force: true });
  const id = /subsonic_id="([^"]*)"/.exec(uri)?.[1];
  if (id) djQueue.push({ rid: `r${nextRid++}`, id, uri });
}, 10);

const q = queue as any;
q.persist = () => {};
q.runPickCycle = () => {};
q.handOverToCoast = () => {};
q.verifyPushResolved = async () => {};
q._renderBlend = async () => null;

const app = express();
app.use(express.json());
app.use(djRouter);
const http = await listen(app);

after(async () => {
  clearInterval(consumer);
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  await removeTempDir(root);
});

async function seed(pairDrain: boolean) {
  await settings.load();
  await settings.update({
    personas: settings.get().personas.map((p, i) => (i === 0 ? { ...p, djMode: true } : p)),
    maxTrackSeconds: 0,
    transitions: {
      pairDrain, stemBlends: false, pickTimeStems: false,
      effects: Object.fromEntries(TRANSITION_EFFECTS.map(k => [k, true])),
    },
  });
}

type Row = Record<string, any>;
// Operator rows, so every one moves in Auto as well.
const row = (id: string): Row => ({
  qid: `q-${id}`,
  track: { id, title: `Song ${id}`, artist: `Artist ${id}`, duration: 200 },
  requestedBy: 'studio', operator: true, sent: false, queuedAt: new Date().toISOString(),
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${http.url}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}
const rev = () => queue.queueRevision();
const ask = (expectId: string, effect: string | null, side?: string) => call('POST', '/dj/seam/ask', { expectId, effect, side });
const move = (qid: string, to: unknown) => call('POST', '/dj/queue/move', { qid, to, expectRev: rev() });
const remove = (id: string) => call('DELETE', `/dj/queue/${id}?qid=q-${id}&expectRev=${rev()}`);
const seam = async () => (await call('GET', '/dj/seam')).body;
const seamRow = async (id: string) => (await seam()).upcoming.find((u: any) => u.id === id);
const order = () => queue.upcoming.map((i: any) => i.track.id).join('');
const rowOf = (id: string) => queue.upcoming.find((i: any) => i.track.id === id) as any;
/** What the mixer holds for a track: its annotation, or undefined. */
const inMixer = (id: string) => djQueue.find(e => e.id === id)?.uri;
const sweepInMixer = (id: string) => /liq_sweep="true"/.test(inMixer(id) ?? '');

async function drain() {
  // An edit's lock release kicks a drain of its own; let it finish first.
  for (let n = 0; q.senderBusy && n < 200; n++) await new Promise(r => setTimeout(r, 10));
  await queue.drainToLiquidsoap();
  await queue.sentRowsLanded();
}

/** On air X; A and B queued; the operator's sweep asked into B (behind A). */
async function stageAsked(pairDrain: boolean) {
  await seed(pairDrain);
  q.current = { track: { id: 'X', title: 'On air', artist: 'Artist X', duration: 300 }, startedAt: new Date().toISOString() };
  q._mixApplied = new WeakSet();
  q.upcoming = [row('A'), row('B')];
  if (pairDrain) {
    await drain(); // A goes with its pair, B waits for a successor
    assert.equal(rowOf('A').sent, true);
    assert.equal(rowOf('B').sent, false, 'the pair drain holds the tail');
  }
  const r = await ask('B', 'sweep');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.operatorAsk, { entry: 'sweep', entryAfter: 'A' });
  if (pairDrain) q.upcoming.push(row('C')); // queueing behind B hands it over
  await drain();
  assert.equal(rowOf('B').sent, true);
  assert.ok(sweepInMixer('B'), 'the sweep reached the mixer, for A into B');
  assert.equal((await ask('B', 'blend')).body.reason, 'handed-over');
}

beforeEach(async () => {
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  djQueue = [];
  refuseRemove = null;
  q.senderBusy = false;
  q.pickerBusy = false;
  q._recentEffects = [];
});

function assertLapsedAtDrain(id: string, pressedAfter: string) {
  const r = rowOf(id);
  assert.equal(r.sent, true);
  assert.ok(inMixer(id), `${id} is in the mixer again`);
  assert.equal(sweepInMixer(id), false, 'no sweep on a pair the operator did not press it for');
  assert.equal(r.track.sweep, undefined);
  assert.equal(r.track.operatorAsk, undefined);
  assert.deepEqual(r.track.operatorAskLapsed, { side: 'entry', effect: 'sweep', reason: 'predecessor-changed', pressedAfter, drained: true });
  assert.equal(r.track.mixDrops, undefined, 'a lapse is not a strip');
}

for (const pairDrain of [true, false]) {
  const label = pairDrain ? 'pair drains on' : 'pair drains off';

  test(`${label}: a move that puts another track ahead lapses the entry ask`, async () => {
    await stageAsked(pairDrain);
    if (!pairDrain) q.upcoming.push(row('C'));
    await drain();
    const r = await move('q-C', 1);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(order(), 'ACB');
    await drain();
    if (pairDrain) {
      // B is the tail again: back from the mixer, waiting for a successor.
      assert.equal(rowOf('B').sent, false);
      assert.equal(inMixer('B'), undefined);
      const read = await seamRow('B');
      assert.equal(read.operatorAsk, undefined, 'the lapsed ask no longer stands');
      assert.deepEqual(read.operatorAskLapsed, { side: 'entry', effect: 'sweep', reason: 'predecessor-changed', pressedAfter: 'A' });
      assert.equal(read.takesAsk, true);
      assert.equal(read.takesAskSide, 'entry');
      assert.deepEqual(read.mixDrops, []);
      q.upcoming.push(row('D'));
      await drain();
    }
    assertLapsedAtDrain('B', 'A');
    const read = await seamRow('B');
    assert.deepEqual(read.operatorAskLapsed, { side: 'entry', effect: 'sweep', reason: 'predecessor-changed', pressedAfter: 'A', drained: true });
    assert.equal(read.armed.sweep, false);
    assert.equal(read.askedBy, undefined);
  });

  test(`${label}: Play next lapses the entry ask of the track it moves`, async () => {
    await stageAsked(pairDrain);
    if (!pairDrain) q.upcoming.push(row('C'));
    await drain();
    const r = await move('q-B', 'next');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(order(), 'BAC');
    await drain();
    assertLapsedAtDrain('B', 'A');
    assert.ok(inMixer('A'), 'A goes again behind B');
  });

  test(`${label}: removing the sent track ahead takes the row behind back, and lapses its ask`, async () => {
    await stageAsked(pairDrain);
    if (!pairDrain) q.upcoming.push(row('C'));
    await drain();
    const r = await remove('A');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(order(), pairDrain ? 'BC' : 'BC');
    assert.equal(inMixer('A'), undefined);
    await drain();
    assertLapsedAtDrain('B', 'A');
  });

  test(`${label}: a bare remove (no qid) takes the row behind back too`, async () => {
    await stageAsked(pairDrain);
    if (!pairDrain) q.upcoming.push(row('C'));
    await drain();
    const r = await call('DELETE', '/dj/queue/A');
    assert.deepEqual(r.body, { removed: true });
    await drain();
    assertLapsedAtDrain('B', 'A');
  });
}

test('pair drains on: an order that comes back before the drain brings the ask back', async () => {
  await stageAsked(true);
  assert.equal((await move('q-C', 1)).status, 200);
  await drain();
  assert.equal(order(), 'ACB');
  assert.equal(rowOf('B').sent, false);
  assert.equal((await move('q-C', 2)).status, 200);
  await drain();
  assert.equal(order(), 'ABC');
  assert.equal(rowOf('B').sent, true);
  assert.ok(sweepInMixer('B'), 'behind A again: the sweep airs as asked');
  assert.deepEqual(rowOf('B').track.operatorAsk, { entry: 'sweep', entryAfter: 'A' });
  assert.equal(rowOf('B').track.operatorAskLapsed, undefined);
  const read = await seamRow('B');
  assert.deepEqual(read.operatorAsk, { entry: 'sweep', entryAfter: 'A' });
  assert.equal(read.operatorAskLapsed, undefined);
});

test('pair drains off: an order that comes back after the resend does not bring the ask back', async () => {
  await stageAsked(false);
  q.upcoming.push(row('C'));
  await drain();
  assert.equal((await move('q-C', 1)).status, 200);
  await drain();
  assertLapsedAtDrain('B', 'A');
  assert.equal((await move('q-C', 2)).status, 200);
  await drain();
  assert.equal(order(), 'ABC');
  assert.equal(sweepInMixer('B'), false, 'the drain already dropped it: the press is spent');
});

test('a row taken back with its entry ask lapsed takes a fresh entry ask, and airs it', async () => {
  await stageAsked(true);
  assert.equal((await move('q-C', 1)).status, 200);
  await drain();
  assert.equal(rowOf('B').sent, false);

  assert.equal((await ask('B', 'washout')).body.reason, 'handed-over', 'its exit stays the first drain\'s');
  const fresh = await ask('B', 'blend');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.deepEqual(fresh.body.operatorAsk, { entry: 'blend', entryAfter: 'C' });
  let read = await seamRow('B');
  assert.equal(read.operatorAskLapsed, undefined, 'the fresh press answers the lapse');
  assert.equal(read.takesAskSide, 'entry', 'still open on its entry until the drain');
  // Changing its mind is a press like any other.
  assert.equal((await ask('B', 'sweep')).status, 200);

  q.upcoming.push(row('D'));
  await drain();
  const b = rowOf('B');
  assert.equal(b.sent, true);
  assert.ok(sweepInMixer('B'), 'the fresh ask airs, for C into B');
  assert.equal(b.track.blend, undefined);
  assert.equal(b.track.askReopened, undefined);
  assert.deepEqual(b.track.operatorAsk, { entry: 'sweep', entryAfter: 'C' });
  assert.equal((await ask('B', 'blend')).body.reason, 'handed-over', 'sent again: closed again');
  read = await seamRow('B');
  assert.equal(read.armed.sweep, true);
  assert.deepEqual(read.askedBy, { entry: 'operator' });
  assert.equal(read.takesAsk, undefined);
});

test('a fresh entry ask cleared on a reopened row airs a plain crossfade', async () => {
  await stageAsked(true);
  assert.equal((await move('q-C', 1)).status, 200);
  await drain();
  assert.equal((await ask('B', 'blend')).status, 200);
  assert.equal((await ask('B', null)).status, 200);
  q.upcoming.push(row('D'));
  await drain();
  assert.ok(inMixer('B'));
  assert.equal(sweepInMixer('B'), false);
  assert.doesNotMatch(inMixer('B')!, /liq_blend|liq_sweep|liq_chop|liq_dissolve/);
});

test('a row the mixer will not give back keeps its stamps, and the read shows the ask it was sent with', async () => {
  await stageAsked(true);
  refuseRemove = 'B';
  const r = await remove('A');
  assert.equal(r.status, 200);
  assert.equal(rowOf('B').sent, true, 'the mixer kept it');
  assert.ok(sweepInMixer('B'));
  const read = await seamRow('B');
  assert.equal(read.armed.sweep, true);
  assert.deepEqual(read.operatorAsk, { entry: 'sweep', entryAfter: 'A' }, 'not a lapse its armed sweep contradicts');
  assert.equal(read.operatorAskLapsed, undefined);
  assert.deepEqual(read.askedBy, { entry: 'operator' });
});

test('the policy: who may take a fresh entry ask, and the lapse the read shows', () => {
  const ask = { entry: 'sweep' as const, entryAfter: 'A' };
  const base = { sent: false, handedOver: true, ask, prevId: 'C', reopened: false };
  assert.equal(policy.entryReopened(base), true, 'taken back, its ask lapsed');
  assert.equal(policy.entryReopened({ ...base, sent: true }), false, 'still in the mixer');
  assert.equal(policy.entryReopened({ ...base, handedOver: false }), false, 'open anyway: not a reopening');
  assert.equal(policy.entryReopened({ ...base, prevId: 'A' }), false, 'its ask still stands');
  assert.equal(policy.entryReopened({ ...base, prevId: 'A', reopened: true }), true, 'a fresh press keeps it open');
  assert.equal(policy.entryReopened({ ...base, ask: { exit: 'loop' as const } }), false, 'an exit ask never lapses');
  assert.deepEqual(policy.pendingLapse(ask, 'C'), { side: 'entry', effect: 'sweep', reason: 'predecessor-changed', pressedAfter: 'A' });
  assert.equal(policy.pendingLapse(ask, 'A'), null);
  assert.equal(policy.pendingLapse({ entry: 'sweep' }, 'C'), null, 'an ask from before entryAfter never lapses');

  // The overlay on a reopened row writes the entry side from the ask.
  const track: any = { id: 'B', sweep: true, chopPeriod: 0.4, washout: true, djGestures: {}, askReopened: true, operatorAsk: { entry: 'blend', entryAfter: 'C' } };
  policy.overlayOperatorAsk(track, 'C');
  assert.equal(track.sweep, undefined);
  assert.equal(track.chopPeriod, undefined);
  assert.equal(track.blend, true);
  assert.equal(track.washout, true, 'the exit side is the first drain\'s');
  assert.equal(track.askReopened, undefined);
});
