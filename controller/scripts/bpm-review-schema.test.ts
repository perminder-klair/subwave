// The Suspect BPM routes' request bodies (schemas/bpm-review.ts): what the
// admin tab sends parses, and every malformed field fails with the one
// request-level message the tab shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bpmAvailabilityBodySchema, bpmDecisionBodySchema, bpmScanBodySchema, bpmUndoBodySchema,
} from '../src/schemas/bpm-review.js';

const firstError = (r: { success: boolean; error?: { issues: Array<{ message: string }> } }) =>
  r.success ? null : r.error!.issues[0]!.message;

test('a scan scope is a whole-number limit and an optional non-empty id list', () => {
  assert.deepEqual(bpmAvailabilityBodySchema.parse({ limit: 0 }), { limit: 0 });
  assert.deepEqual(bpmScanBodySchema.parse({ mode: 'preview', limit: 50, ids: ['a', 'b'] }),
    { mode: 'preview', limit: 50, ids: ['a', 'b'] });
  assert.equal(bpmScanBodySchema.parse({ mode: 'apply', limit: 5, ids: null }).ids, null);
  for (const body of [{}, { limit: -1 }, { limit: 1.5 }, { limit: '5' }, { limit: 5, ids: [] },
    { limit: 5, ids: [''] }, { limit: 5, ids: 'a' }, { limit: 5, ids: Array(10001).fill('x') }]) {
    assert.equal(firstError(bpmAvailabilityBodySchema.safeParse(body)), 'Invalid BPM scan scope.', JSON.stringify(body).slice(0, 60));
  }
  assert.equal(firstError(bpmScanBodySchema.safeParse({ mode: 'rescan', limit: 5 })), 'Invalid BPM scan scope or mode.');
  assert.equal(firstError(bpmScanBodySchema.safeParse(null)), 'Invalid BPM scan scope or mode.');
});

test('a decision names a track, positive tempos, the preview token and known choices', () => {
  const ok = { id: 't1', accept: true, bpm: 120, proposed: 60, token: 'tok',
    choices: { track: 'proposed', head: 'stored', tail: 'half' } };
  assert.deepEqual(bpmDecisionBodySchema.parse(ok), ok);
  for (const track of [29.9, 30, 86.25, 300, 301]) {
    assert.equal(bpmDecisionBodySchema.safeParse({ ...ok, choices: { track, head: "stored", tail: "stored" } }).success, track >= 30 && track <= 300);
  }
  assert.equal(bpmDecisionBodySchema.parse({ ...ok, token: null, choices: undefined }).token, null);
  for (const bad of [{ id: '' }, { accept: 'yes' }, { bpm: 0 }, { proposed: -1 }, { bpm: '120' },
    { token: 5 }, { choices: { track: 'proposed', head: 'stored' } }, { choices: { track: 'triple', head: 'stored', tail: 'stored' } }]) {
    assert.equal(firstError(bpmDecisionBodySchema.safeParse({ ...ok, ...bad })), 'Invalid BPM decision.', JSON.stringify(bad));
  }
});

test('an undo names a track and its stored tempo; releaseOnly is a boolean', () => {
  assert.deepEqual(bpmUndoBodySchema.parse({ id: 't1', bpm: 120, token: null, releaseOnly: true }),
    { id: 't1', bpm: 120, token: null, releaseOnly: true });
  for (const bad of [{ id: 't1' }, { id: 't1', bpm: 120, releaseOnly: 'true' }, { bpm: 120 }]) {
    assert.equal(firstError(bpmUndoBodySchema.safeParse(bad)), 'Invalid BPM decision.', JSON.stringify(bad));
  }
});

test('guarded increases require an explicit boolean', () => {
  const scan = { mode: 'upgrade', limit: 100 };
  assert.equal(bpmScanBodySchema.parse(scan).guardedIncreases, undefined);
  assert.equal(bpmScanBodySchema.parse({ ...scan, guardedIncreases: true }).guardedIncreases, true);
  assert.equal(bpmScanBodySchema.safeParse({ ...scan, guardedIncreases: 'true' }).success, false);
});
