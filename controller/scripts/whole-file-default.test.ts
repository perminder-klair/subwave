// The whole-file analysis lane (music/whole-file-switch.ts) is on by default:
// every analysis run also measures the whole-file facets (loudness v2 with its
// curve, and edges) for the tracks that need them, so a station gets waveform
// bars and whole-file trims without an opt-in (#2585).
//
// Who decides: ANALYZE_WHOLE_FILE set to an on or off word wins either way;
// unset (or malformed), the Library toggle (settings.audio.wholeFile) does;
// neither says, it is on. The toggle survives a restart (a cold load), and the
// admin read reports which of the three decided so the page can lock the
// toggle the env overrules.
//
// Run: `npm test -- whole-file-default`.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir } from './test-utils/temp-dir.js';
import { coldLoadSettings } from './test-utils/settings.js';

process.env.STATE_DIR = createTempDir(path.join(tmpdir(), 'subwave-whole-file-default-'));
delete process.env.ANALYZE_WHOLE_FILE;
const { config } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { decideWholeFile, wholeFileDecision, wholeFileWanted } = await import('../src/music/whole-file-switch.js');

// config.ts reads the env once, at import, so each value gets a fresh copy of
// the module (a distinct specifier is a distinct module instance).
let copy = 0;
async function envWord(v: string): Promise<boolean | null> {
  process.env.ANALYZE_WHOLE_FILE = v;
  try {
    const fresh = (await import(`../src/config.js?whole-file-default=${++copy}`)) as typeof import('../src/config.js');
    return fresh.config.analyzer.wholeFile;
  } finally {
    delete process.env.ANALYZE_WHOLE_FILE;
  }
}

test('the env says on, off, or nothing: a malformed word is nothing, never a lock', async () => {
  assert.equal(config.analyzer.wholeFile, null, 'unset');
  for (const v of ['0', 'false', 'no', 'off', 'OFF']) assert.equal(await envWord(v), false, v);
  for (const v of ['1', 'true', 'yes', 'on']) assert.equal(await envWord(v), true, v);
  assert.equal(await envWord('maybe'), null);
});

test('the env wins either way, then the toggle, then on', () => {
  assert.deepEqual(decideWholeFile(false, true), { on: false, source: 'env' });
  assert.deepEqual(decideWholeFile(true, false), { on: true, source: 'env' });
  assert.deepEqual(decideWholeFile(null, false), { on: false, source: 'setting' });
  assert.deepEqual(decideWholeFile(null, true), { on: true, source: 'setting' });
  assert.deepEqual(decideWholeFile(null, undefined), { on: true, source: 'default' });
  // Only a real boolean is the operator's word; anything else is the default.
  assert.deepEqual(decideWholeFile(null, 'false'), { on: true, source: 'default' });
});

test('a settings file from before the toggle loads it on', async () => {
  const s = await coldLoadSettings({ audio: { vocalActivity: false } });
  assert.equal(s.audio.wholeFile, true);
  assert.equal(wholeFileWanted(), true);
});

test('the Library toggle turns the lane off and the choice survives a restart', async () => {
  await settings.update({ audio: { wholeFile: false } } as never);
  assert.deepEqual(wholeFileDecision(), { on: false, source: 'setting' });
  // Restart: drop the in-memory cache and re-read what update() persisted.
  setCache(null);
  await settings.load();
  assert.equal(settings.get().audio.wholeFile, false);
  assert.equal(wholeFileWanted(), false);
  await settings.update({ audio: { wholeFile: true } } as never);
  setCache(null);
  await settings.load();
  assert.equal(wholeFileWanted(), true);
});

test('ANALYZE_WHOLE_FILE set overrules the saved toggle', async () => {
  const lane = config.analyzer as { wholeFile: boolean | null };
  const was = lane.wholeFile;
  try {
    await settings.update({ audio: { wholeFile: true } } as never);
    lane.wholeFile = false;
    assert.deepEqual(wholeFileDecision(), { on: false, source: 'env' });
    await settings.update({ audio: { wholeFile: false } } as never);
    lane.wholeFile = true;
    assert.deepEqual(wholeFileDecision(), { on: true, source: 'env' });
  } finally {
    lane.wholeFile = was;
  }
});
