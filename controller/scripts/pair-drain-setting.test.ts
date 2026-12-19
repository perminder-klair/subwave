// transitions.pairDrain is the kill-switch back to the eager drain, and a
// station that turned it off keeps it off through the New Style Stems upgrade:
// the setting is honoured, New Style Stems stand down to the normal transition
// with one booth line saying why, and the doctor names the conflict for both
// stem styles.
//
// Run: npm test -- pair-drain-setting

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = mkdtempSync(join(tmpdir(), 'subwave-pair-drain-setting-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const { queue } = await import('../src/broadcast/queue.js');
const { newStyleStandDown } = await import('../src/broadcast/regular-stem-mode.js');
const { stemPairDrainFinding } = await import('../src/doctor/checks-station.js');

after(async () => {
  const q = queue as any;
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  library.shutdown();
  await removeTempDir(stateRoot);
});

before(async () => {
  await settings.load();
  const personas = settings.get().personas.map((persona, index) =>
    index === 0 ? { ...persona, djMode: true } : persona);
  // Grids on, so pair drain is the only reason New Style Stems could stand down.
  await settings.update({ personas, audio: { wholeTrackBeatGrids: true } });
});

test('pairDrain off turns the held drain off under a DJ-mode persona', async () => {
  await settings.update({ transitions: { pairDrain: true } });
  assert.equal(queue.pairDrainActive(), true);
  await settings.update({ transitions: { pairDrain: false } });
  assert.equal(queue.pairDrainActive(), false, 'the kill-switch is honoured');
  await settings.update({ transitions: { pairDrain: true } });
});

test('New Style Stems stand down with pair drain off, and say so once', async () => {
  await settings.update({ transitions: { stemsEnabled: true, stemsStyle: 'new-style', newStyleStemBeats: true, pairDrain: false } });
  assert.equal(newStyleStandDown(), 'pair-drain-off');
  const lines: Array<[string, string]> = [];
  const q = queue as any;
  const log = q.log;
  q.log = (kind: string, message: string) => { lines.push([kind, message]); };
  try {
    q.noteNewStyleStandDown();
    q.noteNewStyleStandDown();
    assert.equal(lines.length, 1, 'one line when the stand-down starts, not one per drain');
    assert.equal(lines[0][0], 'warn');
    assert.match(lines[0][1], /New Style Stems stand down: Pair-aware transitions are off/);
    await settings.update({ transitions: { pairDrain: true } });
    assert.equal(newStyleStandDown(), null);
    q.noteNewStyleStandDown();
    assert.equal(lines.length, 2);
    assert.match(lines[1][1], /can run again/);
  } finally {
    q.log = log;
  }
  // The legacy path and the new style switched off never stand down here.
  await settings.update({ transitions: { stemsStyle: 'legacy', pairDrain: false } });
  assert.equal(newStyleStandDown(), null);
  await settings.update({ transitions: { stemsStyle: 'new-style', newStyleStemBeats: false, newStyleStemBlends: false } });
  assert.equal(newStyleStandDown(), null);
  await settings.update({ transitions: { pairDrain: true } });
});

test('the doctor names stem transitions without pair drain, for both styles', () => {
  assert.match(stemPairDrainFinding({ transitions: { stemBlends: true, pairDrain: false } })?.detail ?? '', /stem blends are on/);
  assert.match(stemPairDrainFinding({ transitions: { stemsStyle: 'new-style', newStyleStemBeats: true, pairDrain: false } })?.detail ?? '',
    /New Style Stems are on/);
  assert.equal(stemPairDrainFinding({ transitions: { stemBlends: true, pairDrain: true } }), null);
  assert.equal(stemPairDrainFinding({ transitions: { stemBlends: true } }), null, 'absent is on');
  assert.equal(stemPairDrainFinding({ transitions: { stemBlends: true, pairDrain: false, stemsEnabled: false } }), null);
  assert.equal(stemPairDrainFinding({ transitions: { stemsStyle: 'new-style', stemBlends: true, pairDrain: false } }), null,
    'the legacy toggle is not read under the new style');
});
