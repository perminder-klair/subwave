// The body each Library beat grid job POSTs (beat-grid-jobs.ts): the bar-line
// run sends only its limit and the drop-only flag, which is all the route takes.
//
// Run: npm test -- beat-grid-jobs

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BAR_LINES_JOB_LABEL, beatGridBackfillBody } from './beat-grid-jobs';

test('the bar-line run sends its limit and halfBarDropsOnly, nothing else', () => {
  assert.deepEqual(beatGridBackfillBody('bar-lines', 500), { limit: 500, halfBarDropsOnly: true });
  assert.deepEqual(beatGridBackfillBody('bar-lines', 0), { limit: 0, halfBarDropsOnly: true });
  assert.equal(BAR_LINES_JOB_LABEL, 'Place bar lines and measure bar structure');
});

test('prepare and re-measure keep the bodies they always sent', () => {
  assert.deepEqual(beatGridBackfillBody('prepare', 100), { limit: 100, refresh: false });
  assert.deepEqual(beatGridBackfillBody('remeasure', 5000), { limit: 5000, refresh: true });
});

test('the retagged refresh ignores the choice and the limit', () => {
  const body = { limit: 0, refresh: true, retaggedOnly: true, refreshCues: true };
  assert.deepEqual(beatGridBackfillBody('prepare', 100, true), body);
  assert.deepEqual(beatGridBackfillBody('bar-lines', 100, true), body);
});
