// The desk's edge icons (stems/MixingDeskStatusIcon.tsx): which pairs show Stem
// Beats cues instead of beat grids. The header and every queue row read this.
import assert from 'node:assert/strict';
import test from 'node:test';
import { showsStemBeatsCues } from './MixingDeskStatusIcon';

test('cues show when Stem Beats is armed, or suits the pair and Stem Blend is not armed', () => {
  assert.equal(showsStemBeatsCues('unavailable', 'verified'), true);
  assert.equal(showsStemBeatsCues('verified', 'verified'), true);
  assert.equal(showsStemBeatsCues('suitable', 'suitable'), true);
  assert.equal(showsStemBeatsCues(undefined, 'suitable'), true);
  assert.equal(showsStemBeatsCues('verified', 'suitable'), false);
  assert.equal(showsStemBeatsCues('suitable', 'unavailable'), false);
  assert.equal(showsStemBeatsCues(undefined, undefined), false);
});
