// The re-ask selection after a tagging run's analysis (tag-library/reask-policy.ts):
// which of the run's new tracks go back to the LLM once their sound is measured.
//
// Run: npm test -- tag-reask-policy

import assert from 'node:assert/strict';
import test from 'node:test';
import { selectReask } from '../src/music/tag-library/reask-policy.js';

// The marks as they stand after the analysis; a row with moods has none.
const marks = new Map([
  ['measured', 'asked-without-sound'],
  ['unchanged', 'same-question'],
  ['neverAsked', 'asked-under-an-older-model'],
]);
const couldNotTell = new Set(['measured', 'unchanged', 'spread']);
const holds = (_id: string, key: string) => key === 'same-question';
const pick = (scope: string[]) => selectReask(scope, couldNotTell, marks, holds);

test('a track the model could not tell, whose question the analysis changed, is asked again', () => {
  assert.deepEqual(pick(['measured']), ['measured']);
});

test('a mark that still matches what the run would ask is not asked again', () => {
  assert.deepEqual(pick(['unchanged']), []);
});

test('a track tagged since (its mark is gone) is never traded for a possibly empty answer', () => {
  assert.deepEqual(pick(['spread']), []);
});

test('a track this run never asked is left to the next run, however stale its mark', () => {
  assert.deepEqual(pick(['neverAsked', 'unknown']), []);
});

test('a track outside the scope is not asked, whatever its mark', () => {
  assert.deepEqual(pick([]), []);
});

test('the staleness rule is the one passed in, asked with the stored mark', () => {
  const asked: Array<[string, string]> = [];
  selectReask(['measured', 'unchanged'], couldNotTell, marks, (id, key) => { asked.push([id, key]); return false; });
  assert.deepEqual(asked, [['measured', 'asked-without-sound'], ['unchanged', 'same-question']]);
});

test('scope order is kept and a repeated id is asked once', () => {
  const both = new Map([['a', 'k'], ['b', 'k']]);
  assert.deepEqual(selectReask(['b', 'a', 'b'], new Set(['a', 'b']), both, () => false), ['b', 'a']);
});
