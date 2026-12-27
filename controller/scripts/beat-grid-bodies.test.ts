// The Beat Grids panel's admin bodies (schemas/beat-grid.ts) keep the hand
// checks' contract they replaced: an absent body is {}, the backfill defaults
// to 100 tracks without refresh, and every refusal carries the old message.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  beatGridBackfillBodySchema, beatGridBackfillPauseBodySchema, beatGridSettingsBodySchema,
} from '../src/schemas/beat-grid.js';

const message = (r: { success: boolean; error?: { issues: Array<{ message: string }> } }) => r.error?.issues[0]?.message;

test('settings patch needs one known field, each of its own type', () => {
  assert.deepEqual(beatGridSettingsBodySchema.parse({ paused: true }), { paused: true });
  assert.deepEqual(beatGridSettingsBodySchema.parse({ pickTimeHybrid: true }), { pickTimeHybrid: true });
  assert.equal(beatGridSettingsBodySchema.safeParse({ pickTimeHybrid: 'yes' }).success, false);
  assert.deepEqual(beatGridSettingsBodySchema.parse({ pickTimeDevice: 'gpu', extra: 1 }), { pickTimeDevice: 'gpu' });
  for (const body of [undefined, {}, { paused: 'yes' }, { enabled: 1 }, { pickTimeDevice: 'auto' }, 'x']) {
    const r = beatGridSettingsBodySchema.safeParse(body);
    assert.equal(r.success, false, JSON.stringify(body));
    assert.equal(message(r), 'Invalid Beat grids setting.', JSON.stringify(body));
  }
});

test('backfill defaults to 100 tracks and accepts 0 for the whole library', () => {
  assert.deepEqual(beatGridBackfillBodySchema.parse(undefined), { limit: 100, refresh: false });
  assert.deepEqual(beatGridBackfillBodySchema.parse({ limit: 0, refresh: true }), { limit: 0, refresh: true });
  assert.equal(beatGridBackfillBodySchema.parse({ retaggedOnly: true }).retaggedOnly, true);
  for (const body of [{ limit: -1 }, { limit: 1.5 }, { limit: null }, { limit: '5' }, { refresh: 'true' }]) {
    const r = beatGridBackfillBodySchema.safeParse(body);
    assert.equal(r.success, false, JSON.stringify(body));
    assert.equal(message(r), 'Invalid beat grid backfill limit or mode.', JSON.stringify(body));
  }
});

test('backfill pause needs a boolean', () => {
  assert.deepEqual(beatGridBackfillPauseBodySchema.parse({ paused: false }), { paused: false });
  for (const body of [undefined, {}, { paused: 'false' }]) {
    const r = beatGridBackfillPauseBodySchema.safeParse(body);
    assert.equal(r.success, false);
    assert.equal(message(r), 'paused must be a boolean');
  }
});
