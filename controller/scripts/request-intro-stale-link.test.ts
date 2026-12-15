// A listener request's intro that names the row it queued behind is dropped
// when a queue edit takes that row away before the request airs (#2595).
//
// The case seen live: a request queued behind a station pick had its intro
// written naming that pick ("as we wash out from 'Goon Squad'…"). The request
// was moved to play next (POST /dj/queue/move) and the pick removed
// (DELETE /dj/queue/:trackId with qid + expectRev); the intro then aired over
// the request, back-announcing a track that never played. push() now stamps a
// request intro's linkPrev with the row it queues behind, so airIntro's
// shouldDropStaleLink covers it as it covers a pick's link.
//
// Driven over HTTP against the real dj router, as scripts/queue-edit.test.ts
// is, with a fake Liquidsoap answering the mixer's telnet commands.
//
// Run: npm test -- request-intro-stale-link

import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

// A fake Liquidsoap with an empty dj_queue: every row here is unsent.
const mixer = createServer(socket => socket.once('data', () => socket.end('OK\r\nEND\r\n')));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-request-intro-stale-'));
process.env.STATE_DIR = root;
// requireAdmin is a no-op with these unset, so the router mounts bare.
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { queue } = await import('../src/broadcast/queue.js');
const mode = await import('../src/broadcast/station-mode.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
q.runPickCycle = () => {};
q.handOverToCoast = () => {};
const realSpeak = q._speak;
let spoken: string[] = [];

const app = express();
app.use(express.json());
app.use(djRouter);
const http = await listen(app);

after(async () => {
  q._speak = realSpeak;
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await removeTempDir(root);
});

const GLASS = { id: 'glass', title: 'The Glass Bead Game', artist: 'Thievery Corporation', duration: 240 };
const GOON = { id: 'goon', title: 'Goon Squad', artist: 'Elvis Costello & The Attractions', duration: 200 };
const FLOWERS = { id: 'flowers', title: 'Flowers Bloom', artist: 'Mandalay', duration: 260 };
const ISSUE_LINE = 'And now, as we gently wash out from Elvis Costello\'s spirited "Goon Squad", here comes Mandalay with "Flowers Bloom".';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${http.url}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}

beforeEach(() => {
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  queue.senderBusy = false;
  queue.pickerBusy = false;
  queue.upcoming = [];
  queue.history = [];
  queue.current = { track: GLASS } as any;
  spoken = [];
  // Record what reaches TTS, then stop there: the line was not dropped.
  q._speak = async (text: string) => { spoken.push(text); throw new Error('stop at TTS'); };
});

/** GLASS on air, the station's GOON queued, then a listener's FLOWERS behind it. */
async function stageIssue(introScript: string) {
  assert.ok(await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true }) > 0);
  assert.ok(await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript }) > 0);
  const request = queue.upcoming.find(i => i.track.id === FLOWERS.id)!;
  return request;
}

/** Play the request next, then remove the pick it jumped: the sidecar's two edits. */
async function moveNextAndRemovePick(request: any) {
  const moved = await call('POST', '/dj/queue/move', { qid: request.qid, to: 'next', expectRev: queue.queueRevision() });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const pick = queue.upcoming.find(i => i.track.id === GOON.id)!;
  const removed = await call('DELETE', `/dj/queue/${GOON.id}?qid=${pick.qid}&expectRev=${queue.queueRevision()}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(queue.upcoming.map(i => i.track.id), [FLOWERS.id]);
}

test('push() stamps a request intro with the row it queued behind', async () => {
  const request = await stageIssue(ISSUE_LINE);
  assert.deepEqual(request.linkPrev, { id: GOON.id, title: GOON.title, artist: GOON.artist });
});

test('a request queued with nothing ahead of it takes the track on air', async () => {
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request', introScript: 'Here is Mandalay.' });
  assert.deepEqual(queue.upcoming[0].linkPrev, { id: GLASS.id, title: GLASS.title, artist: GLASS.artist });
});

test('no script, an operator row, or a caller\'s own linkPrev: no request stamp', async () => {
  await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', intent: 'listener request' });
  assert.equal(queue.upcoming.at(-1)!.linkPrev, null, 'a bare request claims nothing');
  queue.upcoming = [];
  await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'studio', operator: true, introScript: 'Here is Mandalay.' });
  assert.equal(queue.upcoming.at(-1)!.linkPrev, null, 'an operator\'s line is exempt');
  queue.upcoming = [];
  await queue.push({ track: GOON as any, intent: 'ai pick', aiPicked: true });
  await queue.push({ track: FLOWERS as any, requestedBy: 'Jas', introScript: 'Here is Mandalay.', linkPrev: GLASS });
  assert.equal(queue.upcoming.at(-1)!.linkPrev!.id, GLASS.id, 'an explicit linkPrev wins');
});

test('#2595: moved to play next, the pick it named removed → the intro is dropped', async () => {
  const request = await stageIssue(ISSUE_LINE);
  await moveNextAndRemovePick(request);
  // GLASS ends and FLOWERS starts: what played before it is GLASS.
  await queue.airIntro(request, GLASS as any);
  assert.deepEqual(spoken, [], 'the stale back-announce never reached TTS');
  assert.ok(queue.djLog.some(e => e.kind === 'link-skip' && /Dropped stale link before "Flowers Bloom" — it named "Goon Squad"/.test(e.message)),
    'the booth log says why');
});

test('the same edits with a forward-only request intro → the intro airs', async () => {
  const request = await stageIssue('Here comes Mandalay with "Flowers Bloom", just for you, Jas.');
  await moveNextAndRemovePick(request);
  await queue.airIntro(request, GLASS as any);
  assert.equal(spoken.length, 1, 'the line went on to TTS');
});

test('no edits: the request airs after the pick it named → the intro airs', async () => {
  const request = await stageIssue(ISSUE_LINE);
  await queue.airIntro(request, GOON as any);
  assert.equal(spoken.length, 1, 'the back-announce is true, so it airs');
});
