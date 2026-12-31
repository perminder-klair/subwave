// A child that stops reading its stdin fails the line, never the controller
// (#2711). Piper is handed each line on a fresh process's stdin, and the
// Kokoro, Chatterbox and PocketTTS workers take requests on a resident one's.
// A write that finds the reader gone fails with EPIPE on the stdin stream,
// which the child's own 'error' listener does not cover, and a stream error
// nobody hears is an uncaught exception.
//
// Without the fix most of this file does not fail an assertion: the EPIPE
// takes the test process down, so reaching the assertions is most of the
// proof. The closed-stdin cases fail on their deadline instead, because a
// worker that is only logged about, not stopped, holds the line until it exits
// by itself.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-worker-stdin-'));

function script(name: string, body: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}`);
  chmodSync(file, 0o755);
  return file;
}

// A Piper that exits 1 without reading a byte of its text.
process.env.PIPER_BIN = script('piper-unread.sh', 'exit 1\n');

// A resident worker, run as its own interpreter (the worker script argument is
// ignored). Each engine spreads process.env into the child at spawn, so
// FAKE_WORKER_MODE picks the case per test. Both cases print the ready line
// only after the state they set up, so the first request is written into it.
const worker = script('worker.sh', `case "$FAKE_WORKER_MODE" in
  dies-after-ready) echo '{"ready":true}'; exit 1 ;;
  closes-stdin) exec 0<&-; echo '{"ready":true}'; exec sleep 60 ;;
esac
exit 3
`);
process.env.KOKORO_PYTHON = worker;
process.env.CHATTERBOX_PYTHON = worker;
process.env.POCKET_TTS_PYTHON = worker;
// Each engine renders over HTTP when its server URL is set; clear them to
// exercise the local worker.
delete process.env.KOKORO_URL;
delete process.env.TTS_HEAVY_URL;

const piper = await import('../src/audio/piper.js');
const kokoro = await import('../src/audio/kokoro.js');
const chatterbox = await import('../src/audio/chatterbox.js');
const pocketTts = await import('../src/audio/pocketTts.js');
const { stopWorkerOnStdinError } = await import('../src/util/worker-stdin.js');

test.after(() => removeTempDir(dir));

// Fails a promise still pending at the deadline, naming what it waited on.
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: still waiting after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

test('Piper exiting before it reads its text rejects with its exit code', async () => {
  // About 200 KB, past any pipe buffer, so the write is still going when
  // Piper exits: the EPIPE is certain rather than a race.
  const text = 'Good evening, and welcome to the late show. '.repeat(4_600);
  assert.ok(text.length > 200_000);
  await assert.rejects(() => piper.speak(text), /^Error: Piper exited 1/);
});

const ENGINES: Array<[string, { speak: (text: string) => Promise<string> }]> = [
  ['kokoro', kokoro],
  ['chatterbox', chatterbox],
  ['pocket-tts', pocketTts],
];

for (const [name, engine] of ENGINES) {
  test(`${name}: a worker that dies as it turns ready fails the line`, async () => {
    process.env.FAKE_WORKER_MODE = 'dies-after-ready';
    await assert.rejects(
      () => within(engine.speak('a line for the late show'), 10_000, name),
      { message: `${name} worker exited (1)` },
    );
  });

  test(`${name}: a worker that closes its stdin is stopped, and the line fails at once`, async () => {
    // The stand-in would sleep 60 s: only the kill ends it inside the deadline.
    process.env.FAKE_WORKER_MODE = 'closes-stdin';
    await assert.rejects(
      () => within(engine.speak('a line for the late show'), 10_000, name),
      { message: `${name} worker exited (SIGTERM)` },
    );
  });
}

test('a stdin error stops only its own worker, never one started after it', async () => {
  const old = spawn('/bin/sh', ['-c', 'exec 0<&-; echo closed; exec sleep 60']);
  const replacement = spawn('/bin/sh', ['-c', 'exec sleep 60']);
  stopWorkerOnStdinError(old, 'old');
  stopWorkerOnStdinError(replacement, 'replacement');
  try {
    await once(old.stdout, 'data'); // its stdin is closed by now
    const exited = once(old, 'exit');
    old.stdin.write('a request\n');
    const [, signal] = await within(exited, 10_000, 'old worker');
    assert.equal(signal, 'SIGTERM');

    // A late error from the worker already gone sends no signal at all: its
    // pid may belong to another process by now.
    const kills: Array<NodeJS.Signals | number | undefined> = [];
    old.kill = (sig?: NodeJS.Signals | number) => { kills.push(sig); return false; };
    old.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    assert.deepEqual(kills, []);

    assert.equal(replacement.exitCode, null);
    assert.equal(replacement.signalCode, null);
  } finally {
    replacement.kill('SIGKILL');
    if (old.exitCode === null && old.signalCode === null) process.kill(old.pid!, 'SIGKILL');
  }
});
