// The show editor's DJ Hot Mix block (components/admin/shows/lib.ts): what a
// save sends. Absent reads as off on the controller, so a show that never
// used the switch must save without the block, byte for byte as before. A
// field left out of hydrateShow reads as off in the editor; left out of
// showPayload, a save quietly drops the step, the curve or open requests.
//
// Run: `npm test -- hot-mix`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hotMixPayload, hydrateShow, showFacets, showPayload } from './lib';
import { nextCurvePoint } from './HotMixFields';
import { showSchema } from '@/lib/schemas.generated';

const stored = { id: 's_abc123', name: 'Late Mix', topic: 'techno', personaId: 'p1' };
const schema = showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null });
const fromDisk = (hotMix: unknown) => hydrateShow({ ...stored, hotMix } as never);
const ON = { enabled: true, maxStepPct: 3, curve: [], closeRequests: true, phraseBars: 16, phraseMix: true, preferPhraseReady: true };

test('a show that never had Hot Mix saves without the block', () => {
  const show = hydrateShow(stored);
  // The editor holds what turning it on would give, so no toggle reads as off.
  assert.deepEqual(show.hotMix, { ...ON, enabled: false });
  assert.equal('hotMix' in showPayload(show), false);
  // The editor registers the step field before anyone touches it: still nothing.
  assert.equal('hotMix' in showPayload({ ...show, hotMix: { enabled: false, maxStepPct: undefined as unknown as number } }), false);
  assert.equal(showFacets(show).some(f => f.key === 'hot-mix'), false);
});

test('on: the switch and the step go, the step as a number, the default when empty', () => {
  assert.deepEqual(hotMixPayload({ enabled: true, maxStepPct: '' }), { hotMix: ON });
  assert.deepEqual(hotMixPayload({ enabled: true, maxStepPct: '4.5' }), { hotMix: { ...ON, maxStepPct: 4.5 } });
  assert.deepEqual(hotMixPayload({ enabled: true, maxStepPct: 'x' }), { hotMix: { ...ON, maxStepPct: 'x' } }, 'refused by the schema, not hidden');
  const show = fromDisk({ enabled: true, maxStepPct: 4 });
  assert.deepEqual(showPayload(show).hotMix, { ...ON, maxStepPct: 4 });
  assert.ok(showFacets(show).some(f => f.key === 'hot-mix' && f.label === 'hot mix ±4% · no requests'));
});

test('off keeps a step, a curve or open requests the operator set, and drops the defaults', () => {
  assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 5 }), { hotMix: { ...ON, enabled: false, maxStepPct: 5 } });
  assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 3 }), {});
  assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 3, curve: [{ at: 20, bpm: 122 }] }),
    { hotMix: { ...ON, enabled: false, curve: [{ at: 20, bpm: 122 }] } });
  assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 3, closeRequests: false }),
    { hotMix: { ...ON, enabled: false, closeRequests: false } });
  // A malformed saved block reads as the controller reads it: off.
  assert.deepEqual(fromDisk({ enabled: 'yes', maxStepPct: 99 }).hotMix, { ...ON, enabled: false });
});

test('the block survives the editor, the payload and the shared schema', () => {
  const hotMix = { enabled: true, maxStepPct: 4, curve: [{ at: 0, bpm: 118 }, { at: 50, bpm: 128 }], closeRequests: false, phraseBars: 32, phraseMix: false, preferPhraseReady: false };
  const show = fromDisk(hotMix);
  assert.deepEqual(show.hotMix, hotMix);
  const parsed = schema.parse(showPayload(show));
  assert.deepEqual(parsed.hotMix, hotMix);
  assert.deepEqual(hydrateShow(parsed as never).hotMix, hotMix);
});

test('turning Hot Mix on gives the whole feature, and each part can be changed', () => {
  // A block saved before the phrase settings reads as the whole feature.
  assert.deepEqual(fromDisk({ enabled: true }).hotMix, ON);
  const show = hydrateShow(stored);
  show.hotMix!.enabled = true;
  assert.deepEqual(schema.parse(showPayload(show)).hotMix, ON);
  // The select holds text; the schema gets a number and refuses another length.
  show.hotMix!.phraseBars = '24';
  assert.equal(schema.parse(showPayload(show)).hotMix!.phraseBars, 24);
  show.hotMix!.phraseBars = 12;
  assert.equal(schema.safeParse(showPayload(show)).success, false);
  assert.equal(fromDisk({ enabled: true, phraseBars: 12 }).hotMix!.phraseBars, 16, 'a load repairs it');
  // Off, a changed part is kept; only an explicit false turns a toggle off.
  for (const off of [{ phraseBars: 8 }, { phraseMix: false }, { preferPhraseReady: false }]) {
    assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 3, ...off }), { hotMix: { ...ON, enabled: false, ...off } });
  }
});

test('stem mixes: kept when on, even with Hot Mix off, and absent otherwise', () => {
  const show = fromDisk({ enabled: true, stemMixes: true });
  assert.deepEqual(show.hotMix, { ...ON, stemMixes: true });
  assert.deepEqual(schema.parse(showPayload(show)).hotMix, { ...ON, stemMixes: true });
  assert.deepEqual(hotMixPayload({ enabled: false, maxStepPct: 3, stemMixes: true }), { hotMix: { ...ON, enabled: false, stemMixes: true } });
  assert.deepEqual(hotMixPayload({ enabled: true, maxStepPct: 3, stemMixes: false }), { hotMix: ON });
});

test('the payload orders the curve and sends typed numbers; the schema refuses a point out of bounds', () => {
  const show = fromDisk({ enabled: true });
  show.hotMix!.curve = [{ at: '80', bpm: 126 }, { at: 10, bpm: '120' }];
  assert.deepEqual(showPayload(show).hotMix?.curve, [{ at: 10, bpm: 120 }, { at: 80, bpm: 126 }]);
  show.hotMix!.curve = [{ at: 10, bpm: 300 }];
  assert.equal(schema.safeParse(showPayload(show)).success, false);
  // A stored point out of bounds is dropped on load, as the controller's load does.
  assert.deepEqual(fromDisk({ enabled: true, curve: [{ at: 500, bpm: 1 }, { at: 20, bpm: 124 }] }).hotMix!.curve, [{ at: 20, bpm: 124 }]);
});

test('a mixed show says so on its card, once for requests', () => {
  const facets = showFacets({ ...fromDisk({ enabled: true, curve: [{ at: 0, bpm: 120 }] }), closeRequests: true });
  assert.equal(facets.find(f => f.key === 'hot-mix')?.label, 'hot mix ±3% · curve · no requests');
  assert.equal(facets.some(f => f.key === 'no-requests'), false, 'the Hot Mix facet already says it');
  const open = showFacets({ ...fromDisk({ enabled: true, closeRequests: false }), closeRequests: true });
  assert.equal(open.find(f => f.key === 'hot-mix')?.label, 'hot mix ±3%');
  assert.equal(open.some(f => f.key === 'no-requests'), true, "the show's own switch still closes them");
});

test('a new curve point lands halfway past the last one, at its tempo', () => {
  assert.deepEqual(nextCurvePoint([]), { at: 0, bpm: 124 });
  assert.deepEqual(nextCurvePoint([{ at: 50, bpm: 128 }, { at: 0, bpm: 118 }]), { at: 75, bpm: 128 });
  assert.deepEqual(nextCurvePoint([{ at: 100, bpm: 122 }]), { at: 100, bpm: 122 });
  assert.deepEqual(nextCurvePoint([{ at: '40', bpm: '120' }, { at: '', bpm: 130 }]), { at: 70, bpm: 120 }, 'a half-typed point is skipped');
});
