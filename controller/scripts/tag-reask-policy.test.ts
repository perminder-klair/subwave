// The re-ask selection after a tagging run's analysis (tag-library/reask-policy.ts):
// which of the run's new tracks go back to the LLM once their sound is measured.
//
// Run: npm test -- tag-reask-policy

import assert from 'node:assert/strict';
import test from 'node:test';
import { selectReask, type ReaskTrack } from '../src/music/tag-library/reask-policy.js';

const rows: Record<string, ReaskTrack | null> = {
  measured: { hasMoods: false, untaggableKey: 'asked-without-sound' },
  unchanged: { hasMoods: false, untaggableKey: 'same-question' },
  spread: { hasMoods: true, untaggableKey: null },
  neverAsked: { hasMoods: false, untaggableKey: null },
  gone: null,
};
const holds = (_id: string, key: string) => key === 'same-question';
const pick = (scope: string[]) => selectReask(scope, id => rows[id] ?? null, holds);

test('a track the model could not tell, whose question the analysis changed, is asked again', () => {
  assert.deepEqual(pick(['measured']), ['measured']);
});

test('a mark that still matches what the run would ask is not asked again', () => {
  assert.deepEqual(pick(['unchanged']), []);
});

test('a track with moods (spread or tagged since) is never traded for a possibly empty answer', () => {
  assert.deepEqual(pick(['spread']), []);
  // Even with a mark the rule would call stale: moods win.
  assert.deepEqual(selectReask(['x'], () => ({ hasMoods: true, untaggableKey: 'stale' }), () => false), []);
});

test('a track never asked, or gone from the library, is left to the next run', () => {
  assert.deepEqual(pick(['neverAsked', 'gone']), []);
});

test('the staleness rule is the one passed in, asked with the stored mark', () => {
  const asked: Array<[string, string]> = [];
  selectReask(['measured', 'unchanged'], id => rows[id] ?? null, (id, key) => { asked.push([id, key]); return false; });
  assert.deepEqual(asked, [['measured', 'asked-without-sound'], ['unchanged', 'same-question']]);
});

test('scope order is kept and a repeated id is asked once', () => {
  const all: Record<string, ReaskTrack> = {
    b: { hasMoods: false, untaggableKey: 'k' },
    a: { hasMoods: false, untaggableKey: 'k' },
  };
  assert.deepEqual(selectReask(['b', 'a', 'b'], id => all[id] ?? null, () => false), ['b', 'a']);
});
