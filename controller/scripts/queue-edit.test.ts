// Queue editing (S2, subwave-pro#26; broadcast/queue-edit-policy.ts). What
// regresses here does so on air, silently:
//
//  - Every edit names the revision it read; a stale one moves nothing and
//    answers 409 `queue-changed` with the order now.
//  - Rows the mixer already holds are taken back, last first, and marked for
//    the drain to send again in the new order, with their old seam stamps
//    gone. Rows before the first change stay where they are, in the mixer.
//  - The one row that has left the mixer's queue cannot move, and nothing goes
//    ahead of it: Play next lands second and says so; up into it refuses.
//  - A row the mixer will not give back mid-move leaves the order as it was.
//    Only the row the mixer takes next is `committed`; one behind it is
//    `mixer-busy` (seen live: rows four places down refused as committed).
//  - A row handed over but not yet picked up by the mixer's 1 s poll is
//    waited for, never read as gone.
//  - In Auto the AI's own picks keep their places; in Manual any row moves.
//  - Clear upcoming takes every row it can; the committed head stays, and in
//    Auto so do listener requests.
//  - A remove can name its row (`qid`) and its revision; a bare one is as before.
//  - /state carries the revision and each row's id, and `locked` on a row no
//    edit can touch.
//
// Driven over HTTP against the real dj router, with a fake Liquidsoap that
// keeps a real dj_queue, so "taken back" means a dj_queue_remove reached it.
//
// Run: npm test -- queue-edit

import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

// ── a fake Liquidsoap with a dj_queue ───────────────────────────────────────
let djQueue: { rid: string; id: string }[] = [];
const removes: string[] = [];
const removedRids: string[] = [];
let refuseRemove: string | null = null;
// Runs on every command before the mixer answers: the station living on while
// an edit awaits the mixer (a pick lands, a track starts).
let onCommand: ((cmd: string) => void) | null = null;
const mixer = createServer(socket => socket.once('data', data => {
  const cmd = data.toString().trim();
  onCommand?.(cmd);
  let reply = '';
  if (cmd === 'dj_queue.queue') reply = djQueue.map(e => e.rid).join(' ');
  else if (cmd.startsWith('request.metadata ')) {
    const e = djQueue.find(x => x.rid === cmd.split(' ')[1]);
    reply = e ? `subsonic_id="${e.id}"` : '';
  } else if (cmd.startsWith('dj_queue_remove ')) {
    const rid = cmd.split(' ')[1];
    const at = djQueue.findIndex(x => x.rid === rid);
    if (at >= 0 && djQueue[at].id !== refuseRemove) {
      removes.push(djQueue[at].id);
      removedRids.push(rid);
      djQueue.splice(at, 1);
      reply = 'OK';
    } else reply = 'NOT_FOUND';
  } else reply = 'OK';
  socket.end(`${reply}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-queue-edit-'));
process.env.STATE_DIR = root;
// requireAdmin is a no-op with these unset, so the router mounts bare.
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');
const { writeHandoff } = await import('../src/broadcast/queue/voice-io.js');
const session = await import('../src/broadcast/session.js');
const mode = await import('../src/broadcast/station-mode.js');
const policy = await import('../src/broadcast/queue-edit-policy.js');
const { publicQueueState } = await import('../src/util/public-feed.js');
const { queueBlockSchema } = await import('../src/schemas/dj.js');
const { planBlock, blockLabel } = await import('../src/broadcast/block-queue.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');

const q = queue as any;
q.persist = () => {};
let drains = 0;
q.drainToLiquidsoap = async () => { drains++; };
q.runPickCycle = () => {};
q.handOverToCoast = () => {};

const app = express();
app.use(express.json());
app.use(djRouter);
const http = await listen(app);

after(async () => {
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await removeTempDir(root);
});

type Row = Record<string, any>;
const row = (id: string, extra: Row = {}): Row => ({
  qid: `q-${id}`,
  track: { id, title: `Song ${id}`, artist: 'Artist', duration: 200, crossSec: 4 },
  requestedBy: 'studio', operator: true, sent: false, ...extra,
});
const sent = (id: string, extra: Row = {}) => row(id, { sent: true, cueInSec: 1, cueOutSec: 190, resolveProbeId: `p-${id}`, ...extra });
const aiPick = (id: string, extra: Row = {}) => row(id, { requestedBy: null, operator: false, aiPicked: true, ...extra });
const request = (id: string, extra: Row = {}) => row(id, { requestedBy: 'Jas', operator: false, ...extra });

/** Rows in the queue, and the sent ones in the fake dj_queue (committed: not). */
function stage(rows: Row[], { committed = [] as string[] } = {}) {
  queue.upcoming = rows as any;
  // A rid per row, so a track queued twice has two. `committed` names rows by
  // qid when a track is queued twice, else by track id.
  djQueue = rows
    .filter(r => r.sent && !committed.includes(r.track.id) && !committed.includes(r.qid))
    .map(r => ({ rid: `r-${r.qid}`, id: r.track.id }));
}
const order = () => queue.upcoming.map(i => i.track.id).join('');
const rev = () => queue.queueRevision();

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${http.url}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}
const move = (qid: string, to: unknown, expectRev = rev()) => call('POST', '/dj/queue/move', { qid, to, expectRev });

beforeEach(async () => {
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  removes.length = 0;
  removedRids.length = 0;
  refuseRemove = null;
  onCommand = null;
  drains = 0;
  queue.senderBusy = false;
  queue.pickerBusy = false;
  queue.current = null;
  stage([]);
});

// ── the policy, pure ─────────────────────────────────────────────────────────

test('the revision follows the order and nothing else', () => {
  assert.equal(policy.queueRevision(['a', 'b']), policy.queueRevision(['a', 'b']));
  assert.notEqual(policy.queueRevision(['a', 'b']), policy.queueRevision(['b', 'a']));
  assert.notEqual(policy.queueRevision(['a', 'b']), policy.queueRevision(['a']));
});

test('a move plan: next, up, down, an index, and the committed head', () => {
  const order = ['a', 'b', 'c', 'd'];
  const plan = (qid: string, to: any, committedQid: string | null = null) => policy.planMove({ order, qid, to, committedQid });
  assert.deepEqual(plan('d', 'next'), { ok: true, order: ['d', 'a', 'b', 'c'], landedAfterCommitted: false, changed: true });
  assert.deepEqual(plan('c', 'up'), { ok: true, order: ['a', 'c', 'b', 'd'], landedAfterCommitted: false, changed: true });
  assert.deepEqual(plan('b', 'down'), { ok: true, order: ['a', 'c', 'b', 'd'], landedAfterCommitted: false, changed: true });
  assert.deepEqual(plan('a', 2), { ok: true, order: ['b', 'c', 'a', 'd'], landedAfterCommitted: false, changed: true });
  assert.deepEqual(plan('a', 'next'), { ok: true, order, landedAfterCommitted: false, changed: false });
  assert.deepEqual(plan('a', 'up'), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(plan('d', 'down'), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(plan('d', 4), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(plan('x', 'next'), { ok: false, reason: 'not-queued' });
  // 'a' has left the mixer's queue on its way to air.
  assert.deepEqual(plan('d', 'next', 'a'), { ok: true, order: ['a', 'd', 'b', 'c'], landedAfterCommitted: true, changed: true });
  assert.deepEqual(plan('b', 'up', 'a'), { ok: false, reason: 'committed' });
  assert.deepEqual(plan('c', 0, 'a'), { ok: false, reason: 'committed' });
  assert.deepEqual(plan('a', 'down', 'a'), { ok: false, reason: 'committed' });
});

test('who may move what', () => {
  assert.equal(policy.moveRefusal('auto', aiPick('a') as any), 'ai-pick');
  assert.equal(policy.moveRefusal('manual', aiPick('a') as any), null);
  assert.equal(policy.moveRefusal('auto', row('a') as any), null, 'the operator\'s own row');
  assert.equal(policy.moveRefusal('auto', request('a') as any), null, 'a listener request');
  assert.equal(policy.moveRefusal('auto', aiPick('a', { steer: 'k' }) as any), null, 'a steer\'s opening track');
  const rows = [row('a'), request('b'), aiPick('c')].map(r => ({ ...r, qid: r.qid }));
  assert.deepEqual(policy.planClear('auto', rows as any), { remove: ['q-a', 'q-c'], keep: [{ qid: 'q-b', reason: 'listener-request' }] });
  assert.deepEqual(policy.planClear('manual', rows as any), { remove: ['q-a', 'q-b', 'q-c'], keep: [] });
});

// ── the station ─────────────────────────────────────────────────────────────

test('/state carries the revision and each row\'s id', () => {
  stage([row('A'), row('B')]);
  const snap = publicQueueState(queue.snapshot() as any) as any;
  assert.equal(snap.queueRev, rev());
  assert.deepEqual(snap.upcoming.map((u: any) => u.qid), ['q-A', 'q-B']);
  // A row recovered from an older queue.json gets an id on first read, and keeps it.
  const old = row('C');
  delete old.qid;
  queue.upcoming.push(old as any);
  const first = queue.qidOf(old as any);
  assert.ok(first);
  assert.equal(queue.qidOf(old as any), first);
});

test('Play next takes the sent rows back, last first, and the drain sends them in the new order', async () => {
  stage([sent('A'), sent('B'), sent('C'), row('D')]);
  const before = rev();
  const r = await move('q-D', 'next', before);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.moved, true);
  assert.equal(r.body.landedAfterCommitted, false);
  assert.equal(order(), 'DABC');
  assert.deepEqual(removes, ['C', 'B', 'A'], 'taken back from the end');
  assert.deepEqual(djQueue, []);
  for (const item of queue.upcoming) assert.equal(item.sent, false);
  // The rows taken back lose what the drain stamped for their old neighbours;
  // D was never sent and keeps its own.
  for (const item of queue.upcoming.filter(i => i.track.id !== 'D')) {
    assert.equal(item.cueInSec, undefined, 'old cue stamps gone');
    assert.equal(item.resolveProbeId, undefined, 'its old probe stands down');
    assert.equal(item.track.crossSec, undefined, 'the pair blend is sized again');
  }
  assert.equal(queue.upcoming[0].track.crossSec, 4);
  assert.ok(drains >= 1, 'the drain runs');
  assert.notEqual(r.body.queueRev, before);
  assert.equal(r.body.queueRev, rev());
  assert.deepEqual(r.body.upcoming.map((u: any) => u.qid), ['q-D', 'q-A', 'q-B', 'q-C']);
});

test('rows ahead of the first change stay in the mixer', async () => {
  stage([sent('A'), sent('B'), row('C'), row('D')]);
  const r = await move('q-D', 'up');
  assert.equal(r.status, 200);
  assert.equal(order(), 'ABDC');
  assert.deepEqual(removes, [], 'nothing sent moved, so nothing taken back');
  assert.equal(queue.upcoming[0].sent, true);
});

test('the committed head: Play next lands second, nothing goes ahead of it', async () => {
  stage([sent('A'), sent('B'), row('C')], { committed: ['A'] });
  const r = await move('q-C', 'next');
  assert.equal(r.status, 200);
  assert.equal(r.body.landedAfterCommitted, true);
  assert.equal(order(), 'ACB');
  assert.equal(queue.upcoming[0].sent, true, 'the committed row is untouched');

  const up = await move('q-C', 'up');
  assert.equal(up.status, 409);
  assert.equal(up.body.reason, 'committed');
  assert.equal(order(), 'ACB');

  const self = await move('q-A', 'down');
  assert.equal(self.body.reason, 'committed');
});

test('a stale revision moves nothing and answers with the order now', async () => {
  stage([sent('A'), row('B'), row('C')]);
  const stale = rev();
  queue.upcoming.push(row('D') as any); // a pick landed after the console read
  const r = await move('q-C', 'next', stale);
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'queue-changed');
  assert.equal(r.body.queueRev, rev());
  assert.deepEqual(r.body.upcoming.map((u: any) => u.qid), ['q-A', 'q-B', 'q-C', 'q-D']);
  assert.equal(order(), 'ABCD');
  assert.deepEqual(removes, []);
});

test('a row the mixer will not give back mid-move leaves the order as it was', async () => {
  stage([sent('A'), sent('B'), sent('C'), row('D')]);
  refuseRemove = 'A';
  const r = await move('q-D', 'next');
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'committed');
  assert.equal(order(), 'ABCD', 'nothing moved');
  // B and C came back and are sent again, in the old order.
  assert.deepEqual(removes, ['C', 'B']);
  assert.deepEqual(queue.upcoming.map(i => !!i.sent), [true, false, false, false]);
});

test('a row behind the mixer\'s next one is never committed: it is mixer-busy', async () => {
  // B is sent but the mixer cannot find it just now; A, ahead of it, is still
  // queued, so B cannot have left for air.
  stage([sent('A'), sent('B'), sent('C'), row('D')], { committed: ['B'] });
  const r = await move('q-D', 'next');
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.equal(r.body.reason, 'mixer-busy');
  assert.equal(order(), 'ABCD', 'nothing moved');
  assert.deepEqual(removes, ['C'], 'C came back and is sent again, in the old order');

  const del = await call('DELETE', `/dj/queue/B?qid=q-B&expectRev=${rev()}`);
  assert.equal(del.status, 503);
  assert.equal(del.body.reason, 'mixer-busy');

  const clear = await call('POST', '/dj/queue/clear', { expectRev: rev() });
  assert.deepEqual(clear.body.kept.map((k: any) => [k.qid, k.reason]), [['q-B', 'mixer-refused']]);
});

test('a row handed over but not yet picked up by the mixer is waited for, not read as gone', async () => {
  // The drain marks C sent as it writes next.txt; the mixer reads that file on
  // a 1 s poll. An edit taking the sender lock in between used to find C
  // missing and answer `committed` for a row three places down.
  stage([sent('A'), sent('B'), sent('C'), row('D')], { committed: ['C'] });
  rmSync(config.liquidsoap.queueFile, { force: true });
  await writeHandoff(config.liquidsoap.queueFile, 'annotate:subsonic_id="C":/music/c.mp3', { maxWaitMs: 5000 });
  setTimeout(() => {                                       // the mixer's poll
    rmSync(config.liquidsoap.queueFile, { force: true });
    djQueue.push({ rid: 'r-q-C', id: 'C' });
  }, 400);
  const r = await move('q-D', 'next');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(order(), 'DABC');
  assert.deepEqual(removes, ['C', 'B', 'A']);
  assert.equal(existsSync(config.liquidsoap.queueFile), false);
});

test('a row that becomes the mixer\'s next one during the handoff wait is committed, not mixer-busy', async () => {
  // B sits behind A and has left dj_queue. While the edit waits for the mixer
  // to pick up next.txt, A starts: B is now the row the mixer takes next.
  const holdHandoffWhileAStarts = async () => {
    rmSync(config.liquidsoap.queueFile, { force: true });
    await writeHandoff(config.liquidsoap.queueFile, 'annotate:subsonic_id="X":/music/x.mp3', { maxWaitMs: 5000 });
    setTimeout(() => {                                     // the mixer's poll, then A on air
      rmSync(config.liquidsoap.queueFile, { force: true });
      queue.upcoming = queue.upcoming.filter(i => i.track?.id !== 'A');
      djQueue = djQueue.filter(r => r.id !== 'A');
    }, 300);
  };

  stage([sent('A'), sent('B'), row('C')], { committed: ['B'] });
  await holdHandoffWhileAStarts();
  const del = await call('DELETE', `/dj/queue/B?qid=q-B&expectRev=${rev()}`);
  assert.equal(del.status, 409, JSON.stringify(del.body));
  assert.equal(del.body.reason, 'committed');
  assert.equal(order(), 'BC', 'B stays and plays');

  stage([sent('A'), sent('B')], { committed: ['B'] });
  await holdHandoffWhileAStarts();
  const clear = await call('POST', '/dj/queue/clear', { expectRev: rev() });
  assert.equal(clear.status, 200, JSON.stringify(clear.body));
  assert.deepEqual(clear.body.kept.find((k: { qid: string }) => k.qid === 'q-B')?.reason, 'committed');
});

test('/state marks a row no edit can touch as locked', () => {
  stage([sent('A', { pauseDelaySec: 12 }), row('B')]);
  const snap = publicQueueState(queue.snapshot() as any) as any;
  assert.deepEqual(snap.upcoming.map((u: any) => u.locked), [true, undefined]);
});

test('a pause-and-talk break ahead of a row keeps it in place', async () => {
  stage([sent('A', { pauseDelaySec: 12 }), row('B')]);
  const r = await move('q-B', 'next');
  assert.equal(r.body.reason, 'break-armed');
  assert.equal(order(), 'AB');
});

test('in Auto the AI\'s picks keep their places; in Manual the desk is the operator\'s', async () => {
  stage([aiPick('A'), row('B'), aiPick('C')]);
  const refused = await move('q-C', 'next');
  assert.equal(refused.status, 403);
  assert.equal(refused.body.reason, 'ai-pick');
  // The operator's row may pass the AI's.
  assert.equal((await move('q-B', 'next')).status, 200);
  assert.equal(order(), 'BAC');

  await mode.setStationMode('manual', { reason: 'operator' });
  assert.equal((await move('q-C', 'next')).status, 200);
  assert.equal(order(), 'CBA');
});

test('Clear upcoming: the committed head plays, requests stay in Auto, the rest goes', async () => {
  stage([sent('A'), sent('B'), request('C'), aiPick('D'), row('E')], { committed: ['A'] });
  const r = await call('POST', '/dj/queue/clear', { expectRev: rev() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.removed, 3);
  assert.deepEqual(r.body.kept.map((k: any) => [k.qid, k.reason]).sort(), [['q-A', 'committed'], ['q-C', 'listener-request']]);
  assert.equal(order(), 'AC');
  assert.deepEqual(r.body.upcoming.map((u: any) => u.qid), ['q-A', 'q-C']);
});

test('Clear upcoming in Manual takes listener requests too', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  stage([request('A'), row('B')]);
  const r = await call('POST', '/dj/queue/clear', { expectRev: rev() });
  assert.equal(r.body.removed, 2);
  assert.equal(order(), '');
});

test('Clear upcoming with a stale revision clears nothing', async () => {
  stage([row('A'), row('B')]);
  const r = await call('POST', '/dj/queue/clear', { expectRev: 'not-this-one' });
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'queue-changed');
  assert.equal(order(), 'AB');
});

test('an edit waits for a drain in flight, and gives up past its wait', async () => {
  stage([row('A'), row('B')]);
  queue.senderBusy = true;
  const pending = q.moveUpcoming('q-B', 'next', rev());
  await new Promise(r => setTimeout(r, 100));
  assert.equal(order(), 'AB', 'nothing moved while the drain held the sender');
  queue.senderBusy = false;
  assert.equal((await pending).ok, true);
  assert.equal(order(), 'BA');

  // A stale edit does not wait for the drain: it is refused at once.
  queue.senderBusy = true;
  const t0 = Date.now();
  assert.deepEqual(await q.moveUpcoming('q-A', 'next', 'stale'), { ok: false, reason: 'queue-changed' });
  assert.ok(Date.now() - t0 < 100);
  const busy = await q.withSenderLock(async () => 'ran', 120);
  assert.equal(busy, 'mixer-busy');
  queue.senderBusy = false;
});

test('a track pushed while a move takes rows back is kept, after the rows the move ordered', async () => {
  stage([sent('A'), sent('B'), row('C')]);
  let pushed = false;
  onCommand = (cmd) => {
    if (!pushed && cmd.startsWith('dj_queue_remove ')) {
      pushed = true;
      queue.upcoming.push(request('E') as any); // a listener request lands mid-move
    }
  };
  const r = await move('q-C', 'next');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(order(), 'CABE', 'the request is not dropped');
  assert.deepEqual(r.body.upcoming.map((u: any) => u.qid), ['q-C', 'q-A', 'q-B', 'q-E']);
});

test('a row that aired while a move took rows back stays gone', async () => {
  stage([sent('A'), sent('B'), sent('C'), row('D')]);
  let aired = false;
  onCommand = (cmd) => {
    if (!aired && cmd.startsWith('dj_queue_remove ')) {
      aired = true;
      queue.upcoming.splice(queue.upcoming.findIndex(i => i.track.id === 'A'), 1);
    }
  };
  // A B D C: only C is taken back, and A airs while the mixer answers.
  const r = await move('q-D', 2);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(order(), 'BDC');
});

test('a track that starts while a move asks the mixer about the head refuses the move', async () => {
  stage([sent('A'), sent('B'), row('C')], { committed: ['A'] });
  onCommand = (cmd) => {
    if (cmd === 'dj_queue.queue' && queue.upcoming[0]?.track.id === 'A') queue.upcoming.shift(); // A airs
  };
  const r = await move('q-C', 'next');
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'queue-changed');
  assert.equal(order(), 'BC');
  assert.deepEqual(removes, [], 'nothing taken back on a plan from the old order');
});

test('a track queued twice: each copy reaches its own place in the mixer', async () => {
  // The checked remove takes the second copy, not the first.
  stage([sent('A', { qid: 'q-A1' }), sent('B'), sent('A', { qid: 'q-A2' }), row('C')]);
  const named = await call('DELETE', `/dj/queue/A?qid=q-A2&expectRev=${rev()}`);
  assert.equal(named.status, 200, JSON.stringify(named.body));
  assert.deepEqual(removedRids, ['r-q-A2']);
  assert.deepEqual(djQueue.map(e => e.rid), ['r-q-A1', 'r-q-B']);
  assert.deepEqual(queue.upcoming.map(i => i.qid), ['q-A1', 'q-B', 'q-C']);
  removedRids.length = 0;

  // The first copy has left for air; the second is still queued. The head is
  // committed, so Play next lands second and nothing is taken back from it.
  stage([sent('A', { qid: 'q-A1' }), sent('B'), sent('A', { qid: 'q-A2' }), row('C')], { committed: ['q-A1'] });
  const next = await move('q-C', 'next');
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(next.body.landedAfterCommitted, true);
  assert.deepEqual(queue.upcoming.map(i => i.qid), ['q-A1', 'q-C', 'q-B', 'q-A2']);
  assert.deepEqual(removedRids, ['r-q-A2', 'r-q-B'], 'each copy taken back from its own place');
  assert.equal(queue.upcoming[0].sent, true, 'the committed copy is untouched');

  // A bare remove of the committed first copy is too late, and never takes
  // the second copy in its place.
  stage([sent('A', { qid: 'q-A1' }), sent('A', { qid: 'q-A2' })], { committed: ['q-A1'] });
  removedRids.length = 0;
  const bare = await call('DELETE', '/dj/queue/A');
  assert.equal(bare.status, 409);
  assert.deepEqual(removedRids, []);
  assert.deepEqual(djQueue.map(e => e.rid), ['r-q-A2']);
});

test('Clear upcoming keeps a row with a pause-and-talk break armed ahead of it', async () => {
  stage([sent('A'), sent('B', { pauseDelaySec: 12 }), row('C')]);
  const r = await call('POST', '/dj/queue/clear', { expectRev: rev() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.kept.map((k: any) => [k.qid, k.reason]), [['q-B', 'break-armed']]);
  assert.equal(order(), 'B');
  assert.deepEqual(removes, ['A'], 'B stays in the mixer behind its break');

  // A checked remove refuses it the same way.
  const del = await call('DELETE', `/dj/queue/B?qid=q-B&expectRev=${rev()}`);
  assert.equal(del.status, 409);
  assert.equal(del.body.reason, 'break-armed');
});

test('the queue settles around an edit\'s awaits', () => {
  assert.deepEqual(policy.settleOrder(['c', 'a', 'b'], ['a', 'b', 'c', 'e']), ['c', 'a', 'b', 'e']);
  assert.deepEqual(policy.settleOrder(['c', 'a', 'b'], ['b', 'c']), ['c', 'b']);
  assert.equal(policy.moveReachesHead(['a', 'b', 'c'], 'c', 'up'), false);
  assert.equal(policy.moveReachesHead(['a', 'b', 'c'], 'b', 'up'), true);
  assert.equal(policy.moveReachesHead(['a', 'b', 'c'], 'a', 'down'), true);
  assert.equal(policy.moveReachesHead(['a', 'b', 'c'], 'c', 0), true);
  assert.equal(policy.breakArmedAhead({ sent: false, pauseDelaySec: 3 }), false);
  assert.equal(policy.breakArmedAhead({ sent: true, pauseDelaySec: 0 }), true);
});

test('a remove can name its row and revision; a bare one is as before', async () => {
  // One track queued twice in a block: the qid says which copy.
  stage([row('A', { qid: 'q-A1' }), row('B'), row('A', { qid: 'q-A2' })]);
  const named = await call('DELETE', `/dj/queue/A?qid=q-A2&expectRev=${rev()}`);
  assert.equal(named.status, 200);
  assert.deepEqual(queue.upcoming.map(i => i.qid), ['q-A1', 'q-B']);
  assert.equal(named.body.queueRev, rev());

  const stale = await call('DELETE', '/dj/queue/B?expectRev=stale');
  assert.equal(stale.status, 409);
  assert.equal(stale.body.reason, 'queue-changed');

  const bare = await call('DELETE', '/dj/queue/B');
  assert.deepEqual(bare.body, { removed: true }, 'an older console sees the old answer');
});

test('the body is checked before anything moves', async () => {
  stage([row('A')]);
  for (const body of [{ to: 'next', expectRev: rev() }, { qid: 'q-A', to: 'sideways', expectRev: rev() }, { qid: 'q-A', to: -1, expectRev: rev() }, { qid: 'q-A', to: 'next' }]) {
    assert.equal((await call('POST', '/dj/queue/move', body)).status, 400, JSON.stringify(body));
  }
});

test('each edit that landed writes one booth line; a refused one writes none', async () => {
  session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' }, weather: null, festival: null, dominantMood: 'calm', activeShow: null } as any);
  const lines = () => session.getSession()!.messages.filter(m => m.kind === 'operator').map(m => [m.meta.action, m.text]);
  stage([row('A'), row('B'), row('C'), row('D')]);
  await move('q-D', 'next');
  await move('q-A', 'down');
  await move('q-C', 0);
  await move('q-C', 'next', 'stale');                       // refused: no line
  await call('DELETE', `/dj/queue/B?qid=q-B&expectRev=${rev()}`);
  await call('POST', '/dj/queue/clear', { expectRev: rev() });
  assert.deepEqual(lines(), [
    ['play-next', 'Moved to play next by the operator: "Song D" by Artist'],
    ['move', 'Moved down the queue by the operator: "Song A" by Artist'],
    ['move', 'Moved up the queue by the operator: "Song C" by Artist'],
    ['remove', 'Removed from the queue by the operator: "Song B" by Artist'],
    ['clear', 'Queue cleared by the operator: 3 tracks removed'],
  ]);
  // Verbatim, so no prompt reads them back.
  assert.ok(session.getSession()!.messages.filter(m => m.kind === 'operator').every(m => m.meta.verbatim === true));
});

// ── a playlist as one block ─────────────────────────────────────────────────

test('a playlist block: by id, natural or shuffled, capped like the others', () => {
  assert.equal(queueBlockSchema.safeParse({ kind: 'playlist', id: 'pl1' }).success, true);
  assert.equal(queueBlockSchema.safeParse({ kind: 'playlist', id: 'pl1', order: 'shuffle', limit: 5 }).success, true);
  assert.equal(queueBlockSchema.safeParse({ kind: 'playlist' }).success, false);
  assert.equal(queueBlockSchema.safeParse({ kind: 'playlist', id: 'pl1', trackId: 't' }).success, false);
  const songs = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, title: `T${i}`, artist: 'A' }));
  const plan = planBlock({ kind: 'playlist', songs, order: 'natural', limit: null, hitOf: () => null });
  assert.equal(plan.tracks.length, 30);
  assert.equal(plan.truncated, 10);
  assert.equal(plan.tracks[0].id, 's0', 'its own order');
  assert.equal(planBlock({ kind: 'playlist', songs, order: 'natural', limit: 5, hitOf: () => null }).tracks.length, 5);
  assert.equal(blockLabel({ kind: 'playlist', name: 'Late Night' }), 'Late Night');
  assert.equal(blockLabel({ kind: 'playlist', name: null }), 'Playlist');
});

// ── Sub/Flow rows ────────────────────────────────────────────────────────────
// A Flow is one prepared file in the mixer, its members separate rows for the
// console. A move that would pick up a member, split the Flow, or reorder at or
// after a Flow already sent is refused (409 `flow`); Clear upcoming takes the
// whole Flow once and counts its rows; nothing is placed before a member.

const flowOf = (ids: string[], extra: Row = {}) => {
  const members = ids.map(id => ({ id, title: `Song ${id}`, artist: 'Artist', album: 'Album', duration: 200 }));
  return ids.map((id, index) => row(id, {
    flow: { occurrenceId: 'occ-1', definitionId: 'def-1', revision: 1, label: 'Side A', path: join(root, 'no-such-flow', 'audio.wav'), members, index },
    ...extra,
  }));
};

test('a Flow member never moves on its own, and nothing goes between members', async () => {
  stage([row('A'), ...flowOf(['F', 'G']), row('B')]);
  const member = await move('q-G', 'next');
  assert.equal(member.status, 409, JSON.stringify(member.body));
  assert.equal(member.body.reason, 'flow');
  const split = await move('q-B', 'up');
  assert.equal(split.status, 409);
  assert.equal(split.body.reason, 'flow');
  assert.equal(order(), 'AFGB', 'a refused move leaves the order as it was');
});

test('rows move around an unsent Flow, but not past one already sent', async () => {
  stage([row('A'), ...flowOf(['F', 'G']), row('B')]);
  const around = await move('q-B', 'next');
  assert.equal(around.status, 200, JSON.stringify(around.body));
  assert.equal(order(), 'BAFG');

  stage([...flowOf(['F', 'G'], { sent: true }), row('B')]);
  const past = await move('q-B', 'next');
  assert.equal(past.status, 409);
  assert.equal(past.body.reason, 'flow');
  assert.equal(order(), 'FGB');
});

test('Clear upcoming takes a whole Flow once and counts each of its rows', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  stage([row('A'), ...flowOf(['F', 'G', 'H']), row('B')]);
  const r = await call('POST', '/dj/queue/clear', { expectRev: rev() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.removed, 5);
  assert.deepEqual(r.body.kept, []);
  assert.equal(order(), '');
});

test('nothing is placed before a Flow member', async () => {
  stage([row('A'), ...flowOf(['F', 'G']), row('B')]);
  assert.equal(queue.placeRefusalFor('q-G'), 'flow');
  assert.equal(queue.placeRefusalFor('q-B'), null, 'the row after a Flow still takes a drop');
  const placed = await queue.placeDrop('q-F', { id: 'd1', wavPath: join(root, 'd1.wav'), durationSec: 2 } as any);
  assert.deepEqual(placed, { ok: false, reason: 'flow' });
  assert.equal(queue.upcoming.find(i => i.track.id === 'F')?.drops, undefined);
});
