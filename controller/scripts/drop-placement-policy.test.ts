// Where a placed voice drop goes when its row leaves the queue
// (broadcast/drop-placement-policy.ts). queue.ts applies these fates on every
// removal path; voice-drop-placement.test.ts drives the operator and
// push-failed paths end to end.
//
// Run: npm test -- drop-placement-policy

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bedRefitNeeded, dropFates, dropsFollow, placementRefusal } from '../src/broadcast/drop-placement-policy.js';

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

test('a queued bed is refitted only when the drops outlast it or leave it bare', () => {
  const sentBed = { bedded: true, sent: true, bedVoiceMs: 5_000 };
  assert.equal(bedRefitNeeded(sentBed, 4_000), false, 'fits: kept, the extra is instrumental');
  assert.equal(bedRefitNeeded(sentBed, 5_000), false);
  assert.equal(bedRefitNeeded(sentBed, 6_000), true, 'would run into the song');
  assert.equal(bedRefitNeeded(sentBed, 0), true, 'nothing left to carry');
  assert.equal(bedRefitNeeded({ bedded: true, sent: true }, 1_000), true, 'an unrecorded size is never trusted');
  assert.equal(bedRefitNeeded({ sent: true }, 60_000), false, 'no bed queued');
  assert.equal(bedRefitNeeded({ bedded: true, sent: false, bedVoiceMs: 0 }, 60_000), false, 'not sent: its drain sizes it');
  assert.equal(bedRefitNeeded({ ...sentBed, introAired: true }, 60_000), false, 'its change has started');
});

// A Sub/Flow airs as one prepared file with protected joins, and its drain
// path airs no drops: nothing is placed before a member, and a drop that would
// pass to one is deleted rather than carried into the Flow.
test('nothing is placed before a Sub/Flow member', () => {
  assert.equal(placementRefusal({ flow: { occurrenceId: 'f' } }), 'flow');
  assert.equal(placementRefusal({ introAired: true, flow: { occurrenceId: 'f' } }), 'airing');
  assert.equal(placementRefusal({}), null);
});

test('a drop never passes to a Sub/Flow member', () => {
  const a = { ...row('a', { drops: ['d1'] }) };
  const f = { ...row('f'), flow: { occurrenceId: 'f' } };
  const c = row('c');
  assert.deepEqual(names(dropFates([a, f, c], [f, c], 'operator')), [['a', null]]);
});
