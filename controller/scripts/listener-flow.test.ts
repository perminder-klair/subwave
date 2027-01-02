import assert from 'node:assert/strict';
import test from 'node:test';
import { pickerPatchSchema } from '../src/schemas/settings.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FlowPlayback } from '../src/music/sub-flow-playback.js';
const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { enqueueListenerTrack, listenerFlowAck } = await import('../src/broadcast/listener-flow.js');
const { config } = await import('../src/config.js');

const flow: FlowPlayback = {
  occurrenceId: 'occurrence', definitionId: 'definition', revision: 1, label: 'Pair', path: '/unused',
  members: ['one', 'two'].map(id => ({ id, title: id, artist: 'Artist', album: 'Album', duration: 100 })),
};

test.after(async () => {
  await queue.persistNow();
});

test('listener Flow preference defaults to track and validates patches', async () => {
  assert.equal(settings.get().picker.flowListenerRequests, 'track');
  assert.equal(pickerPatchSchema.safeParse({ flowListenerRequests: 'flow' }).success, true);
  assert.equal(pickerPatchSchema.safeParse({ flowListenerRequests: 'anything' }).success, false);
  await settings.update({ picker: { flowListenerRequests: 'flow' } });
  assert.equal(settings.get().picker.flowListenerRequests, 'flow');
});

test('listener Flow keeps the request on the requested member and counts one', async () => {
  const old = queue.drainToLiquidsoap;
  queue.drainToLiquidsoap = async () => {};
  try {
    await queue.queueFlow(flow, { listener: { trackId: 'two', requestId: 'r', requestedBy: 'Listener',
      dedication: { target: 'Sam', locale: 'en-US' } } });
    assert.equal(queue.upcoming[0]?.requestedBy, null);
    assert.equal(queue.upcoming[0]?.operator, false);
    assert.equal(queue.upcoming[1]?.requestId, 'r');
    assert.equal(queue.upcoming[1]?.dedication?.target, 'Sam');
    assert.equal(queue.pendingListenerRequests(), 1);
  } finally {
    queue.upcoming = [];
    queue.drainToLiquidsoap = old;
  }
});

test('claiming an unsent automatic Flow is reversible without cancelling its owner', async () => {
  const old = queue.drainToLiquidsoap;
  queue.drainToLiquidsoap = async () => {};
  try {
    await queue.queueFlow(flow, { automatic: true });
    assert.equal(queue.attachListenerFlow('two', { requestId: 'r', requestedBy: 'Listener' }), 2);
    assert.equal(queue.attachListenerFlow('one', { requestId: 'other', requestedBy: 'Other' }), null);
    assert.equal(queue.pendingListenerRequests(), 1);
    assert.deepEqual(await queue.removeUpcomingRequest('r'), { ok: true });
    assert.equal(queue.upcoming.length, 2);
    assert.equal(queue.upcoming[1]?.requestId, undefined);
    assert.equal(queue.upcoming[1]?.aiPicked, true);
    queue.upcoming[0]!.sent = true;
    assert.equal(queue.attachListenerFlow('two', { requestId: 'late', requestedBy: 'Listener' }), null);
  } finally {
    queue.upcoming = [];
    queue.drainToLiquidsoap = old;
  }
});

test('a later member of a playing automatic Flow can be claimed and released', async () => {
  const old = queue.drainToLiquidsoap;
  queue.drainToLiquidsoap = async () => {};
  try {
    await queue.queueFlow(flow, { automatic: true });
    const first = queue.upcoming.shift()!;
    queue.current = { ...first, startedAt: new Date().toISOString(), source: 'auto' };
    queue.upcoming[0]!.sent = true;
    queue.upcoming[0]!.flow!.deliveryStartedAt = Date.now();
    assert.equal(queue.attachListenerFlow('two', { requestId: 'playing-request', requestedBy: 'Listener' }), 1);
    assert.deepEqual(await queue.removeUpcomingRequest('playing-request'), { ok: true });
    assert.equal(queue.upcoming[0]?.flow?.occurrenceId, flow.occurrenceId);
    assert.equal(queue.current?.flow?.occurrenceId, flow.occurrenceId);
  } finally {
    queue.current = null;
    queue.upcoming = [];
    queue.drainToLiquidsoap = old;
  }
});

test('acknowledgement names the requested position and opener', () => {
  assert.equal(listenerFlowAck(flow, 'two'), '“two” is queued as track 2 of “Pair”, starting with “one”.');
});

test('show changes keep the whole listener Flow without counting companions', async () => {
  const old = queue.drainToLiquidsoap;
  queue.drainToLiquidsoap = async () => {};
  try {
    await queue.queueFlow(flow, { listener: { trackId: 'two', requestId: 'r', requestedBy: 'Listener' } });
    for (const item of queue.upcoming) item.showKey = 'show:old';
    const stale = queue.snapshotProgramme('show:new');
    assert.deepEqual(stale.upcoming, []);
    assert.deepEqual(await queue.dropProgrammeFromEarlierShow(stale, async () => { throw Error('Unexpected skip'); }),
      { dropped: 0, kept: 0, skipped: false });
    assert.equal(queue.upcoming.length, 2);
    assert.equal(queue.pendingListenerRequests(), 1);
    assert.equal(queue.upcoming[0]?.operator, false);
  } finally {
    queue.upcoming = [];
    queue.drainToLiquidsoap = old;
  }
});

test('a claim made after a show-change snapshot protects the automatic occurrence until detached', async () => {
  const old = queue.drainToLiquidsoap;
  queue.drainToLiquidsoap = async () => {};
  try {
    await queue.queueFlow(flow, { automatic: true });
    for (const item of queue.upcoming) item.showKey = 'show:old';
    const stale = queue.snapshotProgramme('show:new');
    assert.equal(stale.upcoming.length, 2);
    assert.equal(queue.attachListenerFlow('two', { requestId: 'r', requestedBy: 'Listener' }), 2);
    assert.equal((await queue.dropProgrammeFromEarlierShow(stale, null)).dropped, 0);
    assert.deepEqual(await queue.removeUpcomingRequest('r'), { ok: true });
    assert.equal(queue.snapshotProgramme('show:new').upcoming.length, 2);
  } finally {
    queue.upcoming = [];
    queue.drainToLiquidsoap = old;
  }
});

test('disabled and failed preparation fall back to the requested track', async () => {
  const originalFetch = globalThis.fetch;
  const pushed: string[] = [];
  const fake = {
    current: null, upcoming: [], requestRepeats: () => () => null,
    attachListenerFlow: () => null, log: () => {},
    push: async (options: { track: { id: string } }) => { pushed.push(options.track.id); return 1; },
    queueFlow: async () => { throw Error('Unexpected Flow admission'); },
  };
  const options = { track: flow.members[1], requestedBy: 'Listener', requestId: 'r' };
  try {
    await settings.update({ picker: { flowListenerRequests: 'track' } });
    assert.equal(await enqueueListenerTrack(fake, options, async () => true), 1);
    const definition = {
      id: 'ddbd0b85-9b25-4671-b675-f25e1e07a5cd', name: 'Pair', enabled: true, revision: 1,
      orderVerified: true, verification: 'verified', verificationError: null, createdAt: '', updatedAt: '',
      tracks: flow.members.map(member => ({ ...member, fingerprint: {
        sha256: 'a'.repeat(64), decodedSeconds: 100, bytes: 100,
      } })),
    };
    await mkdir(config.stateDir, { recursive: true });
    await writeFile(join(config.stateDir, 'sub-flows.json'), JSON.stringify([definition]));
    globalThis.fetch = (async () => { throw Error('Fixture catalogue unavailable'); }) as typeof fetch;
    await settings.update({ picker: { flowListenerRequests: 'flow' } });
    assert.equal(await enqueueListenerTrack(fake, options, async () => true), 1);
    assert.equal(await enqueueListenerTrack(fake, options, async () => false), null);
    assert.deepEqual(pushed, ['two', 'two']);
    let admitted: any = null;
    let ack = '';
    const expansion = { ...fake, queueFlow: async (prepared: FlowPlayback, admission: any) => {
      admitted = { prepared, listener: admission.listener };
      return 2;
    } };
    assert.equal(await enqueueListenerTrack(expansion, { ...options, onListenerFlow: (line: string) => { ack = line; } },
      async () => true, async () => flow), 2);
    assert.equal(admitted.listener.trackId, 'two');
    assert.equal(admitted.listener.requestId, 'r');
    assert.equal(ack, listenerFlowAck(flow, 'two'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
