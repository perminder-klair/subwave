// setup/first-analysis-policy.ts: the first completed setup starts one
// analysis run; nothing else does.
//
// Run: `npm test -- first-analysis-policy`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { startsFirstAnalysis } from '../src/setup/first-analysis-policy.js';

const first = { completedBefore: null, needsSetup: false, running: false, hosted: false };

test('the first setup that leaves a music source starts the analysis', () => {
  assert.equal(startsFirstAnalysis(first), true);
  assert.equal(startsFirstAnalysis({ ...first, completedBefore: undefined }), true);
});

test('a wizard re-run, a station with no music, a run already going and a hosted box start nothing', () => {
  assert.equal(startsFirstAnalysis({ ...first, completedBefore: '2026-12-13T14:50:00.000Z' }), false);
  assert.equal(startsFirstAnalysis({ ...first, needsSetup: true }), false);
  assert.equal(startsFirstAnalysis({ ...first, running: true }), false);
  assert.equal(startsFirstAnalysis({ ...first, hosted: true }), false);
});
