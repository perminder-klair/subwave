// The resident JSON-lines worker the local Kokoro, Chatterbox and PocketTTS
// engines share (src/audio/json-lines-worker.ts), run against a stub worker
// process through boot, requests, a crash, each kind of boot failure, both
// ready-limit rules and stop. The engines' own tests (tts-worker-boot,
// tts-worker-spawn, worker-stdin-epipe) pin the same rules through each
// engine; this one pins the class itself, messages included, since every
// engine's log lines and errors come from here.
//
// The stub is a Node script run as the "python" interpreter. The spec's env
// picks its behaviour per spawn (STUB_MODE), and it logs its pid per spawn,
// so the children can be counted and checked for life.
//
// Run: npm test -- json-lines-worker

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { ResidentWorker, type ReadyLimit } from '../src/audio/json-lines-worker.js';

const dir = createTempDir(join(tmpdir(), 'subwave-json-lines-worker-'));

// Before ready it prints a line that is not JSON and a blank one, both to be
// skipped, and a stderr line. After ready it answers by the request's text.
const stubScript = join(dir, 'stub-worker.mjs');
writeFileSync(stubScript, `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
appendFileSync(process.env.STUB_SPAWN_LOG, process.pid + '\\n');
const say = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
const mode = process.env.STUB_MODE;
process.stderr.write('booting in ' + mode + '\\n\\n');
function serve() {
  process.stdout.write('not json\\n\\n');
  say({ ready: true, voice: process.env.STUB_VOICE });
  createInterface({ input: process.stdin }).on('line', (line) => {
    const req = JSON.parse(line);
    if (req.text === 'crash') process.exit(3);
    if (req.text === 'hang') return;
    if (req.text === 'refuse') return say({ id: req.id, ok: false, error: 'no such voice' });
    if (req.text === 'refuse-bare') return say({ id: req.id, ok: false });
    say({ id: 'someone-else', ok: true, path: '/stub/not-yours.wav' });
    const reply = JSON.stringify({ id: req.id, ok: true, path: '/stub/' + req.id + '.wav', text: req.text });
    if (req.text !== 'split') return process.stdout.write(reply + '\\n');
    // One reply across two writes: the line is framed by its newline.
    process.stdout.write(reply.slice(0, 10));
    setTimeout(() => process.stdout.write(reply.slice(10) + '\\n'), 30);
  });
}
if (mode === 'fatal-stays') {
  // The real workers exit after a fatal line; this one lives on, so only a
  // reap can end it.
  say({ id: null, ok: false, fatal: true, error: 'model load failed: stub' });
  setInterval(() => {}, 1000);
} else if (mode === 'exits-in-boot') {
  process.exit(4);
} else if (mode === 'slow-ready') {
  setTimeout(serve, Number(process.env.STUB_READY_DELAY_MS));
} else {
  serve();
}
`);

// Everything the class logs, as the booth would read it.
const logs: string[] = [];
const realError = console.error;
const realWarn = console.warn;
console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
console.warn = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };

const residents: ResidentWorker[] = [];
const spawnLogs: string[] = [];

interface Stub {
  mode: 'ready' | 'slow-ready' | 'fatal-stays' | 'exits-in-boot';
  readyDelayMs: number;
  python: string;
  spawnLog: string;
  readyLines: unknown[];
}

function stubWorker(
  readyLimit: ReadyLimit,
  { readyTimeoutMs = 10_000, requestTimeoutMs = 10_000 } = {},
): { stub: Stub; resident: ResidentWorker } {
  const stub: Stub = {
    mode: 'ready',
    readyDelayMs: 0,
    python: process.execPath,
    spawnLog: join(dir, `spawns-${spawnLogs.length}.log`),
    readyLines: [],
  };
  spawnLogs.push(stub.spawnLog);
  const resident = new ResidentWorker({
    name: 'stub',
    // Read at each spawn, so a test switches the next child's mode here.
    spawn: () => ({
      python: stub.python,
      script: stubScript,
      env: {
        NODE_OPTIONS: '',
        STUB_MODE: stub.mode,
        STUB_READY_DELAY_MS: String(stub.readyDelayMs),
        STUB_SPAWN_LOG: stub.spawnLog,
        STUB_VOICE: 'alba',
      },
    }),
    readyTimeoutMs,
    readyLimit,
    requestTimeoutMs,
    onReady: (msg) => { stub.readyLines.push(msg); },
  });
  residents.push(resident);
  return { stub, resident };
}

function spawned(stub: Stub): number[] {
  try {
    return readFileSync(stub.spawnLog, 'utf8').trim().split('\n').filter(Boolean).map(Number);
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

async function until(check: () => boolean, ms = 3000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(20);
  }
  return check();
}

// A reaped child is gone once its exit lands; a leaked one is still there.
const goneWithin = (pid: number, ms = 3000) => until(() => !alive(pid), ms);

// The pid logged by the child spawned after `count` earlier ones.
async function childAfter(stub: Stub, count: number): Promise<number> {
  await until(() => spawned(stub).length > count);
  const pid = spawned(stub)[count];
  assert.ok(pid, 'a child was spawned');
  return pid;
}

after(async () => {
  console.error = realError;
  console.warn = realWarn;
  for (const resident of residents) resident.stop();
  for (const log of spawnLogs) {
    let pids: number[] = [];
    try { pids = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(Number); } catch { /* none */ }
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }
  await removeTempDir(dir);
});

const RULES: ReadyLimit[] = ['fails-boot', 'bounds-wait'];

for (const rule of RULES) {
  test(`${rule}: a boot serves lines once ready, and lines during the boot share its one child`, async () => {
    const { stub, resident } = stubWorker(rule);
    const [a, b] = await Promise.all([resident.ensureWorker(), resident.ensureWorker()]);
    assert.equal(a, b, 'both lines got the same worker');
    assert.equal(spawned(stub).length, 1, 'one child for both');
    assert.equal(a.ready, true);
    // The spec's env reached the child, and onReady saw the whole ready line.
    assert.deepEqual(stub.readyLines, [{ ready: true, voice: 'alba' }]);
    assert.equal(await resident.ensureWorker(), a, 'a ready worker is reused');

    const reply = await a.send('r1', { text: 'hello', out: '/stub/r1.wav' });
    assert.deepEqual(reply, { id: 'r1', ok: true, path: '/stub/r1.wav', text: 'hello' }, 'the whole reply, the unknown id dropped');
    const split = await a.send('r2', { text: 'split' });
    assert.equal(split.path, '/stub/r2.wav', 'a reply across two chunks is one line');

    await assert.rejects(a.send('r3', { text: 'refuse' }), { message: 'no such voice' });
    await assert.rejects(a.send('r4', { text: 'refuse-bare' }), { message: 'stub request failed' });
    assert.equal(a.requests.size, 0, 'every answered request has left the map');

    assert.ok(logs.includes('[stub] bad json from worker: not json'), 'a line that is not JSON is logged and skipped');
    assert.ok(await until(() => logs.includes('[stub] booting in ready')), 'stderr is forwarded under the name, trimmed');
    resident.stop();
  });

  test(`${rule}: a request past its limit fails alone, and the worker goes on serving`, async () => {
    const { stub, resident } = stubWorker(rule, { requestTimeoutMs: 300 });
    const w = await resident.ensureWorker();
    await assert.rejects(w.send('slow-1', { text: 'hang' }), { message: 'stub request slow-1 timed out' });
    assert.equal(w.requests.size, 0);
    assert.equal((await w.send('next-1', { text: 'hello' })).path, '/stub/next-1.wav');
    assert.equal(await resident.ensureWorker(), w);
    assert.equal(spawned(stub).length, 1);
    resident.stop();
  });

  test(`${rule}: a crash fails every request it held, and the next line spawns afresh`, async () => {
    const { stub, resident } = stubWorker(rule);
    const w = await resident.ensureWorker();
    const [first] = spawned(stub);
    const held = w.send('held-1', { text: 'hang' });
    const crash = w.send('crash-1', { text: 'crash' });
    await assert.rejects(held, { message: 'stub worker exited (3)' });
    await assert.rejects(crash, { message: 'stub worker exited (3)' });
    assert.ok(logs.includes('[stub] worker exited code=3 signal=null'));
    assert.equal(resident.worker, null, 'the crashed worker is no longer current');

    const next = await resident.ensureWorker();
    assert.notEqual(next, w);
    assert.equal((await next.send('after-1', { text: 'hello' })).path, '/stub/after-1.wav');
    const children = spawned(stub);
    assert.equal(children.length, 2);
    assert.ok(await goneWithin(first), 'the crashed child is gone');
    assert.deepEqual(children.filter(alive), [children[1]]);
    resident.stop();
  });

  test(`${rule}: a fatal boot is reaped, and the next line's worker is the only child left`, async () => {
    const { stub, resident } = stubWorker(rule);
    stub.mode = 'fatal-stays';
    await assert.rejects(resident.ensureWorker(), { message: 'model load failed: stub' });
    // At once, not when its exit lands: a line arriving in between must spawn
    // afresh, never wait on the failed boot.
    assert.equal(resident.worker, null, 'the failed boot is no longer current');
    const failed = await childAfter(stub, 0);
    assert.ok(await goneWithin(failed), `the failed boot's child (pid ${failed}) is still running`);

    stub.mode = 'ready';
    const w = await resident.ensureWorker();
    assert.equal((await w.send('ok-1', { text: 'hello' })).path, '/stub/ok-1.wav');
    const children = spawned(stub);
    assert.equal(children.length, 2, 'one child for the failed boot, one for its replacement');
    assert.deepEqual(children.filter(alive), [children[1]], 'only the replacement is resident');
    resident.stop();
  });

  test(`${rule}: a worker that exits during its boot fails the line with its exit code`, async () => {
    const { stub, resident } = stubWorker(rule);
    stub.mode = 'exits-in-boot';
    await assert.rejects(resident.ensureWorker(), { message: 'stub worker exited (4)' });
    assert.equal(resident.worker, null);
    stub.mode = 'ready';
    assert.equal((await resident.ensureWorker()).ready, true, 'the next line spawns afresh');
    assert.equal(spawned(stub).length, 2);
    resident.stop();
  });

  test(`${rule}: a missing interpreter rejects every time, never throws out of the process`, async () => {
    const { stub, resident } = stubWorker(rule);
    stub.python = join(dir, 'no-such-interpreter');
    for (let i = 0; i < 2; i++) {
      await assert.rejects(resident.ensureWorker(), (err: Error) => {
        assert.match(err.message, /ENOENT/);
        return true;
      });
      assert.equal(resident.worker, null);
    }
    const spawnFailures = logs.filter((l) => l.startsWith('[stub] worker spawn failed: spawn ') && l.endsWith('no-such-interpreter ENOENT'));
    assert.ok(spawnFailures.length >= 2, 'each attempt is logged');
  });

  test(`${rule}: stop() reaps the resident child and fails what it held`, async () => {
    const { stub, resident } = stubWorker(rule);
    resident.stop(); // with none: a no-op
    const w = await resident.ensureWorker();
    const [pid] = spawned(stub);
    const held = w.send('held-2', { text: 'hang' });
    resident.stop();
    assert.equal(resident.worker, null);
    await assert.rejects(held, { message: 'stub worker exited (SIGTERM)' });
    assert.ok(await goneWithin(pid), 'stop() reaps the resident worker');
    resident.stop(); // again: a no-op

    const next = await resident.ensureWorker();
    assert.notEqual(next, w, 'the next line spawns afresh');
    assert.equal(spawned(stub).length, 2);
    resident.stop();
  });
}

test('fails-boot: a boot past its ready limit fails every line waiting on it, and its child is reaped', async () => {
  const { stub, resident } = stubWorker('fails-boot', { readyTimeoutMs: 300 });
  stub.mode = 'slow-ready';
  stub.readyDelayMs = 5_000;
  const lines = [resident.ensureWorker(), resident.ensureWorker()];
  for (const line of lines) await assert.rejects(line, { message: 'stub worker ready timeout' });
  const slow = await childAfter(stub, 0);
  assert.equal(spawned(stub).length, 1, 'both lines waited on one boot');
  assert.ok(await goneWithin(slow), `the stuck boot's child (pid ${slow}) is still running`);
  assert.equal(resident.worker, null);

  stub.mode = 'ready';
  assert.equal((await resident.ensureWorker()).ready, true, 'the next line spawns afresh');
  assert.equal(spawned(stub).length, 2);
  resident.stop();
});

test('bounds-wait: a boot past the ready limit keeps going, and the next line waits on the same child', async () => {
  const { stub, resident } = stubWorker('bounds-wait', { readyTimeoutMs: 300 });
  stub.mode = 'slow-ready';
  stub.readyDelayMs = 1_200;
  await assert.rejects(resident.ensureWorker(), { message: 'stub worker ready timeout' });
  const booting = await childAfter(stub, 0);
  assert.ok(alive(booting), 'the slow boot is still running after the limit');
  assert.notEqual(resident.worker, null, 'and is still the current worker');

  // Reaping it here would start its model download again from the beginning;
  // spawning beside it would leave two models resident.
  resident.setReadyTimeoutForTests(10_000);
  const w = await resident.ensureWorker();
  assert.equal((await w.send('late-1', { text: 'hello' })).path, '/stub/late-1.wav');
  assert.deepEqual(spawned(stub), [booting], 'the next line used the same child');
  resident.setReadyTimeoutForTests(null);
  assert.equal(resident.readyTimeoutMs, 300, 'null restores the spec limit');
  resident.stop();
});
