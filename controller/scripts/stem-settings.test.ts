import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import * as settings from '../src/settings.js';
import { setCache } from '../src/settings/store.js';
import { newStyleTempoMatchEnabled, regularStemBlendsEnabled, stemBeatsEnabled, stemsEnabled } from '../src/broadcast/regular-stem-mode.js';
import { beatGridStatus } from '../src/music/beat-grid-backfill.js';
import { wholeBeatGridEnabled } from '../src/music/whole-beat-grid.js';

async function restart() {
  setCache(null);
  await settings.load();
  return settings.get();
}

test('fresh and older stations keep Legacy settings across style switches and restarts', async () => {
  const fresh = await restart();
  assert.equal(fresh.transitions.stemsStyle, 'legacy');
  assert.equal(wholeBeatGridEnabled(), false);
  for (const stemsStyle of [undefined, 'unknown']) {
    await writeFile(join(process.env.STATE_DIR!, 'settings.json'), JSON.stringify({
      transitions: { stemsStyle, stemBlends: true, pickTimeStems: true },
      audio: { stemCache: true, stemCacheGb: 8 },
    }));
    const old = await restart();
    assert.equal(old.transitions.stemsStyle, 'legacy');
    assert.equal(regularStemBlendsEnabled(), true);
    assert.equal(stemBeatsEnabled(), false);
  }

  await settings.update({
    audio: { wholeTrackBeatGrids: true, beatGridPickTimeDevice: 'gpu' },
    transitions: { stemsStyle: 'new-style', newStyleStemBeats: true, cacheNewStyleStems: false },
  });
  const next = await restart();
  assert.equal(beatGridStatus().prepareCues, true);
  assert.equal(beatGridStatus().job, null);
  assert.equal(next.audio.beatGridPickTimeDevice, 'gpu');
  assert.equal(next.transitions.cacheNewStyleStems, false);
  assert.equal(stemBeatsEnabled(), true);
  await settings.update({ transitions: { stemsEnabled: false } });
  await restart();
  assert.equal(stemsEnabled(), false);
  assert.equal(beatGridStatus().prepareCues, false);
  assert.equal(beatGridStatus().prepareBlend, false);
  assert.equal(stemBeatsEnabled(), false);
  assert.equal(regularStemBlendsEnabled(), false);
  assert.equal(wholeBeatGridEnabled(), true);
  await settings.update({ transitions: { stemsEnabled: true, stemsStyle: 'legacy' } });
  const legacy = await restart();
  assert.equal(wholeBeatGridEnabled(), true);
  assert.equal(regularStemBlendsEnabled(), true);
  assert.equal(stemBeatsEnabled(), false);
  assert.equal(legacy.transitions.pickTimeStems, true);
  assert.equal(legacy.audio.stemCache, true);
  assert.equal(legacy.audio.stemCacheGb, 8);
});

test('the New Style tempo match is off unless saved on, survives a cold load and refuses a non-boolean', async () => {
  const file = join(process.env.STATE_DIR!, 'settings.json');
  for (const newStyleTempoMatch of [undefined, 'yes', 1]) {
    await writeFile(file, JSON.stringify({ transitions: { stemsStyle: 'new-style', newStyleStemBlends: true, newStyleTempoMatch } }));
    assert.equal((await restart()).transitions.newStyleTempoMatch, false);
    assert.equal(newStyleTempoMatchEnabled(), false);
  }
  await settings.update({ transitions: { newStyleTempoMatch: true } });
  assert.equal((await restart()).transitions.newStyleTempoMatch, true);
  assert.equal(newStyleTempoMatchEnabled(), true);
  await assert.rejects(settings.update({ transitions: { newStyleTempoMatch: 'on' } }), /newStyleTempoMatch must be true or false/);
});
