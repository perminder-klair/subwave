// A web listener's request hold ends at the request TTL, exactly as on develop,
// even while their track is still queued. Only an Alexa receipt outlives the
// TTL while it is resolving or queued (routes/request.ts pruneRequests).
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { afterEach, beforeEach, mock } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'request-prune-'));
globalThis.fetch = async () => new Response(null, { status: 503 });
const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { requestAgent } = await import('../src/broadcast/dj-agent/agents.js');
const { submitListenerRequest } = await import('../src/routes/request.js');

const MINUTE = 60_000;
let now = Date.now();
let picks = 0;

beforeEach(async () => {
  now += 2 * 3_600_000;
  mock.method(Date, 'now', () => now);
  await settings.load();
  await settings.update({
    requests: { enabled: true, perIpHourlyCap: 8, globalHourlyCap: 50, onePendingPerIp: true, maxPending: 6, cooldownSec: 60 },
    llm: { pauseWhenEmpty: false },
  });
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.history = [];
  queue.current = null;
  mock.method(requestAgent, 'run', async () => {
    const id = `prune-song-${++picks}`;
    const track = { id, artist: 'River Band', title: id, duration: 180 };
    return { object: { kind: 'track', id, ack: 'Found it.', intro: '' }, steps: 1, toolCalls: [], extras: { seen: new Map([[id, track]]) } };
  });
});
afterEach(() => mock.restoreAll());

async function queuedFrom(source: 'browser' | 'alexa', ip: string, identity?: string) {
  const first = await submitListenerRequest({ text: 'A song please', name: '', ip, source, alexaIdentity: identity });
  assert.ok(first.accepted, 'first request is accepted');
  const status = await first.completion;
  assert.equal(status.success, true, 'first request resolves');
  const trackId = status.track?.id;
  const item = queue.upcoming.find(row => row.track.id === trackId);
  assert.ok(item, 'first request reaches the queue');
  // The cascade and more-like-this paths push with requestId for every source;
  // the stubbed agent path does so only for Alexa. Stamp it as they would.
  item.requestId = first.requestId;
  return trackId;
}

test('a web listener stays held inside the TTL while their track is queued', async () => {
  const ip = '203.0.113.10';
  await queuedFrom('browser', ip);
  now += 2 * MINUTE;
  const second = await submitListenerRequest({ text: 'Another song', name: '', ip, source: 'browser' });
  assert.equal(second.accepted, false);
  assert.match(String(!second.accepted && second.message), /last request/);
});

test('a web listener is released at the TTL even though their track is still queued', async () => {
  const ip = '203.0.113.11';
  const firstTrack = await queuedFrom('browser', ip);
  now += 11 * MINUTE;
  assert.ok(queue.upcoming.some(item => item.track.id === firstTrack), 'the first track is still waiting');
  const second = await submitListenerRequest({ text: 'Another song', name: '', ip, source: 'browser' });
  assert.equal(second.accepted, true, 'develop releases the IP once the TTL has passed');
  if (second.accepted) await second.completion;
});

test('an Alexa listener stays held past the TTL while their request is queued', async () => {
  const identity = 'prune-alexa-identity';
  const ip = `alexa:${identity}`;
  const firstTrack = await queuedFrom('alexa', ip, identity);
  now += 11 * MINUTE;
  assert.ok(queue.upcoming.some(item => item.track.id === firstTrack));
  const second = await submitListenerRequest({ text: 'Another song', name: '', ip, source: 'alexa', alexaIdentity: identity });
  assert.equal(second.accepted, false);
  assert.match(String(!second.accepted && second.message), /last request/);
});
