import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsStemGridOptIn, optInToStemGrids } from '../components/admin/settings/stem-grid-opt-in';

test('only New Style without the whole-track opt-in needs confirmation', () => {
  assert.equal(needsStemGridOptIn('legacy', false), false);
  assert.equal(needsStemGridOptIn('legacy', true), false);
  assert.equal(needsStemGridOptIn('new-style', false), true);
  assert.equal(needsStemGridOptIn('new-style', true), false);
});

test('confirmation enables the existing one-way grid setting', async () => {
  let calls = 0;
  await optInToStemGrids(async (path, init) => {
    calls++;
    assert.equal(path, '/library/beat-grids');
    assert.equal(init?.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init?.body)), { enabled: true });
    return Response.json({ enabled: true });
  });
  assert.equal(calls, 1);
});

test('a failed or unconfirmed opt-in rejects so the style can remain unchanged', async () => {
  await assert.rejects(optInToStemGrids(async () => Response.json({ error: 'unavailable' }, { status: 503 })), /unavailable/);
  await assert.rejects(optInToStemGrids(async () => Response.json({ enabled: false })), /Could not enable/);
});
