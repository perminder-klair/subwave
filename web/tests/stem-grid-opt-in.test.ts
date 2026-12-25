import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asksAboutGrids, stemNote } from '../components/admin/settings/StemMixesCard';
import { optInToStemGrids } from '../components/admin/settings/stem-grid-opt-in';

const saved = (stemMixes: boolean, grids: boolean, stemMixesNotice = false) =>
  ({ transitions: { stemMixes, stemMixesNotice }, audio: { wholeTrackBeatGrids: grids } });

test('switching stem mixes on asks first only when it turns beat grids on too', () => {
  assert.equal(asksAboutGrids(undefined), true);
  assert.equal(asksAboutGrids(saved(false, false)), true);
  assert.equal(asksAboutGrids(saved(false, true)), false);
});

test('one note at a time: paused first, then the move from Legacy, and none while off', () => {
  assert.equal(stemNote(undefined), null);
  assert.equal(stemNote(saved(false, false, true)), null);
  assert.equal(stemNote(saved(true, true)), null);
  assert.equal(stemNote(saved(true, true, true)), 'moved');
  assert.equal(stemNote(saved(true, false, true)), 'grids-off');
});

test('confirmation enables the existing grid setting', async () => {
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
