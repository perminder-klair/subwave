import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playlistHasIntent } from '@/lib/schemas.generated';
import {
  PRESETS, RECIPE_DEFAULTS, buildRecipeBody, catalogueSummary, hasCountableFilter, recipeToForm,
  rulesSummary, soundSummary,
} from './recipe';
import type { RecipeFormValues } from './recipe';
import { YEAR_MAX } from './types';

const filled: RecipeFormValues = {
  ...RECIPE_DEFAULTS,
  prompt: 'rainy sunday jazz',
  seeds: [{ id: 's1', title: 'Blue in Green', artist: 'Miles Davis' }],
  moods: ['warm', 'late'],
  genres: ['jazz'],
  energies: ['low'],
  yearFrom: 1958,
  yearTo: 1972,
  bpmOn: true,
  minBpm: 80,
  maxBpm: 120,
  artists: ['Bill Evans'],
  arc: 'build',
  count: 40,
  artistSpacing: 3,
  capOn: true,
  minSec: 120,
  maxSec: 480,
  excludeRecent: true,
  instrumentalOnly: true,
  recentlyAdded: true,
};

// The reason this module exists: an Update on a synced playlist stores the rail
// as its recipe, so a field lost on the way back is lost from every sync after.
test('a recipe survives the trip to the wire and back', () => {
  const body = buildRecipeBody(filled, 'Chet Baker');
  const back = recipeToForm(body, filled.seeds);
  assert.deepEqual(back.values, filled);
  assert.equal(back.seedArtist, 'Chet Baker');
  assert.deepEqual(buildRecipeBody(back.values, back.seedArtist), body);
});

test('a blank rail is a blank recipe both ways, and has no intent', () => {
  const body = buildRecipeBody(RECIPE_DEFAULTS, '');
  assert.equal(playlistHasIntent(body), false, 'what the Generate gate and the save guard both read');
  assert.deepEqual(recipeToForm(body).values, RECIPE_DEFAULTS);
  assert.deepEqual(recipeToForm(undefined).values, RECIPE_DEFAULTS);
  assert.deepEqual(recipeToForm('garbage').values, RECIPE_DEFAULTS);
});

test('a length is sent as tracks or as minutes, never both', () => {
  const tracks = buildRecipeBody({ ...RECIPE_DEFAULTS, prompt: 'x', count: 30 }, '');
  assert.equal(tracks.knobs.targetCount, 30);
  assert.equal(tracks.knobs.targetMinutes, undefined);
  const minutes = buildRecipeBody({ ...RECIPE_DEFAULTS, prompt: 'x', lengthUnit: 'minutes', minutes: 90 }, '');
  // The generator reads `targetCount ?? minutes`: a count beside them retires them.
  assert.equal(minutes.knobs.targetCount, undefined);
  assert.equal(minutes.knobs.targetMinutes, 90);
  const back = recipeToForm(JSON.parse(JSON.stringify(minutes)));
  assert.equal(back.values.lengthUnit, 'minutes');
  assert.equal(back.values.minutes, 90);
});

test('a stored recipe is read leniently: garbage takes the rail\'s default', () => {
  const { values, seedArtist } = recipeToForm({
    prompt: 42,
    seedTrackIds: ['a', 7, ''],
    seedArtist: null,
    knobs: {
      moods: 'warm', energies: ['low', 3], energyArc: 'sideways', targetCount: 9000, artistSpacing: -4,
      eras: [{ fromYear: 1200 }, { toYear: 1990 }, null], minBpm: 'fast', maxTrackSeconds: 99999,
    },
    sources: 'nope',
  });
  assert.equal(values.prompt, '');
  assert.equal(seedArtist, '');
  assert.deepEqual(values.seeds, [{ id: 'a', title: 'Seed track', artist: '' }], 'an unnamed seed still shows as a chip');
  assert.deepEqual(values.moods, []);
  assert.deepEqual(values.energies, ['low']);
  assert.equal(values.arc, 'flat');
  assert.equal(values.count, 60);
  assert.equal(values.artistSpacing, 0);
  assert.equal(values.yearFrom, RECIPE_DEFAULTS.yearFrom, 'clamped to the slider');
  assert.equal(values.yearTo, 1990);
  assert.equal(values.bpmOn, false);
  assert.equal(values.capOn, true);
  assert.equal(values.maxSec, RECIPE_DEFAULTS.maxSec);
  assert.equal(values.recentlyAdded, false);
});

test('a folded section says what it holds', () => {
  assert.deepEqual(soundSummary(RECIPE_DEFAULTS), []);
  assert.deepEqual(catalogueSummary(RECIPE_DEFAULTS), []);
  assert.deepEqual(rulesSummary(RECIPE_DEFAULTS), []);
  assert.deepEqual(soundSummary(filled), ['warm', 'late', 'Low energy', '80–120 bpm', 'instrumental']);
  assert.deepEqual(catalogueSummary(filled), ['1958–1972', 'jazz', 'Bill Evans', '2:00–8:00 long', 'new arrivals']);
  assert.deepEqual(rulesSummary(filled), ['artists 3 apart', 'skip recent plays']);
  // A switch that is on with both ends open limits nothing, and says nothing.
  assert.deepEqual(soundSummary({ ...RECIPE_DEFAULTS, bpmOn: true }), []);
  assert.deepEqual(catalogueSummary({ ...RECIPE_DEFAULTS, yearFrom: 1990 }), ['since 1990']);
  assert.deepEqual(catalogueSummary({ ...RECIPE_DEFAULTS, yearTo: YEAR_MAX - 1 }), [`until ${YEAR_MAX - 1}`]);
  assert.deepEqual(rulesSummary({ ...RECIPE_DEFAULTS, artistSpacing: 0 }), ['artist repeats allowed']);
});

test('the estimate is asked for only when library.db can count the filter', () => {
  assert.equal(hasCountableFilter(RECIPE_DEFAULTS), false);
  assert.equal(hasCountableFilter({ ...RECIPE_DEFAULTS, prompt: 'x', genres: ['jazz'], bpmOn: true, minBpm: 100 }), false);
  assert.equal(hasCountableFilter({ ...RECIPE_DEFAULTS, moods: ['warm'] }), true);
  assert.equal(hasCountableFilter({ ...RECIPE_DEFAULTS, energies: ['low'] }), true);
  assert.equal(hasCountableFilter({ ...RECIPE_DEFAULTS, energies: ['low', 'high'] }), false, 'two energies are not one filter');
  assert.equal(hasCountableFilter({ ...RECIPE_DEFAULTS, instrumentalOnly: true }), true);
  assert.equal(hasCountableFilter({ ...RECIPE_DEFAULTS, yearTo: 1999 }), true);
});

test('every preset is a recipe the Generate gate accepts, and none names a mood', () => {
  const keys = new Set(Object.keys(RECIPE_DEFAULTS));
  for (const p of PRESETS) {
    for (const k of Object.keys(p.values)) assert.ok(keys.has(k), `${p.id}: ${k} is a rail field`);
    // The mood list is the station's own; a preset cannot know it.
    assert.equal(p.values.moods, undefined, p.id);
    const body = buildRecipeBody({ ...RECIPE_DEFAULTS, ...p.values }, '');
    if (p.id !== 'hour') assert.equal(playlistHasIntent(body), true, `${p.id} can generate as it stands`);
  }
  assert.equal(new Set(PRESETS.map(p => p.id)).size, PRESETS.length);
});
