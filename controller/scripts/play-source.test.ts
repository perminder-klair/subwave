// How a queued track got on air (broadcast/play-source-policy.ts): a track the
// operator queued airs as `source: 'operator'`, never as a listener's
// 'request', on every record of the play that carries a source: the booth
// `play` line, /state's current and history, and the event log's track.play.
// `requestedBy: 'studio'` stays on it, so a client that reads requestedBy
// first sees what it saw before.
//
// Run: npm test -- play-source

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-play-source-'));
process.env.STATE_DIR = root;

const { playSource } = await import('../src/broadcast/play-source-policy.js');
const { queue } = await import('../src/broadcast/queue.js');
const session = await import('../src/broadcast/session.js');
const { publicQueueState } = await import('../src/util/public-feed.js');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
q.runPickCycle = () => {};
q.handOverToCoast = () => {};
q.airIntro = async () => {};

after(async () => {
  await new Promise(resolve => setTimeout(resolve, 200));
  await removeTempDir(root);
});

beforeEach(() => {
  queue.current = null;
  queue.upcoming = [];
  q.lastSeenKey = null;
  session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' }, weather: null, festival: null, dominantMood: 'calm', activeShow: null } as any);
});

test('the policy: the AI\'s pick, the operator\'s track, a listener\'s request', () => {
  assert.equal(playSource({ aiPicked: true }), 'ai');
  assert.equal(playSource({ aiPicked: true, operator: false }), 'ai');
  assert.equal(playSource({ operator: true }), 'operator');
  assert.equal(playSource({}), 'request');
  assert.equal(playSource({ operator: false }), 'request');
});

async function air(item: Record<string, unknown>, id: string) {
  queue.upcoming = [{ track: { id, title: `Song ${id}`, artist: 'Artist', duration: 200 }, sent: true, ...item } as any];
  q.lastSeenKey = null;
  await queue.onTrackStarted({ title: `Song ${id}`, artist: 'Artist', subsonic_id: id, timestamp: Math.floor(Date.now() / 1000) } as any);
}

const playLine = () => session.getSession()!.messages.filter(m => m.role === 'track' && m.kind === 'play').at(-1)!;

test('an operator\'s track airs as the operator\'s, on the booth line and /state', async () => {
  await air({ requestedBy: 'studio', operator: true }, 'A');
  assert.equal(queue.current?.source, 'operator');
  assert.equal(playLine().meta.source, 'operator');
  assert.equal(playLine().meta.requestedBy, 'studio', 'requestedBy is unchanged for older readers');
  const state = publicQueueState(queue.snapshot() as any) as any;
  assert.equal(state.current.source, 'operator');
  assert.equal(state.current.requestedBy, 'studio');
});

test('a listener request and the AI\'s pick air as before', async () => {
  await air({ requestedBy: 'Jas', operator: false }, 'B');
  assert.equal(queue.current?.source, 'request');
  assert.equal(playLine().meta.source, 'request');
  await air({ requestedBy: null, aiPicked: true }, 'C');
  assert.equal(queue.current?.source, 'ai');
  // B is history now, and keeps the source it aired with.
  const state = publicQueueState(queue.snapshot() as any) as any;
  assert.equal(state.history.find((h: any) => h.subsonic_id === 'B')?.source, 'request');
});
