// The Listeners card's sums (dash/listeners.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { byCountry, byDevice, byMount, longestSeconds, stayShare } from './listeners';
import type { ListenerConnection } from '../../../lib/clientLabel';

const row = (extra: Partial<ListenerConnection>): ListenerConnection => ({
  ip: '1.2.3.4', mount: '/stream.mp3', userAgent: '', connectedSeconds: 60, ...extra,
});
const rows = [
  row({ country: 'GB', userAgent: 'Mozilla/5.0 (iPhone) Safari', connectedSeconds: 3600 }),
  row({ country: 'GB', userAgent: 'Sonos/1', mount: '/stream.opus', connectedSeconds: 30 }),
  row({ country: 'IN', userAgent: 'Mozilla/5.0 (iPhone) Safari' }),
  row({ userAgent: 'weird-radio' }),
];

test('the room is counted most first, the unknown last', () => {
  assert.deepEqual(byCountry(rows).map(p => [p.key, p.count]), [['GB', 2], ['IN', 1], ['—', 1]]);
  assert.deepEqual(byDevice(rows).map(p => [p.key, p.count]), [['iPhone', 2], ['Other', 1], ['Sonos', 1]]);
  assert.deepEqual(byMount(rows).map(p => [p.key, p.count]), [['/stream.mp3', 3], ['/stream.opus', 1]]);
  assert.equal(byCountry(rows)[0]!.share, 0.5);
  assert.deepEqual(byCountry([]), []);
});

test('the unknown stays last even when it is the largest part', () => {
  const many = [row({}), row({}), row({ country: 'GR' })];
  assert.deepEqual(byCountry(many).map(p => p.key), ['GR', '—']);
});

test('a stay is drawn against the longest, and never vanishes', () => {
  assert.equal(longestSeconds(rows), 3600);
  assert.equal(longestSeconds([]), 0);
  assert.equal(stayShare(3600, 3600), 1);
  assert.equal(stayShare(1800, 3600), 0.5);
  assert.equal(stayShare(1, 3600), 0.03);
  assert.equal(stayShare(0, 3600), 0);
  assert.equal(stayShare(60, 0), 0);
});
