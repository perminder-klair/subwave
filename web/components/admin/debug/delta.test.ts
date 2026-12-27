import assert from 'node:assert/strict';
import test from 'node:test';
import { heldSections, mergeDebug } from './delta';
import type { DebugData } from './types';

const first: DebugData = {
  timezone: 'Europe/London', queue: { djLogCount: 1 }, llm: { recentCalls: [{ kind: 'a' }] },
  tags: { timezone: 't1', queue: 'q1', llm: 'l1' },
};

test('the first poll holds nothing, later ones name every section', () => {
  assert.equal(heldSections(undefined), '');
  assert.equal(heldSections(first), 'timezone.t1,queue.q1,llm.l1');
});

test('sections left out come back as the same objects, so their cards rest', () => {
  const next = mergeDebug(first, { queue: { djLogCount: 2 }, tags: { timezone: 't1', queue: 'q2', llm: 'l1' } });
  assert.equal(next.llm, first.llm);
  assert.equal(next.timezone, 'Europe/London');
  assert.equal(next.queue?.djLogCount, 2);
  assert.equal(heldSections(next), 'timezone.t1,queue.q2,llm.l1');
});

test('a section the controller no longer has is dropped', () => {
  const next = mergeDebug(first, { tags: { timezone: 't1', queue: 'q1' } });
  assert.ok(!('llm' in next));
});

test('a section missing on both sides is asked for again', () => {
  const next = mergeDebug(undefined, { timezone: 'UTC', tags: { timezone: 't1', llm: 'l1' } });
  assert.equal(heldSections(next), 'timezone.t1');
});

test('an answer without tags is a whole snapshot and replaces what was held', () => {
  const whole: DebugData = { queue: { djLogCount: 9 } };
  assert.equal(mergeDebug(first, whole), whole);
  assert.equal(heldSections(whole), '');
});
