// Programme dialogue starts after its opener render, while every remaining
// speaker voice renders in parallel into one mixer reservation. Wall-clock
// guards reject renders that would reach air late.

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-exchange-stream-'));
process.env.STATE_DIR = root;

const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const {
  exchangeCompletesInTime,
  exchangeDeliveryDeadline,
  exchangeFirstVoiceInTime,
} = await import('../src/broadcast/exchange-delivery-policy.js');
const { queue } = await import('../src/broadcast/queue.js');
const settings = await import('../src/settings.js');
const { withTalkAir } = await import('../src/broadcast/talk-air.js');

const wavs = ['host.wav', 'guest.wav', 'host-2.wav'].map(file => join(root, file));
for (const path of wavs) await writeSilentWav(path, 1_000);
const host = { ...settings.get().personas[0], id: 'stream-host', name: 'Host' } as never;
const guest = { ...settings.get().personas[0], id: 'stream-guest', name: 'Guest' } as never;
const lines = [
  { persona: host, text: 'The host opens.' },
  { persona: guest, text: 'The guest answers.' },
  { persona: host, text: 'The host closes.' },
];

const realSpeak = (queue as any)._speak;
const realAirStreaming = (queue as any)._airExchangeStreaming;
const realAirExchange = (queue as any)._airExchange;
const realAirVoice = (queue as any)._airVoice;
const realOnSpoken = queue.onSpoken.bind(queue);

after(async () => {
  (queue as any)._speak = realSpeak;
  (queue as any)._airExchangeStreaming = realAirStreaming;
  (queue as any)._airExchange = realAirExchange;
  (queue as any)._airVoice = realAirVoice;
  (queue as any).onSpoken = realOnSpoken;
  queue.dropPendingVoice('test cleanup');
  await removeTempDir(root);
});

async function until(predicate: () => boolean, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(predicate(), true, 'timed out waiting for the streaming step');
}

test('programme deadlines are 25 seconds for intro and 45 seconds overall', () => {
  const intro = exchangeDeliveryDeadline('programme-intro', 1_000);
  const feature = exchangeDeliveryDeadline('programme-feature', 1_000);
  assert.equal(intro.firstVoiceByMs, 26_000);
  assert.equal(feature.firstVoiceByMs, 46_000);
  assert.equal(intro.completeByMs, 46_000);
  assert.equal(exchangeFirstVoiceInTime(intro, 1_050, 24_950), true);
  assert.equal(exchangeFirstVoiceInTime(intro, 1_051, 24_950), false);
  assert.equal(exchangeCompletesInTime(feature, 45_000, 1_000), true);
  assert.equal(exchangeCompletesInTime(feature, 45_001, 1_000), false);
});

test('a stale programme exchange is rejected before TTS or handoff', async () => {
  let renders = 0;
  let handoffs = 0;
  (queue as any)._speak = async () => { renders++; return wavs[0]; };
  (queue as any)._airExchangeStreaming = async () => { handoffs++; return []; };
  const outcome = await queue.deliverExchange(lines, 'programme-intro', {
    streamLines: true,
    triggeredAtMs: Date.now() - 26_000,
  });
  assert.deepEqual(outcome, { accepted: false, reason: 'deadline' });
  assert.equal(renders, 0);
  assert.equal(handoffs, 0);
});

test('the opener airs before later fake-latency renders finish', async () => {
  const started: number[] = [];
  const releases: Array<() => void> = [];
  const renders = wavs.map((_path, index) => new Promise<string>(resolve => {
    releases[index] = () => resolve(wavs[index]);
  }));
  (queue as any)._speak = async (text: string) => {
    const index = lines.findIndex(line => line.text === text);
    started.push(index);
    return renders[index];
  };
  let firstPublishedAt = 0;
  let orderedGains: number[] = [];
  (queue as any)._airExchangeStreaming = async (
    _path: string,
    pending: Array<Promise<{ text: string; wavPath: string; gainDb: number }>>,
    opts: { beforePrepare: (index: number, clip: any) => boolean },
  ) => {
    assert.equal(pending.length, 3);
    const clips = [] as Array<{ text: string; wavPath: string; gainDb: number }>;
    clips.push(await pending[0]);
    assert.equal(opts.beforePrepare(0, clips[0]), true);
    firstPublishedAt = Date.now();
    const rest = await Promise.all(pending.slice(1));
    rest.forEach((clip, index) => assert.equal(opts.beforePrepare(index + 1, clip), true));
    clips.push(...rest);
    orderedGains = clips.map(clip => clip.gainDb);
    return clips.map((clip, index) => ({
      voiceId: `stream-${index}`,
      clipMs: 1_000,
      aired: Promise.resolve(firstPublishedAt + index * 1_000),
    }));
  };
  (queue as any)._airVoice = async () => {
    throw new Error('streamed exchanges must not fall back to per-line airVoice');
  };
  (queue as any).onSpoken = async () => true;

  const delivery = queue.deliverExchange(lines, 'programme-feature', {
    castNames: ['Host', 'Guest'],
    streamLines: true,
    triggeredAtMs: Date.now(),
  });
  await until(() => started.length === 1);
  assert.deepEqual(started, [0], 'only the opener incurs serial startup');

  releases[0]();
  await until(() => started.length === 3);
  assert.deepEqual(started, [0, 1, 2], 'later speaker renders start concurrently');
  assert.equal(firstPublishedAt > 0, true, 'the opening handoff starts before later renders finish');
  assert.equal(orderedGains.length, 0);

  releases[2]();
  releases[1]();
  const outcome = await delivery;
  assert.equal(outcome.accepted, true);
  assert.deepEqual(orderedGains, [0, 0, 0], 'speaker gain decisions remain ordered per line');
});

test('a boundary-deferred exchange is dropped when its completion deadline expires', async () => {
  (queue as any)._speak = async (text: string) => wavs[lines.findIndex(line => line.text === text)];
  (queue as any)._pendingVoice = null;
  let airCalls = 0;
  (queue as any)._airExchange = async () => { airCalls++; return []; };
  const outcome = await withTalkAir('next-track', () =>
    queue.deliverExchange(lines, 'programme-feature', {
      castNames: ['Host', 'Guest'],
      streamLines: true,
      triggeredAtMs: Date.now(),
    }));
  assert.equal(outcome.accepted, true);
  assert.ok((queue as any)._pendingVoice?.notAfter, 'the pending unit keeps its absolute deadline');
  (queue as any)._pendingVoice.notAfter = Date.now() - 1;
  await queue.airPendingVoice(null);
  assert.equal((queue as any)._pendingVoice, null, 'late rendered speech is discarded, not queued');
  assert.equal(airCalls, 0);
});
