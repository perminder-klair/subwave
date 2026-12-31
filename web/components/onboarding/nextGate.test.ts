// The Next of the Brain and Music steps (nextGate.ts): untested values are tested, a failure
// holds once, and Next again on the same values goes on; an awaited check
// counts only while the step and its values are unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateNext, nextStillApplies } from './nextGate';

const A = '{"provider":"ollama","ollamaUrl":"http://host.docker.internal:11434"}';
const B = '{"provider":"ollama","ollamaUrl":"http://ollama.lan:11434"}';

test('values never tested, or edited since the test, are tested first', () => {
  assert.deepEqual(gateNext(A, null, null, null), { kind: 'test' });
  assert.deepEqual(gateNext(B, A, true, null), { kind: 'test' });
});

test('a model that answered goes straight on', () => {
  assert.deepEqual(gateNext(A, A, true, null), { kind: 'go' });
});

test('a failed test holds the step once, and Next again on the same values goes on', () => {
  assert.deepEqual(gateNext(A, A, false, null), { kind: 'hold' });
  assert.deepEqual(gateNext(A, A, false, A), { kind: 'go' });
});

test('new values that fail hold again, though older ones were let through', () => {
  assert.deepEqual(gateNext(B, B, false, A), { kind: 'hold' });
});

test('Next acts on an awaited check only while the step is here, on the same values', () => {
  assert.equal(nextStillApplies(true, A, A), true);
  // Back during the test unmounted the step.
  assert.equal(nextStillApplies(false, A, A), false);
  // A field was edited during the test.
  assert.equal(nextStillApplies(true, A, B), false);
});
