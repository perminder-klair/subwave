// A multi-voice exchange must hand the mixer its next line BEFORE the current
// one finishes playing. The mixer ducks the music while its voice queue is
// non-empty, so writing each line only after the previous one's playback hold
// let the queue drain between speakers: the music ramped up and back down, an
// audible pump through every exchange. Preloading the next handoff keeps the
// queue busy, and continuation lines carry one measured 180 ms gap instead of
// repeating the 800 ms duck pre-roll.
//
// Run: npm test -- exchange-air-gap

import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';

// config.ts resolves state paths at import time, so STATE_DIR comes first.
const STATE = mkdtempSync(join(tmpdir(), 'subwave-exchange-gap-'));
process.env.STATE_DIR = STATE;

const { config } = await import('../src/config.js');
const { airVoiceExchange, airVoiceExchangeStreaming, voiceBusy } = await import('../src/broadcast/queue/voice-io.js');
const { pollVoiceMarker, resetVoiceMarkers, VOICE_MARKER_POLL_MS } = await import('../src/broadcast/queue/voice-marker.js');
const { EXCHANGE_GAP_MS, VOICE_LEADIN_MS } = await import('../src/broadcast/queue/voice-io.js');

after(async () => {
  resetVoiceMarkers();
  await removeTempDir(STATE);
});

// The handoff path awaits real file I/O (waitForConsumed's stat), which runs on
// libuv's threadpool and is not mock time. A round trip of our own through the
// same pool lets an in-flight one finish, however busy the host is.
async function flush() {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setImmediate(resolve));
    await stat(STATE);
  }
}

// 44-byte canonical WAV header: `dataBytes` of audio at `byteRate` = 1s.
function writeWav(path: string, dataBytes: number, byteRate: number) {
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);          // fmt chunk size
  buf.writeUInt16LE(1, 20);           // PCM
  buf.writeUInt16LE(1, 22);           // mono
  buf.writeUInt32LE(byteRate, 24);    // sample rate
  buf.writeUInt32LE(byteRate, 28);    // byteRate (fmt body offset 8)
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  writeFileSync(path, buf);
}

// Advance mock time in small steps until the next handoff lands: a single
// large tick cannot carry a chain of sleeps more than one step.
async function untilHandoff(t: { mock: { timers: { tick: (ms: number) => void } } }) {
  for (let i = 0; i < 40 && !existsSync(config.liquidsoap.sayFile); i++) {
    t.mock.timers.tick(50);
    await flush();
  }
}

async function consumeHandoff(): Promise<string | null> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      if (!existsSync(config.liquidsoap.sayFile)) return null;
      const uri = readFileSync(config.liquidsoap.sayFile, 'utf8');
      unlinkSync(config.liquidsoap.sayFile);
      return uri;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return null;
      if (code !== 'EBUSY' && code !== 'EPERM') throw error;
      // Windows keeps a file owned while waitForConsumed's async stat closes.
      await flush();
    }
  }
  throw new Error(`handoff stayed locked: ${config.liquidsoap.sayFile}`);
}

async function clearHandoff() {
  await consumeHandoff();
}

test('the next line is handed over before the current one finishes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const first = join(STATE, 'first.wav');
  const second = join(STATE, 'second.wav');
  writeWav(first, 8000, 8000);
  writeWav(second, 8000, 8000);
  await clearHandoff();

  const queued: { voiceId: string; clipMs: number; estimatedAirInMs: number }[] = [];
  const exchange = airVoiceExchange(config.liquidsoap.sayFile, [
    { wavPath: first, text: 'The host opens.', gainDb: 0, onQueued: q => queued.push(q) },
    { wavPath: second, text: 'The guest answers.', gainDb: -10, onQueued: q => queued.push(q) },
  ]);
  await flush();

  assert.ok(existsSync(config.liquidsoap.sayFile), 'the first line reaches say.txt');
  const firstUri = readFileSync(config.liquidsoap.sayFile, 'utf8');
  assert.match(firstUri, /first\.wav/);
  assert.doesNotMatch(firstUri, /subwave_no_leadin/, 'the opening line keeps its lead-in: the duck starts up');
  assert.equal(queued.length, 2, 'every line is announced before any of it airs');
  assert.equal(
    queued[1].estimatedAirInMs - queued[0].estimatedAirInMs,
    1000 + EXCHANGE_GAP_MS,
    'the second forecast follows the first clip and one short inter-speaker gap',
  );

  // poll_voice consumes the file. The next line must land straight away: the
  // first is still inside its playback hold (clip + lead-in + tail > 1s).
  await consumeHandoff();
  t.mock.timers.tick(150);   // the handoff reader's 100 ms consumption poll
  await flush();

  assert.ok(existsSync(config.liquidsoap.sayFile), 'the second line is preloaded behind the first');
  const secondUri = readFileSync(config.liquidsoap.sayFile, 'utf8');
  assert.match(secondUri, /second\.wav/);
  assert.match(secondUri, /liq_amplify="-10 dB"/, 'the second speaker keeps their gain');
  assert.match(secondUri, /subwave_no_leadin="true"/, 'a continuation line tells the mixer to skip the dead-air lead-in');
  assert.match(secondUri, /subwave_exchange_gap="true"/, 'the mixer inserts the measured continuation gap');
  assert.notEqual(secondUri, firstUri, 'each line carries its own voice id');

  const handoffs = await exchange;
  assert.equal(handoffs.length, 2);
  assert.ok(handoffs[0] && handoffs[1]);
  assert.notEqual(handoffs[0]!.voiceId, handoffs[1]!.voiceId);
  assert.equal(handoffs[0]!.clipMs, 1000);
  assert.equal(handoffs[1]!.clipMs, 1000);
  assert.equal(voiceBusy(), true, 'one reservation covers the whole conversation');

  await consumeHandoff();
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(voiceBusy(), false, 'the lock is released after the last line');
});

test('streamed transport publishes the opener before a later render resolves', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  resetVoiceMarkers();
  const first = join(STATE, 'stream-first.wav');
  const second = join(STATE, 'stream-second.wav');
  writeWav(first, 8000, 8000);
  writeWav(second, 8000, 8000);
  await clearHandoff();
  let releaseSecond: (value: { wavPath: string; text: string; gainDb: number }) => void = () => {};
  const secondRender = new Promise<{ wavPath: string; text: string; gainDb: number }>(
    resolve => { releaseSecond = resolve; },
  );

  const exchange = airVoiceExchangeStreaming(config.liquidsoap.sayFile, [
    Promise.resolve({ wavPath: first, text: 'Opening voice.', gainDb: 0 }),
    secondRender,
  ]);
  await untilHandoff(t);
  assert.match(readFileSync(config.liquidsoap.sayFile, 'utf8'), /stream-first\.wav/,
    'the opener reaches the mixer while turn two is still rendering');
  assert.equal(voiceBusy(), true, 'one reservation owns the growing exchange');

  releaseSecond({ wavPath: second, text: 'Answering voice.', gainDb: -3 });
  await consumeHandoff();
  await untilHandoff(t);
  const continuation = readFileSync(config.liquidsoap.sayFile, 'utf8');
  assert.match(continuation, /stream-second\.wav/);
  assert.match(continuation, /subwave_exchange_gap="true"/);
  await consumeHandoff();
  const handoffs = await exchange;
  assert.ok(handoffs[0] && handoffs[1], 'render order and handoff order are both preserved');
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(voiceBusy(), false);
});

test('a render that misses the refill window is not queued after a gap', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  resetVoiceMarkers();
  const first = join(STATE, 'late-first.wav');
  const second = join(STATE, 'late-second.wav');
  writeWav(first, 8000, 8000);
  writeWav(second, 8000, 8000);
  await clearHandoff();
  let releaseSecond: (value: { wavPath: string; text: string; gainDb: number }) => void = () => {};
  const late = new Promise<{ wavPath: string; text: string; gainDb: number }>(
    resolve => { releaseSecond = resolve; },
  );
  const errors: unknown[] = [];
  const exchange = airVoiceExchangeStreaming(config.liquidsoap.sayFile, [
    Promise.resolve({ wavPath: first, text: 'Opening voice.', gainDb: 0 }),
    late,
  ], { onWriteError: err => errors.push(err) });
  await untilHandoff(t);
  assert.match(readFileSync(config.liquidsoap.sayFile, 'utf8'), /late-first\.wav/);
  await consumeHandoff();
  t.mock.timers.tick(3_000);
  await flush();
  releaseSecond({ wavPath: second, text: 'Too late.', gainDb: 0 });
  const handoffs = await exchange;
  assert.ok(handoffs[0], 'the opener already owns the air path');
  assert.equal(handoffs[1], null, 'late speech never reaches the handoff');
  assert.match(String(errors[0]), /queue drained/);
  t.mock.timers.tick(5_000);
  await flush();
});

test('a later render rejection stops at the opener without an unhandled rejection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  resetVoiceMarkers();
  const first = join(STATE, 'rejected-first.wav');
  writeWav(first, 8000, 8000);
  await clearHandoff();
  const errors: unknown[] = [];
  const exchange = airVoiceExchangeStreaming(config.liquidsoap.sayFile, [
    Promise.resolve({ wavPath: first, text: 'Opening voice.', gainDb: 0 }),
    Promise.reject(new Error('render failed')),
  ], { onWriteError: err => errors.push(err) });
  await untilHandoff(t);
  assert.match(readFileSync(config.liquidsoap.sayFile, 'utf8'), /rejected-first\.wav/);
  await consumeHandoff();
  const handoffs = await exchange;
  assert.ok(handoffs[0]);
  assert.equal(handoffs[1], null);
  assert.match(String(errors[0]), /render failed/);
  t.mock.timers.tick(5_000);
  await flush();
});

test('a boundary claimed mid-exchange drops the lines that have not landed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const wav = join(STATE, 'gate.wav');
  writeWav(wav, 8000, 8000);
  await clearHandoff();

  let checks = 0;
  const exchange = airVoiceExchange(config.liquidsoap.sayFile, [
    { wavPath: wav, text: 'One.', gainDb: 0 },
    { wavPath: wav, text: 'Two.', gainDb: 0 },
    { wavPath: wav, text: 'Three.', gainDb: 0 },
  ], { beforeWrite: () => ++checks === 1 });
  await flush();

  await consumeHandoff();
  t.mock.timers.tick(150);
  await flush();

  const handoffs = await exchange;
  assert.equal(checks, 2, 'the gate is asked again after the handoff wait');
  assert.ok(handoffs[0], 'the line that already landed airs');
  assert.equal(handoffs[1], null);
  assert.equal(handoffs[2], null);
  assert.equal(existsSync(config.liquidsoap.sayFile), false, 'nothing further reaches the mixer');

  // The one landed line holds for its clip (1 s) + lead-in (0.8 s) + tail
  // (0.7 s). Counting the two cancelled lines would hold until 5.9 s and stall
  // the very handoff that claimed the boundary.
  t.mock.timers.tick(3_000);
  await flush();
  assert.equal(voiceBusy(), false, 'the cancelled lines do not hold the voice channel');
});

// A stand-in for poll_voice + voice_queue + voice_marker: consumes say.txt,
// queues the lead-in unless the clip carries subwave_no_leadin, and writes each
// clip's marker to voice-playing.json at the moment that clip starts.
function fakeMixer(durations: Map<string, number>) {
  let queueEndAt = 0;
  const pending: { at: number; voiceId: string }[] = [];
  const starts: number[] = [];
  return {
    starts,
    async step(now: number) {
      if (existsSync(config.liquidsoap.sayFile)) {
        const uri = await consumeHandoff();
        if (!uri) return;
        const voiceId = /subwave_voice="([^"]+)"/.exec(uri)![1];
        const wav = uri.slice(uri.lastIndexOf(':') + 1);
        const leadin = uri.includes('subwave_no_leadin="true"') ? EXCHANGE_GAP_MS : VOICE_LEADIN_MS;
        const at = Math.max(now, queueEndAt) + leadin;
        queueEndAt = at + durations.get(wav)!;
        pending.push({ at, voiceId });
        starts.push(at);
      }
      while (pending.length && pending[0].at <= now) {
        const { at, voiceId } = pending.shift()!;
        writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId, startedAt: at / 1000 }));
        pollVoiceMarker();
      }
    },
  };
}

test('short middle lines keep ordered air acknowledgements without a lead-in workaround', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  assert.ok(VOICE_MARKER_POLL_MS <= EXCHANGE_GAP_MS,
    'the production poll can see a short turn before the continuation marker replaces it');
  // Line 2 is shorter than the old marker reader's 500 ms poll. Sweeping line 1's
  // length moves line 2's moment on air across every phase of that poll.
  for (const firstMs of [1000, 1100, 1200, 1300, 1400]) {
    resetVoiceMarkers();
    await clearHandoff();
    // A mixer that has spoken before, so every line waits for its marker.
    writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId: 'earlier', startedAt: Date.now() / 1000 }));
    const durations = new Map<string, number>();
    const wavs = [firstMs, 300, 1000].map((ms, i) => {
      const wav = join(STATE, `short-${firstMs}-${i}.wav`);
      writeWav(wav, ms * 8, 8000);
      durations.set(wav, ms);
      return wav;
    });
    const mixer = fakeMixer(durations);
    const airedOrder: number[] = [];
    const airedAt: (number | null)[] = [null, null, null];
    let delivered: (Awaited<ReturnType<typeof airVoiceExchange>>) | null = null;
    void airVoiceExchange(config.liquidsoap.sayFile, wavs.map((wavPath, i) => ({
      wavPath, text: `Line ${i}.`, gainDb: 0,
      awaitAir: () => Promise.resolve(Date.now() + i),
    })))
      .then(handoffs => {
        delivered = handoffs;
        handoffs.forEach((h, i) => h?.aired.then(at => { airedOrder.push(i); airedAt[i] = at; }));
      });
    // Well short of the 20 s air timeout, and past the whole conversation.
    for (let ms = 0; ms < 6_000; ms += 25) {
      t.mock.timers.tick(25);
      await flush();
      await mixer.step(Date.now());
      await flush();
    }
    assert.equal(delivered ? (delivered as (unknown | null)[]).filter(Boolean).length : 0, 3,
      'all three handoffs reach the mixer');
    assert.deepEqual(airedOrder, [0, 1, 2], `line 1 at ${firstMs} ms: every line resolves, in the order it was spoken`);
    assert.equal(airedAt.every(value => value != null), true,
      `line 1 at ${firstMs} ms: each line keeps an air acknowledgement`);
    assert.ok(airedAt[1]! >= airedAt[0]! && airedAt[2]! >= airedAt[1]!,
      `line 1 at ${firstMs} ms: acknowledgements remain ordered`);
    t.mock.timers.tick(10_000);
    await flush();
  }
});

test('every continuation skips the 800 ms lead-in and takes one short gap', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const long = join(STATE, 'long.wav');
  const short = join(STATE, 'short.wav');
  writeWav(long, 8000, 8000);    // 1 s
  writeWav(short, 2400, 8000);   // 0.3 s
  const notAWav = join(STATE, 'missing.wav'); // unmeasurable: its length is only an estimate
  writeFileSync(notAWav, 'not audio');
  await clearHandoff();
  const uris: string[] = [];
  const exchange = airVoiceExchange(config.liquidsoap.sayFile, [
    { wavPath: long, text: 'One.', gainDb: 0 },
    { wavPath: short, text: 'Two.', gainDb: 0 },
    { wavPath: long, text: 'Three.', gainDb: 0 },
    { wavPath: notAWav, text: 'Four words of text.', gainDb: 0 },
    { wavPath: long, text: 'Five.', gainDb: 0 },
  ]);
  await flush();
  for (let i = 0; i < 5; i++) {
    await untilHandoff(t);
    uris.push((await consumeHandoff())!);
  }
  await exchange;
  assert.deepEqual(
    uris.map(u => u.includes('subwave_no_leadin="true"')),
    [false, true, true, true, true],
    'only the opener gets a duck pre-roll',
  );
  assert.deepEqual(
    uris.map(u => u.includes('subwave_exchange_gap="true"')),
    [false, true, true, true, true],
    'every continuation gets one measured 180 ms gap',
  );
  t.mock.timers.tick(30_000);
  await flush();
});

test('an unconsumed handoff stops the exchange without overwriting a turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const first = join(STATE, 'stalled-first.wav');
  const second = join(STATE, 'stalled-second.wav');
  writeWav(first, 8000, 8000);
  writeWav(second, 8000, 8000);
  await clearHandoff();
  const exchange = airVoiceExchange(config.liquidsoap.sayFile, [
    { wavPath: first, text: 'The host opens.', gainDb: 0 },
    { wavPath: second, text: 'The guest answers.', gainDb: 0 },
  ]);
  await untilHandoff(t);
  assert.match(readFileSync(config.liquidsoap.sayFile, 'utf8'), /stalled-first\.wav/);
  // The mixer never takes the first line. The transport waits out its
  // consumption window, then refuses to replace an ordered turn.
  for (let i = 0; i < 100; i++) {
    t.mock.timers.tick(50);
    await flush();
  }
  const handoffs = await exchange;
  const uri = readFileSync(config.liquidsoap.sayFile, 'utf8');
  assert.match(uri, /stalled-first\.wav/, 'the first line is never overwritten');
  assert.doesNotMatch(uri, /stalled-second/, 'the later line is not queued out of order');
  assert.ok(handoffs[0]);
  assert.equal(handoffs[1], null);
  await consumeHandoff();
  t.mock.timers.tick(3_000);
  await flush();
  assert.equal(voiceBusy(), false, 'only the landed opener holds the chain');
  t.mock.timers.tick(30_000);
  await flush();
});
