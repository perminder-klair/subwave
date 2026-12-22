// The analyzer's local stdio worker (the AIO image's backend) under the
// failures of #2711. A worker that dies as it turns ready, or closes its stdin,
// fails the request rather than crashing the controller; an interpreter that
// cannot be spawned rejects, and the next request spawns afresh; and a late
// exit from a worker that shutdown() let a replacement start beside cannot
// clear the replacement or fail its requests.
//
// Without the fix the first two cases take the test process down (an EPIPE on
// the worker's stdin, a spawn 'error' with no listener), so reaching the
// assertions is most of the proof.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-analyzer-worker-'));
const spawnLog = join(dir, 'spawns.log');

// The worker runs as its own interpreter: the analyzer passes ANALYZE_WORKER
// as its argument, which it ignores, but that file must exist for the local
// backend to be configured. The analyzer spreads process.env into the child at
// spawn, so FAKE_* pick the case per spawn. `answers` ignores SIGTERM, as a
// worker busy in native code can, and exits FAKE_EXIT_DELAY seconds after its
// stdin closes.
const python = join(dir, 'python');
writeFileSync(python, `#!/bin/sh
echo $$ >> "${spawnLog}"
case "$FAKE_WORKER_MODE" in
  dies-after-ready) echo '{"ready":true}'; exit 1 ;;
  closes-stdin) exec 0<&-; echo '{"ready":true}'; exec sleep 60 ;;
  answers)
    trap '' TERM
    echo '{"ready":true}'
    while IFS= read -r line; do
      id=$(printf '%s\\n' "$line" | sed -n 's/.*"id":"\\([^"]*\\)".*/\\1/p')
      sleep "\${FAKE_ANSWER_DELAY:-0}"
      printf '{"id":"%s","ok":true,"bpm":120}\\n' "$id"
    done
    sleep "\${FAKE_EXIT_DELAY:-0}"
    exit 0 ;;
esac
exit 3
`);
chmodSync(python, 0o755);
const workerScript = join(dir, 'analyze_worker.py');
writeFileSync(workerScript, '');

process.env.ANALYZE_PYTHON = python;
process.env.ANALYZE_WORKER = workerScript;
process.env.ANALYZE_URL = 'http://127.0.0.1:9'; // nothing listens: the local backend serves
process.env.ANALYZE_REQUEST_TIMEOUT_MS = '20000';

const analyzer = await import('../src/music/analyzer.js');

function spawnedPids(): number[] {
  try {
    return readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}
const spawns = () => spawnedPids().length;

test.after(async () => {
  process.env.FAKE_EXIT_DELAY = '0';
  analyzer.shutdown();
  // Without the exit guard the replacement is left running unowned, its stdin
  // open and SIGTERM ignored, so nothing else would end it. Only a stand-in
  // this process still parents is killed, never a pid since reused.
  for (const pid of spawnedPids()) {
    const parent = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
    if (Number(parent) === process.pid) process.kill(pid, 'SIGKILL');
  }
  await removeTempDir(dir);
});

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

const analyse = (what: string) => within(analyzer.analyzePath(join(dir, 'track.flac')), 10_000, what);

test('a worker that dies as it turns ready fails the request', async () => {
  process.env.FAKE_WORKER_MODE = 'dies-after-ready';
  await assert.rejects(() => analyse('dies-after-ready'), { message: 'analyze worker exited (1)' });
});

test('a worker that closes its stdin is stopped, and the request fails at once', async () => {
  // The stand-in would sleep 60 s and the request time out at 20 s: only the
  // kill ends it inside the deadline.
  process.env.FAKE_WORKER_MODE = 'closes-stdin';
  await assert.rejects(() => analyse('closes-stdin'), { message: 'analyze worker exited (SIGTERM)' });
});

test('an interpreter that cannot be spawned rejects, and the next request spawns afresh', async () => {
  process.env.FAKE_WORKER_MODE = 'answers';
  process.env.FAKE_ANSWER_DELAY = '0';
  chmodSync(python, 0o644);
  try {
    await assert.rejects(() => analyse('failed spawn'), /EACCES/);
    await assert.rejects(() => analyse('failed spawn, again'), /EACCES/);
  } finally {
    chmodSync(python, 0o755);
  }
  // Left set, the failed boot would answer this request with its own ready
  // timeout instead of spawning.
  const result = await analyse('spawn after the failure');
  assert.equal(result.bpm, 120);
});

test("a late exit from the worker shutdown() replaced leaves the replacement and its requests alone", async () => {
  process.env.FAKE_WORKER_MODE = 'answers';
  process.env.FAKE_ANSWER_DELAY = '0';
  process.env.FAKE_EXIT_DELAY = '1'; // the old worker exits 1 s after shutdown()
  analyzer.shutdown(); // the previous test's worker, spawned without the delay
  const first = spawns();
  assert.equal((await analyse('old worker')).bpm, 120);
  assert.equal(spawns(), first + 1);
  analyzer.shutdown();

  // The replacement answers 2 s after the request, so the old worker's exit
  // lands while the request is in flight.
  process.env.FAKE_ANSWER_DELAY = '2';
  process.env.FAKE_EXIT_DELAY = '0';
  const before = spawns();
  assert.equal((await analyse('replacement')).bpm, 120);
  assert.equal(spawns(), before + 1);

  // Still the current worker: a cleared state would spawn a third one here
  // and leave the replacement running unowned.
  process.env.FAKE_ANSWER_DELAY = '0';
  assert.equal((await analyse('replacement, again')).bpm, 120);
  assert.equal(spawns(), before + 1);
});
