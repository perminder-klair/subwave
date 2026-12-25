// Next on the Music step (useTestGate.ts): it tests what was not tested, holds
// once on a failure (always, for a source the save would refuse), and never
// acts on an answer about a step or values that are gone.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mountHook, settle, until, type HookRoot } from '../../scripts/test-utils/hook-root';
import { useTestGate, type TestAnswer } from './useTestGate';

let gate: ReturnType<typeof useTestGate>;
let root: HookRoot<string>;
let asked = 0;
const says = (ok: boolean) => async (): Promise<TestAnswer> => { asked++; return { ok, msg: ok ? 'fine' : 'wrong password' }; };

async function open(values: string): Promise<void> {
  asked = 0;
  root = await mountHook((v) => { gate = useTestGate(v); }, values);
}
afterEach(() => root.unmount());

test('Next tests a login that was not tested, and goes on when it works', async () => {
  await open('A');
  assert.deepEqual(await gate.next(says(true)), { ok: true, msg: 'fine' });
  assert.equal(asked, 1);
});

test('a login that passed its test is not tested again', async () => {
  await open('A');
  await gate.run(says(true));
  await until('the answer', () => gate.answer?.ok === true);
  assert.equal((await gate.next(says(false)))?.ok, true);
  assert.equal(asked, 1);
});

test('a failed test holds Next once, and the second Next goes on with the failure', async () => {
  await open('A');
  assert.equal(await gate.next(says(false)), null);
  await until('the hold', () => gate.held);
  assert.deepEqual(gate.answer, { ok: false, msg: 'wrong password' });
  assert.equal((await gate.next(says(false)))?.ok, false);
  assert.equal(asked, 1);
});

test('a test that passes after a hold ends the hold', async () => {
  await open('A');
  await gate.next(says(false));
  await until('the hold', () => gate.held);
  await gate.run(says(true));
  await until('the answer', () => gate.answer?.ok === true);
  assert.equal(gate.held, false);
});

test('an edited login is tested again, and holds again', async () => {
  await open('A');
  await gate.next(says(false));
  await until('the hold', () => gate.held);
  root.render('B');
  await until('the edit', () => gate.answer === null);
  assert.equal(gate.held, false);
  assert.equal(await gate.next(says(false)), null);
  assert.equal(asked, 2);
});

test('strict never goes on with a failure, and asks again each time', async () => {
  await open('A');
  for (const n of [1, 2]) {
    assert.equal(await gate.next(says(false), true), null);
    await until('the answer', () => gate.answer?.ok === false);
    assert.equal(asked, n);
  }
  assert.equal((await gate.next(says(true), true))?.ok, true);
});

test('an empty library holds once even when strict, then goes on', async () => {
  await open('A');
  const empty = async (): Promise<TestAnswer> => { asked++; return { ok: false, empty: true, msg: 'no music' }; };
  assert.equal(await gate.next(empty, true), null);
  await until('the hold', () => gate.held);
  assert.equal((await gate.next(empty, true))?.empty, true);
  assert.equal(asked, 1);
});

test('an edit or Back during the test: the answer is dropped and Next stands down', async () => {
  await open('A');
  let answer!: (a: TestAnswer) => void;
  let applies!: () => boolean;
  const slow = (a: () => boolean) => new Promise<TestAnswer>((r) => { applies = a; answer = r; });
  let next = gate.next(slow);
  await until('the test', () => gate.busy);
  assert.equal(applies(), true);
  root.render('B');
  await settle();
  assert.equal(applies(), false);
  answer({ ok: true });
  assert.equal(await next, null);
  await until('the end', () => !gate.busy);
  assert.equal(gate.answer, null);

  next = gate.next(slow);
  await until('the test', () => gate.busy);
  await root.unmount();
  assert.equal(applies(), false);
  answer({ ok: true });
  assert.equal(await next, null);
});
