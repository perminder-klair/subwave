// The LLM step's Next (llmGate.ts): untested values are tested, a failure
// holds once, and Next again on the same values goes on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { llmNext } from './llmGate';

const A = '{"provider":"ollama","ollamaUrl":"http://host.docker.internal:11434"}';
const B = '{"provider":"ollama","ollamaUrl":"http://ollama.lan:11434"}';

test('values never tested, or edited since the test, are tested first', () => {
  assert.deepEqual(llmNext(A, null, null, null), { kind: 'test' });
  assert.deepEqual(llmNext(B, A, true, null), { kind: 'test' });
});

test('a model that answered goes straight on', () => {
  assert.deepEqual(llmNext(A, A, true, null), { kind: 'go' });
});

test('a failed test holds the step once, and Next again on the same values goes on', () => {
  assert.deepEqual(llmNext(A, A, false, null), { kind: 'hold' });
  assert.deepEqual(llmNext(A, A, false, A), { kind: 'go' });
});

test('new values that fail hold again, though older ones were let through', () => {
  assert.deepEqual(llmNext(B, B, false, A), { kind: 'hold' });
});
