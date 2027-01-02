// What a multi-voice exchange reports once it is over (queue.deliverExchange).
// The `dj.say` webhook carries the lines the mixer took and no others, and an
// exchange none of whose lines went out is a refusal, so no caller books it as
// aired. Both delivery shapes answer the same way.
//
// Run: npm test -- exchange-settlement
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-exchange-settlement-'));
process.env.STATE_DIR = root;
const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');

const wav = join(root, 'line.wav');
await writeSilentWav(wav, 100);
const template = settings.get().personas[0];
const host = { ...template, id: 'p_host', name: 'Host' } as never;
const guest = { ...template, id: 'p_guest', name: 'Guest' } as never;
const EXCHANGE = [{ persona: host, text: 'First line airs.' }, { persona: guest, text: 'Second line was cut.' }];
const STALE = [{ persona: host, text: 'Catch the later show.', meta: { lookAheadStamps: ['0'.repeat(64)] } }] as never;

const sent: { event: string; text?: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: { body: string }) => {
  assert.ok(String(url).startsWith('https://hook.example/'), `unexpected request to ${String(url)}`);
  sent.push(JSON.parse(init.body));
  return new Response('ok');
}) as never;
const real = { speak: (queue as any)._speak, voice: (queue as any)._airVoice, exchange: (queue as any)._airExchange };

// The mixer, as voice-io.ts answers for it: the gate is asked once per line, a
// stopped segment takes no more, and `takes` is how many lines get through
// before the operator's press.
let takes = Infinity;
let failWrites = false;
const landed = (id: string) => ({ voiceId: id, clipMs: 100, aired: Promise.resolve(Date.now()) });
beforeEach(() => {
  sent.length = 0; takes = Infinity; failWrites = false;
  let given = 0;
  const gate = (o: any) => {
    if (given >= takes) o.segment.stopped = true;
    if (o.segment.stopped || !(o.beforeWrite?.() ?? true)) return false;
    given++;
    return true;
  };
  (queue as any)._speak = async () => wav;
  (queue as any)._airVoice = async (_f: string, _w: string, _t: string, _g: number, o: any) => {
    if (failWrites) throw new Error('disk full');
    return gate(o) ? landed(`v${given}`) : null;
  };
  (queue as any)._airExchange = async (_f: string, clips: unknown[], o: any) => {
    const out: unknown[] = clips.map(() => null);
    for (let i = 0; i < clips.length; i++) {
      if (failWrites) { o.onWriteError(new Error('disk full'), i); break; }
      if (!gate(o)) break;
      out[i] = landed(`b${i}`);
    }
    return out;
  };
  queue._pendingVoice = null;
  session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' },
    weather: null, festival: null, dominantMood: 'calm', activeShow: null } as never);
});
after(async () => {
  globalThis.fetch = realFetch;
  Object.assign(queue, { _speak: real.speak, _airVoice: real.voice, _airExchange: real.exchange });
  await removeTempDir(root);
});

async function deliver(batch: boolean, lines: never) {
  await settings.update({
    djBehaviour: { holdDuckBetweenSpeakers: batch },
    webhooks: [{ id: 'w_say', name: 'say', url: 'https://hook.example/say', enabled: true, events: ['dj.say'] }],
  } as never);
  writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId: 'earlier', startedAt: Date.now() / 1000 }));
  const outcome = await queue.deliverExchange(lines, 'banter');
  await new Promise(resolve => setImmediate(resolve));
  return { outcome, said: sent.filter(s => s.event === 'dj.say').map(s => s.text) };
}

for (const batch of [false, true]) {
  const shape = batch ? 'batched' : 'line by line';

  test(`${shape}: a whole exchange sends one webhook with every line`, async () => {
    const { outcome, said } = await deliver(batch, EXCHANGE as never);
    assert.deepEqual(outcome, { accepted: true });
    assert.deepEqual(said, ['Host: First line airs.\nGuest: Second line was cut.']);
  });

  test(`${shape}: a line the operator cut is not in the webhook`, async () => {
    takes = 1;
    const { outcome, said } = await deliver(batch, EXCHANGE as never);
    assert.deepEqual(outcome, { accepted: true });
    assert.deepEqual(said, ['Host: First line airs.']);
  });

  test(`${shape}: stopped before its first word, it sends nothing and is not run again`, async () => {
    takes = 0;
    const { outcome, said } = await deliver(batch, EXCHANGE as never);
    assert.deepEqual(outcome, { accepted: true });
    assert.deepEqual(said, []);
  });

  test(`${shape}: a tease whose schedule changed is withdrawn, never reported as aired`, async () => {
    const { outcome, said } = await deliver(batch, STALE);
    assert.deepEqual(outcome, { accepted: false, reason: 'withdrawn' });
    assert.deepEqual(said, []);
  });

  test(`${shape}: lines that could not be written are a failure, not a segment`, async () => {
    failWrites = true;
    const { outcome, said } = await deliver(batch, EXCHANGE as never);
    assert.deepEqual(outcome, { accepted: false });
    assert.deepEqual(said, []);
  });
}
