// The Sub/Flow rule for queue moves (broadcast/queue-edit-policy.ts
// flowMoveRefusal). A Flow is one prepared file in the mixer, so its rows move
// only together: a move may not pick up a member, may not put a row between
// members, and may not reorder at or after a Flow row already sent.
//
// Run: npm test -- sub-flow-queue-edit-policy

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flowMoveRefusal, planMove } from '../src/broadcast/queue-edit-policy.js';

const rows = (spec: string) => spec.split(' ').map(token => {
  // "F1" = Flow F member, "F1*" = sent, plain letters are ordinary rows.
  const sent = token.endsWith('*');
  const name = token.replace('*', '');
  const flowId = /^[A-Z]\d$/.test(name) ? name[0] : null;
  return { qid: name, flowId, sent };
});
const plan = (spec: string, qid: string, to: 'next' | 'up' | 'down' | number) => {
  const before = rows(spec);
  const p = planMove({ order: before.map(r => r.qid), qid, to, committedQid: null });
  assert.ok(p.ok);
  return flowMoveRefusal(before, qid, p.order);
};

test('a Flow member never moves on its own', () => {
  assert.equal(plan('a F1 F2 b', 'F1', 'next'), 'flow');
  assert.equal(plan('a F1 F2 b', 'F2', 'down'), 'flow');
  assert.equal(plan('F1 F2 b', 'F1', 2), 'flow');
});

test('nothing goes between the members of a Flow', () => {
  assert.equal(plan('a F1 F2 F3 b', 'b', 2), 'flow');
  assert.equal(plan('a F1 F2 b', 'a', 'down'), 'flow');
  assert.equal(plan('a F1 F2 b', 'b', 'up'), 'flow');
  assert.equal(plan('a F1 F2 b', 'a', 1), 'flow');
  assert.equal(plan('a F1 F2 b', 'a', 2), null, 'index 2 lands after the whole Flow');
});

test('rows move around an unsent Flow freely', () => {
  assert.equal(plan('a F1 F2 b', 'b', 'next'), null);
  assert.equal(plan('a F1 F2 b', 'a', 3), null);
  assert.equal(plan('F1 F2 a b', 'b', 'up'), null);
});

test('once a Flow is with the mixer, the order at and after it holds', () => {
  assert.equal(plan('F1* F2* a b', 'b', 'next'), 'flow');
  assert.equal(plan('a F1* F2* b', 'b', 'next'), 'flow');
  assert.equal(plan('F1* F2* a b', 'b', 'up'), null, 'rows behind a sent Flow still move among themselves');
});
