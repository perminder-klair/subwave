// The Dash's queue controls (dash/queue-edit.ts). The station decides every
// edit; these pin which controls the Dash offers, and that it takes the order
// an edit answered with rather than keeping its own.
import assert from 'node:assert/strict';
import test from 'node:test';
import { clearedText, movedText, refusalText, rowControls, withOrder } from './queue-edit';
import type { QueueEntry } from '../../../lib/types';
import type { DashStatus } from './types';

const row = (qid: string, extra: Partial<QueueEntry> = {}): QueueEntry => ({ qid, subsonic_id: `t-${qid}`, title: qid, ...extra });
const none = new Set<string>();

test('no revision or no qid, no controls: an older controller takes no edits', () => {
  assert.equal(rowControls([row('a')], 0, { steerQueued: none }).editable, false);
  assert.equal(rowControls([{ subsonic_id: 'x' }], 0, { queueRev: 'r', steerQueued: none }).editable, false);
});

test('the first row cannot go up or next, the last cannot go down', () => {
  const q = [row('a'), row('b'), row('c')];
  const opts = { queueRev: 'r', runsAs: 'manual', steerQueued: none };
  assert.deepEqual(
    [0, 1, 2].map(i => { const c = rowControls(q, i, opts); return [c.next, c.up, c.down]; }),
    [[false, false, true], [true, true, true], [true, true, false]],
  );
});

test('in Auto the AI picks keep their places; requests, operator rows and steer openers move', () => {
  const q = [row('ai', { source: 'ai' }), row('req', { source: 'request' }), row('op', { source: 'operator' }), row('st', { source: 'ai' })];
  const opts = { queueRev: 'r', runsAs: 'auto', steerQueued: new Set(['t-st']) };
  assert.deepEqual(q.map((_, i) => rowControls(q, i, opts).movable), [false, true, true, true]);
  assert.equal(rowControls(q, 0, opts).editable, true, 'an AI pick can still be removed');
  assert.equal(rowControls(q, 0, { ...opts, runsAs: 'manual' }).movable, true, 'in Manual every row moves');
});

test('a row with a break armed ahead offers nothing', () => {
  const c = rowControls([row('a', { locked: true })], 0, { queueRev: 'r', steerQueued: none });
  assert.equal(c.editable, false);
  assert.match(c.why ?? '', /pause-and-talk/);
});

test('a refusal is said in the Dash\'s words, else the station\'s', () => {
  assert.match(refusalText({ reason: 'queue-changed' }, 409), /changed first/);
  assert.equal(refusalText({ error: 'boom' }, 502), 'boom');
  assert.equal(refusalText(null, 500), 'failed (500)');
  assert.match(refusalText({ reason: 'committed' }, 409, 'remove'), /too late to remove/);
  assert.match(refusalText({ reason: 'not-queued' }, 409, 'remove'), /no longer in the queue/);
});

test('the move and clear toasts', () => {
  assert.match(movedText(row('a'), 'next', { moved: true, landedAfterCommitted: true }), /after the track already on its way/);
  assert.match(movedText(row('a'), 'down', { moved: false }), /already there/);
  assert.equal(
    clearedText({ removed: 3, kept: [{ qid: 'x', reason: 'committed' }, { qid: 'y', reason: 'listener-request' }] }),
    'cleared 3 tracks · the track on its way to air plays · 1 listener request kept',
  );
});

test('an answer\'s order replaces the cached one; no order leaves it alone', () => {
  const status: DashStatus = { queue: { queueRev: 'old', upcoming: [row('a'), row('b')], autoPick: true } };
  const next = withOrder(status, { queueRev: 'new', upcoming: [row('b'), row('a')] });
  assert.equal(next?.queue?.queueRev, 'new');
  assert.deepEqual(next?.queue?.upcoming?.map(r => r.qid), ['b', 'a']);
  assert.equal(next?.queue?.autoPick, true);
  assert.equal(withOrder(status, { error: 'boom' }), status);
});

test('a Sub/Flow row offers no arrows, only its remove, and a Flow refusal is said plainly', () => {
  const flow = { id: 'occ', label: 'Side A', index: 1, size: 2 };
  const q = [row('a'), row('f', { flow: { ...flow, index: 0 } }), row('g', { flow })];
  const c = rowControls(q, 2, { queueRev: 'r', runsAs: 'manual', steerQueued: none });
  assert.equal(c.editable, true);
  assert.equal(c.movable, false);
  assert.equal(c.next || c.up || c.down, false);
  assert.match(c.why ?? '', /Sub\/Flow/);
  assert.match(refusalText({ reason: 'flow' }, 409), /one sequence/);
});
