// music/cover-policy.ts: what a cover answer means, the single second ask,
// and how long a missing answer may be kept.
//
// Run: npm test -- cover-policy

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cachedCoverUsable, classifyCoverAnswer, coverCacheControl, isMissing, MISSING_TTL_MS, shouldAskAgain,
} from '../src/music/cover-policy.js';

test('an answer is art, the placeholder, or an error document', () => {
  assert.equal(classifyCoverAnswer('image/jpeg', false), 'image');
  assert.equal(classifyCoverAnswer('image/webp', true), 'placeholder');
  assert.equal(classifyCoverAnswer('application/json', false), 'error-document');
  assert.equal(classifyCoverAnswer('text/xml; charset=utf-8', false), 'error-document');
  assert.equal(classifyCoverAnswer('application/octet-stream', false), 'image', 'anything else is served as sent');
  assert.equal(isMissing('image'), false);
  assert.equal(isMissing('placeholder'), true);
  assert.equal(isMissing('error-document'), true);
});

test('a missing answer is asked once more, and only once; art never', () => {
  assert.equal(shouldAskAgain('placeholder', 1), true);
  assert.equal(shouldAskAgain('error-document', 1), true);
  assert.equal(shouldAskAgain('placeholder', 2), false);
  assert.equal(shouldAskAgain('error-document', 2), false);
  assert.equal(shouldAskAgain('image', 1), false);
});

test('art keeps a day, immutable; a missing answer at most five minutes, never immutable', () => {
  assert.equal(coverCacheControl(false), 'public, max-age=86400, immutable');
  const missing = coverCacheControl(true);
  assert.doesNotMatch(missing, /immutable/);
  const maxAge = Number(/max-age=(\d+)/.exec(missing)?.[1]);
  assert.ok(maxAge > 0 && maxAge <= 300, missing);
  assert.ok(MISSING_TTL_MS <= 300_000);
  assert.equal(maxAge * 1000, MISSING_TTL_MS, 'browser and in-process cache expire together');
});

test('the in-process cache forgets a miss after the TTL, never art', () => {
  const at = 1_000_000;
  assert.equal(cachedCoverUsable({ missing: true, at }, at + MISSING_TTL_MS - 1), true);
  assert.equal(cachedCoverUsable({ missing: true, at }, at + MISSING_TTL_MS), false);
  assert.equal(cachedCoverUsable({ missing: false, at }, at + 365 * 86_400_000), true);
});
