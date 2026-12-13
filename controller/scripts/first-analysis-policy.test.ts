// setup/first-analysis-policy.ts: only a new station's first completed setup
// arms the first analysis run, and an armed run holds until it can start.
//
// Run: `npm test -- first-analysis-policy`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { armsFirstAnalysis, firstAnalysisHoldLine, firstAnalysisStep } from '../src/setup/first-analysis-policy.js';

const first = { completedBefore: null, needsSetup: false, hosted: false, analysedRows: 0 };

test('the first setup of a station with nothing analysed arms the analysis', () => {
  assert.equal(armsFirstAnalysis(first), true);
  assert.equal(armsFirstAnalysis({ ...first, completedBefore: undefined }), true);
  // Unread catalogue: armed, and every try reads it again before starting.
  assert.equal(armsFirstAnalysis({ ...first, analysedRows: null }), true);
});

test('a wizard re-run, a station with no music and a hosted box arm nothing', () => {
  assert.equal(armsFirstAnalysis({ ...first, completedBefore: '2026-12-13T14:50:00.000Z' }), false);
  assert.equal(armsFirstAnalysis({ ...first, needsSetup: true }), false);
  assert.equal(armsFirstAnalysis({ ...first, hosted: true }), false);
});

test('an older station that never saved the wizard but has an analysed library arms nothing', () => {
  // Env, CLI or pre-wizard setup: no setupCompletedAt, yet analysed long ago.
  assert.equal(armsFirstAnalysis({ ...first, completedBefore: undefined, analysedRows: 1 }), false);
  assert.equal(armsFirstAnalysis({ ...first, completedBefore: null, analysedRows: 9_770 }), false);
});

const ready = { needsSetup: false, hosted: false, analysedRows: 0, running: false, analyzerReachable: true };

test('an armed run starts once nothing is in the way', () => {
  assert.deepEqual(firstAnalysisStep(ready), { act: 'start' });
});

test('an armed run holds while the slot is taken, the analyzer is down, the DB is unread or the music is gone', () => {
  assert.deepEqual(firstAnalysisStep({ ...ready, running: true }), { act: 'hold', reason: 'busy' });
  assert.deepEqual(firstAnalysisStep({ ...ready, analyzerReachable: false }), { act: 'hold', reason: 'analyzer' });
  assert.deepEqual(firstAnalysisStep({ ...ready, analysedRows: null }), { act: 'hold', reason: 'library' });
  assert.deepEqual(firstAnalysisStep({ ...ready, needsSetup: true }), { act: 'hold', reason: 'music' });
  for (const reason of ['busy', 'analyzer', 'library', 'music'] as const) {
    assert.match(firstAnalysisHoldLine(reason), /^First library analysis waiting: /);
  }
});

test('an armed run is dropped once the library is analysed some other way, or the box is hosted', () => {
  assert.deepEqual(firstAnalysisStep({ ...ready, analysedRows: 3 }), { act: 'disarm', reason: 'analysed' });
  // Analysed beats busy: the operator's own run already did the work.
  assert.deepEqual(firstAnalysisStep({ ...ready, analysedRows: 3, running: true }), { act: 'disarm', reason: 'analysed' });
  assert.deepEqual(firstAnalysisStep({ ...ready, hosted: true }), { act: 'disarm', reason: 'hosted' });
});
