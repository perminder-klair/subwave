// The three Sub/Flow settings (picker.flowProtectBeforeSec,
// picker.flowProtectAfterSec, picker.flowAllowAboveMax) survive a controller
// restart. settings.load() composes the picker block explicitly rather than
// spreading DEFAULTS, so a field missing there saves and works until the next
// cold load, then silently vanishes (#1317, #1327). Hence a COLD-LOAD round
// trip: update() writes, setCache(null) + load() reads it back as a restart
// would. An in-process assertion passes on the broken code.
//
// Run: npm test -- sub-flow-settings

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { coldLoadSettings } from './test-utils/settings.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-flow-settings-'));
process.env.STATE_DIR = stateRoot;

const { setCache } = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
test.after(() => removeTempDir(stateRoot));

test('saved Flow settings survive a restart', async () => {
  await settings.update({ picker: { flowProtectBeforeSec: 12, flowProtectAfterSec: 20, flowAllowAboveMax: true } });
  const stored = JSON.parse(readFileSync(path.join(stateRoot, 'settings.json'), 'utf8'));
  setCache(null);
  await settings.load();
  const picker = settings.get().picker;
  assert.equal(picker.flowProtectBeforeSec, 12);
  assert.equal(picker.flowProtectAfterSec, 20);
  assert.equal(picker.flowAllowAboveMax, true);
  assert.equal(stored.picker.flowProtectBeforeSec, 12, 'update() wrote it to disk');
});

test('an older settings.json loads the defaults, byte for byte as before', async () => {
  const { picker } = await coldLoadSettings({ picker: { albumHours: 3 } });
  assert.equal(picker.flowProtectBeforeSec, 5);
  assert.equal(picker.flowProtectAfterSec, 5);
  assert.equal(picker.flowAllowAboveMax, false);
  assert.equal(picker.albumHours, 3);
});

test('a hand-edited value is repaired on load, never fatal', async () => {
  const { picker } = await coldLoadSettings({ picker: { flowProtectBeforeSec: 99, flowProtectAfterSec: 'x', flowAllowAboveMax: 'yes' } });
  assert.equal(picker.flowProtectBeforeSec, 30);
  assert.equal(picker.flowProtectAfterSec, 5);
  assert.equal(picker.flowAllowAboveMax, false);
});

test('update() refuses an out-of-range window', async () => {
  await assert.rejects(() => settings.update({ picker: { flowProtectBeforeSec: 0 } }));
  await assert.rejects(() => settings.update({ picker: { flowProtectAfterSec: 31 } }));
});
