// music/cover-policy.ts: what a cover answer means, the single second ask,
// how long a missing answer may be kept, and when a scan makes it doubtful.
//
// Run: npm test -- cover-policy

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cachedCoverUsable, classifyCoverAnswer, coverCacheable, coverCacheControl, isMissing, looksLikeArt, MIN_ART_BYTES,
  missingDuringScan, MISSING_TTL_MS, sniffImage, SCAN_READ_MAX_AGE_MS, SCAN_SETTLE_MS, scanReadFresh, shouldAskAgain,
} from '../src/music/cover-policy.js';

const sized = (head: number[], n = 2048) => Buffer.concat([Buffer.from(head), Buffer.alloc(n - head.length, 7)]);
const JPEG = sized([0xff, 0xd8, 0xff, 0xe0]);
const PNG = sized([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF = sized([...Buffer.from('GIF89a')]);
const WEBP = sized([...Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ')]);
const JSON_DOC = Buffer.from('{"subsonic-response":{"status":"failed","error":{"code":70,"message":"Artwork not found"}}}');

test('an answer is art, the placeholder, an error document, or not an image', () => {
  assert.equal(classifyCoverAnswer('image/jpeg', JPEG, false), 'image');
  assert.equal(classifyCoverAnswer('image/webp', WEBP, true), 'placeholder');
  assert.equal(classifyCoverAnswer('application/json', JSON_DOC, false), 'error-document');
  assert.equal(classifyCoverAnswer('text/xml; charset=utf-8', JSON_DOC, false), 'error-document');
  assert.equal(classifyCoverAnswer('application/octet-stream', JPEG, false), 'image', 'picture bytes are art whatever the type');
  assert.equal(isMissing('image'), false);
  assert.equal(isMissing('placeholder'), true);
  assert.equal(isMissing('error-document'), true);
  assert.equal(isMissing('not-image'), true);
});

test('an empty, tiny or non-image body is never art', () => {
  const EMPTY = Buffer.alloc(0);
  assert.equal(classifyCoverAnswer('application/octet-stream', EMPTY, false), 'not-image', 'the answer seen during a scan');
  assert.equal(classifyCoverAnswer('image/jpeg', EMPTY, false), 'not-image');
  assert.equal(classifyCoverAnswer(null, EMPTY, false), 'not-image');
  assert.equal(classifyCoverAnswer('image/jpeg', JPEG.subarray(0, MIN_ART_BYTES - 1), false), 'not-image', 'truncated to a few bytes');
  assert.equal(classifyCoverAnswer('image/jpeg', JPEG.subarray(0, MIN_ART_BYTES), false), 'image');
  assert.equal(classifyCoverAnswer('image/jpeg', sized([0x3c, 0x68, 0x74, 0x6d, 0x6c]), false), 'not-image', 'a JPEG that is not one');
  assert.equal(classifyCoverAnswer('image/png; charset=binary', sized([0]), false), 'not-image');
  assert.equal(classifyCoverAnswer('application/octet-stream', sized([0]), false), 'not-image', 'unknown bytes, untyped');
  assert.equal(classifyCoverAnswer('audio/mpeg', sized([0x49, 0x44, 0x33]), false), 'not-image');
});

test('every known signature is art; an image type with no signature to check is trusted', () => {
  assert.equal(sniffImage(JPEG), 'jpeg');
  assert.equal(sniffImage(PNG), 'png');
  assert.equal(sniffImage(GIF), 'gif');
  assert.equal(sniffImage(WEBP), 'webp');
  assert.equal(sniffImage(Buffer.from('RIFF\x10\x00\x00\x00WAVEfmt ')), null, 'RIFF alone is not WebP');
  assert.equal(sniffImage(Buffer.alloc(0)), null);
  for (const [type, body] of [['image/png', PNG], ['image/gif', GIF], ['image/webp', WEBP], ['image/jpg', JPEG]] as const) {
    assert.equal(looksLikeArt(type, body), true, type);
  }
  assert.equal(looksLikeArt('image/avif', sized([0, 0, 0, 0x1c])), true, 'a format with no signature here');
  assert.equal(looksLikeArt('image/svg+xml', sized([...Buffer.from('<svg ')])), true);
  assert.equal(looksLikeArt('image/avif', Buffer.alloc(MIN_ART_BYTES - 1)), false, 'still never tiny');
});

test('a missing answer is asked once more, and only once; art never', () => {
  assert.equal(shouldAskAgain('placeholder', 1), true);
  assert.equal(shouldAskAgain('error-document', 1), true);
  assert.equal(shouldAskAgain('placeholder', 2), false);
  assert.equal(shouldAskAgain('error-document', 2), false);
  assert.equal(shouldAskAgain('not-image', 1), true);
  assert.equal(shouldAskAgain('not-image', 2), false);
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
