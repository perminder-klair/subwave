import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import * as settings from '../src/settings.js';
import { setCache } from '../src/settings/store.js';
import { newStyleStandDown, regularStemBlendsEnabled, stemBeatsEnabled, stemBeatsPreferred, stemMixesOn } from '../src/broadcast/regular-stem-mode.js';
import { beatGridStatus } from '../src/music/beat-grid-backfill.js';
import { wholeBeatGridEnabled } from '../src/music/whole-beat-grid.js';

const file = join(process.env.STATE_DIR!, 'settings.json');
async function restart(stored?: object) {
  if (stored) await writeFile(file, JSON.stringify(stored));
  setCache(null);
  await settings.load();
  return settings.get();
}
const onAir = () => ({ blend: regularStemBlendsEnabled(), beats: stemBeatsEnabled() });
// One switch, both mixes: Stem Beats is the backup for a pair Stem Blend can't mix.
const ALL = { blend: true, beats: true };
const NONE = { blend: false, beats: false };

test('a new station has stem mixes off, and so does one that never chose a mix', async () => {
  const never = [
    undefined,
    { transitions: {} },
    { transitions: { stemsEnabled: true, stemsStyle: 'legacy', stemBlends: false }, audio: { stemCache: true } },
    { transitions: { stemsEnabled: true, stemsStyle: 'new-style' }, audio: { wholeTrackBeatGrids: true } },
    { transitions: { stemsEnabled: false, stemsStyle: 'new-style', newStyleStemBlends: true, newStyleStemBeats: true } },
    { transitions: { stemsEnabled: false, stemBlends: true } },
    { transitions: { stemBlends: 'yes', newStyleStemBlends: 1 } },
  ];
  for (const stored of never) {
    const s = await restart(stored);
    assert.equal(s.transitions.stemMixes, false, JSON.stringify(stored));
    assert.equal(s.transitions.stemMixesNotice, false);
    assert.equal(s.audio.wholeTrackBeatGrids, stored?.audio !== undefined && 'wholeTrackBeatGrids' in stored.audio, 'grids are left as they were');
    assert.equal(stemMixesOn(), false);
    assert.deepEqual(onAir(), NONE);
  }
});

test('a New Style station with either mix keeps stem mixes on, with its own grids setting', async () => {
  for (const mix of ['newStyleStemBlends', 'newStyleStemBeats']) {
    const s = await restart({ transitions: { stemsStyle: 'new-style', [mix]: true }, audio: { wholeTrackBeatGrids: true } });
    assert.equal(s.transitions.stemMixes, true, mix);
    assert.equal(s.transitions.stemMixesNotice, false);
    assert.deepEqual(onAir(), ALL);
  }
  const paused = await restart({ transitions: { stemsStyle: 'new-style', newStyleStemBlends: true } });
  assert.equal(paused.transitions.stemMixes, true);
  assert.equal(wholeBeatGridEnabled(), false, 'grids it had off stay off');
  assert.equal(newStyleStandDown(), 'grids-off');
});

test('a station on Legacy blends moves over with its grids and one note, and an operator\'s off then sticks', async () => {
  for (const stemsStyle of [undefined, 'legacy', 'unknown']) {
    const s = await restart({ transitions: { stemsStyle, stemBlends: true, pickTimeStems: true }, audio: { stemCache: true, stemCacheGb: 8 } });
    assert.equal(s.transitions.stemMixes, true);
    assert.equal(s.transitions.stemMixesNotice, true);
    assert.equal(s.audio.stemCacheGb, 8);
    assert.deepEqual(onAir(), ALL);
  }
  // Any save writes the switch, so the move is made once: grids turned off
  // after it stay off, and the note waits to be dismissed.
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  let s = await restart();
  assert.equal(s.transitions.stemMixes, true);
  assert.equal(s.transitions.stemMixesNotice, true);
  assert.equal(wholeBeatGridEnabled(), false);
  await assert.rejects(settings.update({ transitions: { stemMixesNotice: true } }), /can only be dismissed/);
  await settings.update({ transitions: { stemMixesNotice: false } });
  s = await restart();
  assert.equal(s.transitions.stemMixesNotice, false);
  assert.equal(s.transitions.stemMixes, true);
  await settings.update({ transitions: { stemMixes: false } });
  assert.equal((await restart()).transitions.stemMixes, false);
  assert.deepEqual(onAir(), NONE);
});

test('turning stem mixes on turns on beat grids and pair-aware transitions, unless the same save says otherwise', async () => {
  const off = { transitions: { stemMixes: false, pairDrain: false } };
  await restart(off);
  await settings.update({ transitions: { stemMixes: true } });
  assert.equal(settings.get().audio.wholeTrackBeatGrids, true);
  assert.equal(settings.get().transitions.pairDrain, true);
  assert.equal(beatGridStatus().prepareBlend, true);
  assert.equal(beatGridStatus().prepareCues, true, 'Stem Beats cues are prepared too');
  assert.deepEqual(onAir(), ALL);

  // Saving it again while on does not undo a later choice.
  await settings.update({ audio: { wholeTrackBeatGrids: false }, transitions: { pairDrain: false } });
  await settings.update({ transitions: { stemMixes: true } });
  assert.equal(settings.get().audio.wholeTrackBeatGrids, false);
  assert.equal(settings.get().transitions.pairDrain, false);

  await restart(off);
  await settings.update({ audio: { wholeTrackBeatGrids: false }, transitions: { stemMixes: true, pairDrain: false } });
  assert.equal(settings.get().audio.wholeTrackBeatGrids, false);
  assert.equal(settings.get().transitions.pairDrain, false);

  await settings.update({ audio: { wholeTrackBeatGrids: true }, transitions: { stemMixes: false } });
  assert.equal(beatGridStatus().prepareCues, false);
  assert.equal(beatGridStatus().prepareBlend, false);
  assert.equal(wholeBeatGridEnabled(), true, 'turning mixes off leaves the grids alone');
});

const REPLACED = ['stemsEnabled', 'stemsStyle', 'newStyleStemBlends', 'newStyleStemBeats', 'newStyleTempoMatch', 'stemBlends', 'pickTimeStems'];

test('the switches it replaced are ignored in a patch, and the next save drops them', async () => {
  // As the version before this one saved it: the one switch, and the seven beside it.
  await restart({
    transitions: { stemMixes: true, stemsEnabled: true, stemsStyle: 'new-style', newStyleStemBlends: true, newStyleStemBeats: true, newStyleTempoMatch: true, stemBlends: false, pickTimeStems: false },
    audio: { wholeTrackBeatGrids: true },
  });
  assert.deepEqual(onAir(), ALL);
  await settings.update({ transitions: { stemsEnabled: false, stemsStyle: 'legacy', newStyleStemBeats: false, newStyleTempoMatch: 'on', stemBlends: true } });
  assert.deepEqual(onAir(), ALL);
  const saved = JSON.parse(await readFile(file, 'utf8')).transitions;
  assert.equal(saved.stemMixes, true);
  assert.deepEqual(REPLACED.filter(key => key in saved), []);
  assert.deepEqual(REPLACED.filter(key => key in settings.get().transitions), []);
  await assert.rejects(settings.update({ transitions: { stemMixes: 'on' } }), /stemMixes must be true or false/);
  // The one switch wins over a stale file.
  assert.equal((await restart({ transitions: { stemMixes: false, stemsStyle: 'new-style', newStyleStemBlends: true } })).transitions.stemMixes, false);
});

test('Stem Blend goes first until a station saves Stem Beats, and the choice survives a restart', async () => {
  for (const stored of [undefined, { transitions: { stemMixes: true } }, { transitions: { stemMixFirst: 'both' } },
    { transitions: { stemsStyle: 'new-style', newStyleStemBeats: true } }]) {
    assert.equal((await restart(stored)).transitions.stemMixFirst, 'blend', JSON.stringify(stored));
  }
  await settings.update({ transitions: { stemMixFirst: 'beats' } });
  assert.equal(stemBeatsPreferred(), true);
  assert.equal((await restart()).transitions.stemMixFirst, 'beats');
  await settings.update({ transitions: { stemMixes: true } });
  assert.equal(settings.get().transitions.stemMixFirst, 'beats', 'a save that names another switch leaves it');
  await assert.rejects(settings.update({ transitions: { stemMixFirst: 'drums' } }), /stemMixFirst must be "blend" or "beats"/);
});

test('each new Stem Blend shape is off by default and its own switch survives a restart', async () => {
  const defaults = { loopTighten: false, drumBandSplit: false, filteredExit: false, heldVocal: false, harmonicSustain: false };
  for (const stored of [undefined, { transitions: { stemMixes: true } }, { transitions: { stemBlendShapes: { heldVocal: 'yes' } } }]) {
    assert.deepEqual((await restart(stored)).transitions.stemBlendShapes, defaults, JSON.stringify(stored));
  }
  await settings.update({ transitions: { stemBlendShapes: { heldVocal: true, loopTighten: true } } });
  assert.deepEqual((await restart()).transitions.stemBlendShapes, { ...defaults, heldVocal: true, loopTighten: true });
  await assert.rejects(settings.update({ transitions: { stemBlendShapes: { heldVocal: 'on' } } }), /heldVocal must be true or false/);
});
