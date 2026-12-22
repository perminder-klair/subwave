// The show editor's DJ Hot Mix block (components/admin/shows/lib.ts): what a
// save sends. Absent reads as off on the controller, so a show that never
// used the switch must save without the block, byte for byte as before.
//
// Run: `npm test -- hot-mix`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hotMixPayload, hydrateShow, showFacets, showPayload } from './lib';

const stored = { id: 's_abc123', name: 'Late Mix', topic: 'techno', personaId: 'p1' };

test('a show that never had Hot Mix saves without the block', () => {
  const show = hydrateShow(stored);
  assert.equal(show.hotMix, undefined);
  assert.equal('hotMix' in showPayload(show), false);
  // The editor registers the step field before anyone touches it: still nothing.
  assert.equal('hotMix' in showPayload({ ...show, hotMix: { enabled: false, maxStepPct: undefined as unknown as number } }), false);
  assert.equal(showFacets(show).some(f => f.key === 'hot-mix'), false);
});

test('on: the switch and the step go, the step as a number, the default when empty', () => {
  assert.deepEqual(hotMixPayload({ enabled: true, maxStepPct: '' }), { hotMix: { enabled: true, maxStepPct: 3 } });
  assert.deepEqual(hotMixPayload({ enabled: true, maxStepPct: '4.5' }), { hotMix: { enabled: true, maxStepPct: 4.5 } });
  assert.deepEqual(hotMixPayload({ enabled: true, maxStepPct: 'x' }), { hotMix: { enabled: true, maxStepPct: 'x' } }, 'refused by the schema, not hidden');
  const show = hydrateShow({ ...stored, hotMix: { enabled: true, maxStepPct: 4 } });
  assert.deepEqual(showPayload(show).hotMix, { enabled: true, maxStepPct: 4 });
  assert.ok(showFacets(show).some(f => f.key === 'hot-mix' && f.label === 'hot mix ±4%'));
});

test('off keeps a step the operator set, and drops a default one', () => {
  assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 5 }), { hotMix: { enabled: false, maxStepPct: 5 } });
  assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 3 }), {});
  // A malformed saved block reads as the controller reads it: off.
  assert.deepEqual(hydrateShow({ ...stored, hotMix: { enabled: 'yes', maxStepPct: 99 } as never }).hotMix, { enabled: false, maxStepPct: 3 });
});
