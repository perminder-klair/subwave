// audio.wholeTrackBeatGrids is a two-way switch (#2598 made it one-way), and
// ANALYZE_DOWNBEATS=beat-this never turns whole-track grids on, as the root
// invariant says. With grids switched off under New Style Stems, both mix
// types stand down to the normal transition, a render in flight is abandoned
// (its stillCurrent reads the same switch), and nothing turns grids back on.
//
// Run: npm test -- whole-grid-switch

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = mkdtempSync(join(tmpdir(), 'subwave-whole-grid-switch-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { wholeBeatGridEnabled } = await import('../src/music/whole-beat-grid.js');
const { newStyleStandDown, regularStemBlendsEnabled, stemBeatsEnabled } = await import('../src/broadcast/regular-stem-mode.js');
const { maybeRenderStemBeats } = await import('../src/broadcast/stem-beats.js');

after(async () => { await removeTempDir(stateRoot); });

before(async () => {
  await settings.load();
  const personas = settings.get().personas.map((persona, index) =>
    index === 0 ? { ...persona, djMode: true } : persona);
  await settings.update({ personas });
});

test('whole-track grids turn off again once on', async () => {
  await settings.update({ audio: { wholeTrackBeatGrids: true } });
  assert.equal(wholeBeatGridEnabled(), true);
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  assert.equal(wholeBeatGridEnabled(), false, 'off is accepted, not refused as a one-way opt-in');
  setCache(null);
  await settings.load();
  assert.equal(settings.get().audio.wholeTrackBeatGrids, false, 'and stays off across a cold load');
});

test('ANALYZE_DOWNBEATS=beat-this neither turns grids on nor stops turning them off', async () => {
  const saved = process.env.ANALYZE_DOWNBEATS;
  process.env.ANALYZE_DOWNBEATS = 'beat-this';
  try {
    await settings.update({ audio: { wholeTrackBeatGrids: false } });
    assert.equal(wholeBeatGridEnabled(), false);
    await settings.update({ audio: { wholeTrackBeatGrids: true } });
    await settings.update({ audio: { wholeTrackBeatGrids: false } });
    assert.equal(wholeBeatGridEnabled(), false);
  } finally {
    if (saved === undefined) delete process.env.ANALYZE_DOWNBEATS; else process.env.ANALYZE_DOWNBEATS = saved;
  }
});

test('New Style Stems stand down while grids are off, and run again when they are on', async () => {
  await settings.update({
    audio: { wholeTrackBeatGrids: true },
    transitions: { pairDrain: true, stemsEnabled: true, stemsStyle: 'new-style', newStyleStemBeats: true, newStyleStemBlends: true },
  });
  assert.equal(newStyleStandDown(), null);
  assert.equal(stemBeatsEnabled(), true);
  assert.equal(regularStemBlendsEnabled(), true);

  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  assert.equal(newStyleStandDown(), 'grids-off');
  assert.equal(stemBeatsEnabled(), false, 'Stem Beats stands down (and an in-flight render, which re-reads this, is abandoned)');
  assert.equal(regularStemBlendsEnabled(), false, 'New Style Stem Blend stands down');
  assert.equal(settings.get().transitions.newStyleStemBeats, true, 'the operator\'s switches are kept');
  assert.equal(wholeBeatGridEnabled(), false, 'nothing turns grids back on');
  const lines: string[] = [];
  const out = { id: 'a', title: 'A', artist: 'X', duration: 200 };
  const inn = { id: 'b', title: 'B', artist: 'Y', duration: 200 };
  assert.equal(await maybeRenderStemBeats(out, inn, 200, (_kind, message) => lines.push(message)), null);
  assert.deepEqual(lines, [], 'no render is tried and no misleading "no prepared cues" fallback is logged');

  await settings.update({ audio: { wholeTrackBeatGrids: true } });
  assert.equal(newStyleStandDown(), null);
  assert.equal(stemBeatsEnabled(), true);

  // The legacy path never reads grids.
  await settings.update({ audio: { wholeTrackBeatGrids: false }, transitions: { stemsStyle: 'legacy', stemBlends: true } });
  assert.equal(newStyleStandDown(), null);
  assert.equal(regularStemBlendsEnabled(), true);
});
