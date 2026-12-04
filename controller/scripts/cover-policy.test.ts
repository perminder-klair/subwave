// music/cover-policy.ts: what a cover answer means, the single second ask,
// how long a missing answer may be kept, and when a scan makes it doubtful.
//
// Run: npm test -- cover-policy

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cachedCoverUsable, classifyCoverAnswer, coverCacheable, coverCacheControl, isMissing, missingDuringScan,
  MISSING_TTL_MS, SCAN_READ_MAX_AGE_MS, SCAN_SETTLE_MS, scanReadFresh, shouldAskAgain,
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

test('art keeps a day, immutable; a missing answer 30 seconds, never immutable', () => {
  assert.equal(coverCacheControl(false), 'public, max-age=86400, immutable');
  assert.equal(coverCacheControl(false, true), 'public, max-age=86400, immutable', 'doubt is about misses only');
  const missing = coverCacheControl(true);
  assert.doesNotMatch(missing, /immutable/);
  const maxAge = Number(/max-age=(\d+)/.exec(missing)?.[1]);
  assert.equal(maxAge, 30, missing);
  assert.equal(maxAge * 1000, MISSING_TTL_MS, 'browser and in-process cache expire together');
});

test('a doubted miss is kept by nobody', () => {
  assert.equal(coverCacheControl(true, true), 'no-store');
  assert.equal(coverCacheable({ missing: true, doubtful: true }), false);
  assert.equal(coverCacheable({ missing: true, doubtful: false }), true);
  assert.equal(coverCacheable({ missing: false, doubtful: false }), true);
});

test('a miss during a scan, or within a minute of its end, is doubted; unknown fails open', () => {
  const now = Date.parse('2026-12-04T15:46:10Z');
  const ended = (msAgo: number) => new Date(now - msAgo).toISOString();
  assert.equal(SCAN_SETTLE_MS, 60_000);
  assert.equal(missingDuringScan({ scanning: true, lastScan: ended(3_600_000) }, now), true, 'scanning');
  assert.equal(missingDuringScan({ scanning: true, lastScan: null }, now), true, 'scanning, no lastScan (router sources)');
  assert.equal(missingDuringScan({ scanning: false, lastScan: ended(8_000) }, now), true, 'just ended');
  assert.equal(missingDuringScan({ scanning: false, lastScan: ended(SCAN_SETTLE_MS - 1) }, now), true);
  assert.equal(missingDuringScan({ scanning: false, lastScan: ended(SCAN_SETTLE_MS) }, now), false, 'settled');
  assert.equal(missingDuringScan({ scanning: false, lastScan: ended(-5_000) }, now), true, 'server clock a little ahead');
  assert.equal(missingDuringScan({ scanning: false, lastScan: '0001-01-01T00:00:00Z' }, now), false, 'never scanned');
  assert.equal(missingDuringScan({ scanning: false, lastScan: 'garbage' }, now), false);
  assert.equal(missingDuringScan({ scanning: false, lastScan: null }, now), false);
  assert.equal(missingDuringScan(null, now), false, 'unknown: believed, as before');
});

test('one scan-state read answers for a few seconds only', () => {
  assert.ok(SCAN_READ_MAX_AGE_MS >= 5_000 && SCAN_READ_MAX_AGE_MS <= 10_000);
  assert.equal(scanReadFresh(1_000, 1_000), true);
  assert.equal(scanReadFresh(1_000, 1_000 + SCAN_READ_MAX_AGE_MS - 1), true);
  assert.equal(scanReadFresh(1_000, 1_000 + SCAN_READ_MAX_AGE_MS), false);
  assert.equal(scanReadFresh(1_000, 500), false, 'a clock that went back reads again');
});

test('the in-process cache forgets a miss after the TTL, never art', () => {
  const at = 1_000_000;
  assert.equal(cachedCoverUsable({ missing: true, at }, at + MISSING_TTL_MS - 1), true);
  assert.equal(cachedCoverUsable({ missing: true, at }, at + MISSING_TTL_MS), false);
  assert.equal(cachedCoverUsable({ missing: false, at }, at + 365 * 86_400_000), true);
});
