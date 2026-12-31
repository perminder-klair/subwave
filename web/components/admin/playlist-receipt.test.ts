import assert from 'node:assert/strict';
import test from 'node:test';
import { landedCount, leftOut } from './playlist-receipt';

test('a full save says nothing extra, and an older controller reads as one', () => {
  assert.equal(leftOut({ added: 3, skipped: 0 }), null);
  assert.equal(leftOut({ added: 3 }), null);
  assert.equal(leftOut(null), null);
  assert.equal(landedCount({}, 3), 3);
});

test('songs that did not land are counted out and said', () => {
  assert.equal(landedCount({ added: 0, skipped: 2 }, 2), 0, 'none landed is 0, never the number sent');
  assert.match(leftOut({ added: 1, skipped: 1 })!, /^1 track left out/);
  assert.match(leftOut({ added: 1, skipped: 4 })!, /^4 tracks left out/);
});
