// The local Kokoro worker is let go while the programme is paused and loaded
// again as it resumes (src/audio/kokoro-pause-release.ts). Run through the real
// pause switch (listeners.ts) and the real Kokoro client, with a stand-in
// interpreter that logs its pid per spawn so the children can be counted and
// checked for life.
//
// Run: npm test -- kokoro-pause-release

import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-kokoro-release-'));
const spawnLog = join(dir, 'spawns.log');
const python = join(dir, 'python');
// A line holding "slow" takes a second to render.
writeFileSync(python, `#!/bin/sh
echo $$ >> "${spawnLog}"
echo '{"ready":true}'
while IFS= read -r line; do
  id=$(printf '%s\\n' "$line" | sed -n 's/.*"id":"\\([^"]*\\)".*/\\1/p')
  case "$line" in *slow*) sleep 1 ;; esac
  printf '{"id":"%s","ok":true,"path":"/stand-in/%s.wav"}\\n' "$id" "$id"
done
`);
chmodSync(python, 0o755);
process.env.STATE_DIR = dir;
process.env.KOKORO_PYTHON = python;
delete process.env.KOKORO_URL;

const kokoro = await import('../src/audio/kokoro.js');
const listeners = await import('../src/broadcast/listeners.js');
const { startKokoroPauseRelease } = await import('../src/audio/kokoro-pause-release.js');

const QUIET_MS = 300;
const logs: string[] = [];
startKokoroPauseRelease({
  onPausedChange: listeners.onProgrammePausedChange,
  releaseIfQuiet: kokoro.releaseIfQuiet,
  warm: kokoro.warm,
  log: line => { logs.push(line); },
  quietMs: QUIET_MS,
  checkMs: 40,
});

function spawned(): number[] {
  try {
    return readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
const living = () => spawned().filter(alive);
async function until(check: () => boolean, what: string, ms = 4000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out: ${what}`);
    await sleep(20);
  }
}
// Every test starts on air with no worker.
async function fresh() {
  listeners.setStreamIdle(false);
  listeners.setStreamOffAir(false);
  kokoro.stop();
  await until(() => living().length === 0, 'the last test\'s worker to exit');
  logs.length = 0;
  return spawned().length;
}

after(async () => {
  kokoro.stop();
  for (const pid of spawned()) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  await removeTempDir(dir);
});

test('on air the worker stays, however long it is quiet', async () => {
  await fresh();
  await kokoro.speak('a line');
  await sleep(QUIET_MS * 3);
  assert.equal(living().length, 1);
  assert.deepEqual(logs, []);
});

for (const [name, set] of [['an idle pause', listeners.setStreamIdle], ['off air', listeners.setStreamOffAir]] as const) {
  test(`${name}: the worker is let go, and is loaded again as the programme resumes`, async () => {
    const before = await fresh();
    await kokoro.speak('a line');
    set(true);
    await until(() => living().length === 0, 'the release');
    await sleep(QUIET_MS);
    assert.equal(spawned().length, before + 1, 'nothing loads it again while paused');

    set(false);
    await until(() => living().length === 1, 'the reload, with no line asked for');
    assert.match(await kokoro.speak('the first line back'), /^\/stand-in\//);
    assert.equal(spawned().length, before + 2, 'the first line used the worker the resume loaded');
  });
}

test('an idle pause that ends while off air loads nothing until the station is back on', async () => {
  const before = await fresh();
  await kokoro.speak('a line');
  listeners.setStreamIdle(true);
  listeners.setStreamOffAir(true);
  await until(() => living().length === 0, 'the release');
  listeners.setStreamIdle(false);
  await sleep(150);
  assert.equal(spawned().length, before + 1);
  listeners.setStreamOffAir(false);
  await until(() => living().length === 1, 'the reload');
});

test('a station that never spoke Kokoro does not load it on resume', async () => {
  const before = await fresh();
  listeners.setStreamIdle(true);
  await sleep(QUIET_MS * 2);
  listeners.setStreamIdle(false);
  await sleep(150);
  assert.equal(spawned().length, before);
});

test('a pause shorter than the quiet time leaves the worker alone', async () => {
  const before = await fresh();
  await kokoro.speak('a line');
  listeners.setStreamIdle(true);
  await sleep(QUIET_MS / 3);
  listeners.setStreamIdle(false);
  await sleep(QUIET_MS * 2);
  assert.equal(living().length, 1);
  assert.equal(spawned().length, before + 1);
});

test('a line rendering as the programme pauses is finished, and the quiet time runs from its end', async () => {
  await fresh();
  await kokoro.speak('a line');
  const line = kokoro.speak('a slow line');
  listeners.setStreamIdle(true);
  await sleep(QUIET_MS * 2);
  assert.equal(living().length, 1, 'still rendering, well past the quiet time');
  assert.match(await line, /^\/stand-in\//);
  await sleep(QUIET_MS / 3);
  assert.equal(living().length, 1, 'quiet only since the line came back');
  await until(() => living().length === 0, 'the release');
});

test('a preview during the pause still renders, and its worker is let go after it', async () => {
  const before = await fresh();
  await kokoro.speak('a line');
  listeners.setStreamOffAir(true);
  await until(() => living().length === 0, 'the first release');
  assert.match(await kokoro.speak('a preview'), /^\/stand-in\//);
  assert.equal(spawned().length, before + 2);
  await until(() => living().length === 0, 'the second release');
});

test('the pause listeners hear the change, not each half of it, and one that throws stops no other', () => {
  listeners.setStreamIdle(false);
  listeners.setStreamOffAir(false);
  const heard: boolean[] = [];
  const realError = console.error;
  console.error = () => {};
  try {
    let broken = true;
    listeners.onProgrammePausedChange(() => { if (broken) throw new Error('broken listener'); });
    listeners.onProgrammePausedChange(paused => { heard.push(paused); });
    listeners.setStreamIdle(true);
    listeners.setStreamOffAir(true);
    listeners.setStreamIdle(true);
    listeners.setStreamIdle(false);
    listeners.setStreamOffAir(false);
    listeners.setStreamOffAir(false);
    broken = false;
  } finally {
    console.error = realError;
  }
  assert.deepEqual(heard, [true, false]);
});
