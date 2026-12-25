// A Fish Audio model with no speed control still speaks at the DJ's pace (#2814).
// Drives the real cloud speak() with api.fish.audio stubbed, so the pacing step
// after the refusal is the one that airs. Needs ffmpeg; skipped without it.
// Run: npm test -- fish-model-speed

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-fish-speed-'));
process.env.STATE_DIR = stateRoot;
process.env.FISH_API_KEY = 'test-only-key';

const settings = await import('../src/settings.js');
await settings.load();
const { hasFfmpeg } = await import('../src/audio/audio-import.js');
const { speak } = await import('../src/llm/internal/speech/cloud-speech.js');

const REFUSAL = 'Model s3-pro-free does not support custom prosody speed control (prosody.speed). '
  + 'Omit it to use the default speed (1.0), or use a paid model.';

// Seconds of audio in a decoded copy, so an MP3 and a WAV are measured alike.
function seconds(file: string): number {
  const pcm = execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', '-',
  ], { maxBuffer: 1 << 26 });
  return pcm.length / 2 / 8000;
}

test('a refused speed is set by the station, and normal speed is left alone', async (t) => {
  t.after(() => removeTempDir(stateRoot));
  if (!(await hasFfmpeg())) return t.skip('ffmpeg is not installed');

  const tone = path.join(stateRoot, 'tone.mp3');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=3',
    '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', tone,
  ]);
  const mp3 = readFileSync(tone);

  const sent: Array<unknown> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(input)).hostname, 'api.fish.audio');
    const { prosody } = JSON.parse(String(init?.body)) as { prosody?: unknown };
    sent.push(prosody);
    if (prosody) {
      return new Response(JSON.stringify({ message: REFUSAL }), {
        status: 400, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(new Uint8Array(mp3), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }) as typeof fetch;

  const cloudOverride = { provider: 'fish-audio', model: 's3-pro-free', voice: 'voice-abc' };
  try {
    // A late-evening pace: refused, asked again without it, then slowed here.
    const slow = await speak('Good evening.', { cloudOverride, speedScale: 0.8 });
    assert.deepEqual(sent, [{ speed: 0.8 }, undefined]);
    assert.ok(Math.abs(seconds(slow) - 3 / 0.8) < 0.15, `slowed to ${seconds(slow)}s`);
    assert.equal(path.extname(slow), '.wav');
    assert.equal(existsSync(slow.replace(/\.wav$/, '.mp3')), false);

    // The next line goes straight out without the field, at a caller's path.
    sent.length = 0;
    const named = path.join(stateRoot, 'line.wav');
    assert.equal(await speak('Good evening.', { cloudOverride, speedScale: 1.2, outPath: named }), named);
    assert.deepEqual(sent, [undefined]);
    assert.ok(Math.abs(seconds(named) - 3 / 1.2) < 0.15, `sped up to ${seconds(named)}s`);

    // Normal speed is Fish's own file, never re-encoded.
    sent.length = 0;
    const plain = await speak('Good evening.', { cloudOverride, speedScale: 1 });
    assert.deepEqual(sent, [undefined]);
    assert.deepEqual(readFileSync(plain), mp3);
  } finally {
    globalThis.fetch = realFetch;
  }
});
