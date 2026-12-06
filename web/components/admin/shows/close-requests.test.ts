import assert from 'node:assert/strict';
import test from 'node:test';
import { hydrateShow, showFacets, showPayload } from './lib';
import { showSchema } from '@/lib/schemas.generated';

// The "Close listener requests" switch from the stored show to the wire and
// back. A field left out of hydrateShow reads as off in the editor; left out of
// showPayload, a save quietly reopens requests. The controller side is pinned
// by controller/scripts/show-close-requests.test.ts.

const schema = showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null });
const stored = { id: 's_live', name: 'Harbour Session', personaId: 'host' };

test('a show from before the switch hydrates and saves as open', () => {
  const show = hydrateShow(stored);
  assert.equal(show.closeRequests, false);
  assert.equal(showPayload(show).closeRequests, false);
  assert.equal(hydrateShow({ ...stored, closeRequests: 'yes' as unknown as boolean }).closeRequests, false, 'only an explicit true closes');
});

test('the switch survives the editor, the payload and the shared schema', () => {
  const show = hydrateShow({ ...stored, closeRequests: true });
  assert.equal(show.closeRequests, true);
  const parsed = schema.parse(showPayload(show));
  assert.equal(parsed.closeRequests, true);
  assert.equal(hydrateShow(parsed).closeRequests, true);
});

test('a closing show says so on its card, and only then', () => {
  assert.ok(showFacets(hydrateShow({ ...stored, closeRequests: true })).some(f => f.key === 'no-requests'));
  assert.ok(!showFacets(hydrateShow(stored)).some(f => f.key === 'no-requests'));
});
