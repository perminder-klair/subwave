import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lyricFollowOffset, presentationHeight } from '../components/skins/sxntax/lyrics/presentationGeometry';

test('follow anchor centers an ordinary line two-thirds up the inner viewport', () => {
  assert.equal(lyricFollowOffset(600, 120), 140);
  assert.equal(lyricFollowOffset(600, 120) + 60, 200);
});

test('wrapped lines remain inside a short viewport and oversized lines start at its top', () => {
  assert.equal(lyricFollowOffset(300, 240), 0);
  assert.equal(lyricFollowOffset(300, 360), 0);
  assert.equal(lyricFollowOffset(0, 100), 0);
});

test('one reversible progress value supplies both extent endpoints', () => {
  assert.equal(presentationHeight(260, 610, 0), 260);
  assert.equal(presentationHeight(260, 610, 1), 610);
  assert.equal(presentationHeight(260, 610, .5), 435);
  assert.equal(presentationHeight(260, 610, -.2), 260);
  assert.equal(presentationHeight(260, 610, 1.2), 610);
});

test('height interpolation handles contraction using the same progress', () => {
  assert.equal(presentationHeight(650, 400, .5), 525);
  assert.equal(presentationHeight(650, 400, 1), 400);
});
