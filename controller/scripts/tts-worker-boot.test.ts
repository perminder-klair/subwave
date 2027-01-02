// The Chatterbox and PocketTTS local workers' boot. A boot that fails is
// reaped, so the worker that replaces it is the only Python child left: each
// engine's model stays resident in its worker, a few GB for Chatterbox. A boot
// slower than the ready limit is not a failure: the line that waited falls
// back, and the next line waits on the same child, because a first boot can be
// downloading the model and a child killed part-way starts that download again.
// Kokoro reaps at its limit instead (kokoro.ts failReady): its model ships in
// the image, so a boot past it is stuck rather than slow.
//
// The workers are a stand-in interpreter that logs its pid per spawn, so the
// children can be counted and checked for life.
//
// Run: npm test -- tts-worker-boot

import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-tts-boot-'));
const spawnLog = join(dir, 'spawns.log');

// FAKE_MODE is read per spawn (both engines spread process.env into the child).
// `fatal-stays` says its model failed and lives on, which the real workers
// never do (they exit), so only a reap can end it. `slow-ready` turns ready
// FAKE_READY_DELAY seconds in, as a boot still fetching its model does.
const python = join(dir, 'python');
writeFileSync(python, `#!/bin/sh
echo $$ >> "${spawnLog}"
case "$FAKE_MODE" in
  fatal-stays) echo '{"id":null,"ok":false,"fatal":true,"error":"model load failed: stand-in"}'; exec sleep 30 ;;
  slow-ready) sleep "$FAKE_READY_DELAY" ;;
esac
echo '{"ready":true}'
while IFS= read -r line; do
  id=$(printf '%s\\n' "$line" | sed -n 's/.*"id":"\\([^"]*\\)".*/\\1/p')
  printf '{"id":"%s","ok":true,"path":"/stand-in/%s.wav"}\\n' "$id" "$id"
done
exit 0
`);
chmodSync(python, 0o755);

process.env.CHATTERBOX_PYTHON = python;
process.env.POCKET_TTS_PYTHON = python;
delete process.env.TTS_HEAVY_URL; // the local-spawn path, not the sidecar

const chatterbox = await import('../src/audio/chatterbox.js');
const pocketTts = await import('../src/audio/pocketTts.js');

interface Engine {
  speak: (text: string) => Promise<string>;
  stop: () => void;
  _setReadyTimeoutForTests: (ms: number | null) => void;
}
const ENGINES: Array<[string, Engine]> = [
  ['chatterbox', chatterbox as unknown as Engine],
  ['pocket-tts', pocketTts as unknown as Engine],
];

function spawned(): number[] {
  try {
    return readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// A reaped child is gone once its exit lands; a leaked one is still there.
async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await sleep(50);
  }
  return !alive(pid);
}

async function spawnedAfter(count: number): Promise<number[]> {
  for (let i = 0; i < 100 && spawned().length <= count; i++) await sleep(20);
  return spawned().slice(count);
}

after(async () => {
  for (const [, engine] of ENGINES) engine.stop();
  for (const pid of spawned()) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  await removeTempDir(dir);
});

for (const [name, engine] of ENGINES) {
  test(`${name}: a boot that fails is reaped, and the next line's worker is the only child left`, async () => {
    const before = spawned().length;
    process.env.FAKE_MODE = 'fatal-stays';
    await assert.rejects(() => engine.speak('a line over a failed boot'), /model load failed: stand-in/);
    const [failed] = await spawnedAfter(before);
    assert.ok(failed, 'the boot spawned a child');
    assert.ok(await goneWithin(failed, 3000), `the failed boot's child (pid ${failed}) is still running`);

    process.env.FAKE_MODE = 'ready';
    assert.match(await engine.speak('the next line'), /^\/stand-in\/.+\.wav$/);
    const children = spawned().slice(before);
    assert.equal(children.length, 2, 'one child for the failed boot, one for its replacement');
    assert.deepEqual(children.filter(alive), [children[1]], 'only the replacement is resident');
    engine.stop();
    assert.ok(await goneWithin(children[1], 3000), 'stop() reaps the resident worker');
  });

  test(`${name}: a boot past the ready limit keeps going, and the next line waits on the same child`, async () => {
    const before = spawned().length;
    process.env.FAKE_MODE = 'slow-ready';
    process.env.FAKE_READY_DELAY = '1.5';
    engine._setReadyTimeoutForTests(300);
    try {
      await assert.rejects(() => engine.speak('a line the boot is too slow for'), /ready timeout/);
      const [booting] = await spawnedAfter(before);
      assert.ok(booting && alive(booting), 'the slow boot is still running after the limit');

      // Reaping it here would start its download again from the beginning;
      // spawning beside it would leave two models resident.
      engine._setReadyTimeoutForTests(10_000);
      assert.match(await engine.speak('the next line'), /^\/stand-in\/.+\.wav$/);
      assert.deepEqual(spawned().slice(before), [booting], 'the next line used the same child');
      assert.match(await engine.speak('and the one after'), /^\/stand-in\/.+\.wav$/);
      assert.equal(spawned().length, before + 1, 'still one child');
    } finally {
      engine._setReadyTimeoutForTests(null);
      engine.stop();
    }
  });
}
