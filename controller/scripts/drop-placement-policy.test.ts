// Where a placed voice drop goes when its row leaves the queue
// (broadcast/drop-placement-policy.ts). queue.ts applies these fates on every
// removal path; voice-drop-placement.test.ts drives the operator and
// push-failed paths end to end.
//
// Run: npm test -- drop-placement-policy

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dropFates, dropsFollow, placementRefusal } from '../src/broadcast/drop-placement-policy.js';

type Row = { name: string; drops?: string[]; introAired?: boolean };
const row = (name: string, extra: Partial<Row> = {}): Row => ({ name, ...extra });
const names = (fates: { from: Row; to: Row | null }[]) => fates.map(f => [f.from.name, f.to?.name ?? null]);

test('a row that leaves without airing passes its drops to the next kept row', () => {
  const a = row('A'), b = row('B', { drops: ['d1'] }), c = row('C');
  for (const cause of ['operator', 'push-failed', 'blocked', 'mixer-lost'] as const) {
    assert.ok(dropsFollow(cause), cause);
    assert.deepEqual(names(dropFates([a, b, c], [a, c], cause)), [['B', 'C']], cause);
  }
});

test('a clear, or a row played unseen, takes its drops with it', () => {
  const b = row('B', { drops: ['d1'] }), c = row('C');
  for (const cause of ['clear', 'played-unseen'] as const) {
    assert.equal(dropsFollow(cause), false, cause);
    assert.deepEqual(names(dropFates([b, c], [c], cause)), [['B', null]], cause);
  }
});

test('no next row, or one whose change has started, deletes them', () => {
  const a = row('A'), b = row('B', { drops: ['d1'] });
  assert.deepEqual(names(dropFates([a, b], [a], 'operator')), [['B', null]]);
  const c = row('C', { introAired: true });
  assert.deepEqual(names(dropFates([b, c], [c], 'operator')), [['B', null]]);
});

test('consecutive removed rows all pass to the first row kept after them, in order', () => {
  const a = row('A', { drops: ['d1'] }), b = row('B'), c = row('C', { drops: ['d2'] }), d = row('D');
  assert.deepEqual(names(dropFates([a, b, c, d], [d], 'mixer-lost')), [['A', 'D'], ['C', 'D']]);
});

test('kept rows and rows without drops have no fate', () => {
  const a = row('A', { drops: ['d1'] }), b = row('B');
  assert.deepEqual(dropFates([a, b], [a], 'operator'), []);
});

test('a drop is placed only before a queued row whose change has not started', () => {
  assert.equal(placementRefusal(undefined), 'not-queued');
  assert.equal(placementRefusal({ introAired: true }), 'airing');
  assert.equal(placementRefusal({}), null);
});
