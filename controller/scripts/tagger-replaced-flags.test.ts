// The operator's answer to a replaced-file hold reaches the walk from the API:
// POST /library/reconcile and POST /tag-library forward confirmReplaced and
// acceptReplaced through broadcast/tagger.ts as the CLI flags, only for an
// explicit true or a signal's name ('size', 'time': `--confirm-replaced=size`,
// #2549), and a run with neither body field stays as it was. A replaced-file
// hold's split reaches `tagger.replacedHold` and the next run resets it. The
// walk's side of the flags is in replaced-file-walk.test.ts. A hold's words, and a
// failed run's error, reach the state without the run log's mark.
// Run: npm test -- tagger-replaced-flags
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { failingMusicServer } from './test-utils/http.js';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import type { Server } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

const STATE = createTempDir(join(tmpdir(), 'subwave-tagger-replaced-'));
process.env.STATE_DIR = STATE;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
// Nothing in this test may reach a real music server or mixer.
// It answers every call with an error at once (test-utils/http.ts).
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';

const started: string[][] = [];
// What the stand-in run prints before it exits, and its exit code.
let childOutput = '';
let childExit = 0;
const spawn = cp.spawn;
cp.spawn = ((command: string, args: readonly string[], opts: cp.SpawnOptions) => {
  if (command === 'npx' && opts?.cwd === '/app') {
    started.push([...args]);
    return spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(childOutput)}); process.exitCode = ${childExit}`], { ...opts, cwd: STATE });
  }
  return spawn(command, args, opts);
}) as typeof cp.spawn;
syncBuiltinESMExports();

const t = await import('../src/broadcast/tagger.js');
const express = (await import('express')).default;
const maintenance = await import('../src/routes/library/maintenance.js');
const jingles = await import('../src/routes/jingles.js');

let server: Server;
let base = '';
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(maintenance.router);
  app.use(jingles.router);
  server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await removeTempDir(STATE);
});

// One run through the route: the flags it spawned with, past the script path.
async function flagsOf(path: string, body: unknown): Promise<string[]> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  for (let i = 0; i < 400 && t.tagger.running; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(t.tagger.running, false);
  return (started.at(-1) as string[]).filter(a => a.includes('-replaced'));
}

test('POST /library/reconcile forwards the answer', async () => {
  assert.deepEqual(await flagsOf('/library/reconcile', {}), []);
  assert.ok(started.at(-1)?.includes('--reconcile-only'));
  assert.deepEqual(await flagsOf('/library/reconcile', { confirmReplaced: true }), ['--confirm-replaced']);
  assert.deepEqual(await flagsOf('/library/reconcile', { acceptReplaced: true }), ['--accept-replaced']);
});

test('POST /tag-library forwards the answer', async () => {
  assert.deepEqual(await flagsOf('/tag-library', {}), []);
  assert.deepEqual(await flagsOf('/tag-library', { confirmReplaced: true }), ['--confirm-replaced']);
  assert.deepEqual(await flagsOf('/tag-library', { acceptReplaced: true }), ['--accept-replaced']);
});

test('only an explicit true counts: this answer can clear the library\'s analysis', async () => {
  assert.deepEqual(await flagsOf('/library/reconcile', { confirmReplaced: 'true', acceptReplaced: 1 }), []);
  assert.deepEqual(await flagsOf('/tag-library', { confirmReplaced: 'yes' }), []);
});

test('a signal\'s name is forwarded as the flag\'s value', async () => {
  assert.deepEqual(await flagsOf('/library/reconcile', { confirmReplaced: 'size' }), ['--confirm-replaced=size']);
  assert.deepEqual(await flagsOf('/library/reconcile', { acceptReplaced: 'time' }), ['--accept-replaced=time']);
  assert.deepEqual(await flagsOf('/tag-library', { confirmReplaced: 'size', acceptReplaced: true }), ['--confirm-replaced=size', '--accept-replaced']);
  assert.deepEqual(await flagsOf('/tag-library', { confirmReplaced: 'Size', acceptReplaced: 'all' }), [], 'anything else is no answer');
});

test('a replaced-file hold\'s split reaches the tagger state, and the next run resets it', async () => {
  const replaced = { bySize: 67, byChangeTime: 222 };
  childOutput = `[event] ${JSON.stringify({ kind: 'warning', text: 'held', at: new Date().toISOString(), hold: true, replaced })}\n`;
  await flagsOf('/library/reconcile', {});
  // The hold is read from stdout, which can drain after 'exit' frees the slot.
  for (let i = 0; i < 400 && !t.tagger.replacedHold; i++) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(t.tagger.replacedHold, replaced);
  assert.deepEqual(t.taggerView().replacedHold, replaced, 'on the status read');

  childOutput = `[event] ${JSON.stringify({ kind: 'warning', text: 'prune held', at: new Date().toISOString(), hold: true })}\n`;
  await flagsOf('/library/reconcile', {});
  for (let i = 0; i < 400 && !t.tagger.holds.length; i++) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(t.tagger.holds, ['prune held']);
  assert.equal(t.tagger.replacedHold, null, 'another hold is not a replaced-file one');
  childOutput = '';
});

const event = (kind: string, text: string, more: object = {}) =>
  `[event] ${JSON.stringify({ kind, text, at: new Date().toISOString(), ...more })}\n`;

test('a hold said by the run log is kept in its words, the log keeps the marked line', async () => {
  const replaced = { bySize: 1, byChangeTime: 2 };
  childOutput = event('warning', '⚠ 3 tracks look replaced', { hold: true, replaced });
  await flagsOf('/library/reconcile', {});
  for (let i = 0; i < 400 && !t.tagger.holds.length; i++) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(t.tagger.holds, ['3 tracks look replaced']);
  assert.deepEqual(t.tagger.replacedHold, replaced);
  assert.ok(t.taggerView().lastLog.some(l => typeof l === 'object' && l.text === '⚠ 3 tracks look replaced'));
  childOutput = '';
});

test('a failed run\'s error is its cause, not the step or the summary around it', async () => {
  childExit = 1;
  childOutput = event('error', '✖ [1/9] Read the music library — stopped before the end · 0 s') +
    event('error', '✖ The library could not be read.') + event('info', '■ Stopped after 1 s') + event('info', '      ✖ [1] Read the music library · 0 s');
  await flagsOf('/library/reconcile', {});
  assert.equal(t.tagger.lastRun?.outcome, 'failed');
  assert.equal(t.tagger.lastRun?.error, 'The library could not be read.');
  childExit = 0;
  childOutput = '';
});
