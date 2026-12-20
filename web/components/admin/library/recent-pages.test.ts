import assert from 'node:assert/strict';
import test from 'node:test';
import { addedLabel, mergeRecentPages } from './recent-pages';
import type { RecentAlbumHead, RecentPage, Track } from './types';

const t = (id: string): Track => ({ id, title: id } as Track);
const head = (id: string, first: string, n: number): RecentAlbumHead => ({
  id, name: id, artist: null, year: null, addedAt: null, trackCount: n, firstTrackId: first,
});
const page = (albums: Array<[string, number]>, nextOffset: number | null = null): RecentPage => ({
  rows: albums.flatMap(([a, n]) => Array.from({ length: n }, (_, k) => t(`${a}-${k + 1}`))),
  albums: albums.map(([a, n]) => head(a, `${a}-1`, n)),
  nextOffset,
});

test('pages flatten in order, each album under its own header', () => {
  const { rows, albums } = mergeRecentPages([page([['a', 2], ['b', 3]], 2), page([['c', 1]])]);
  assert.deepEqual(rows.map(r => r.id), ['a-1', 'a-2', 'b-1', 'b-2', 'b-3', 'c-1']);
  assert.deepEqual(albums.map(a => [a.id, a.firstTrackId, a.trackCount]), [['a', 'a-1', 2], ['b', 'b-1', 3], ['c', 'c-1', 1]]);
});

test('an album a new import pushed onto the next page is kept once, where it first appeared', () => {
  const { rows, albums } = mergeRecentPages([page([['a', 2], ['b', 2]], 2), page([['b', 2], ['c', 1]])]);
  assert.deepEqual(albums.map(a => a.id), ['a', 'b', 'c']);
  assert.deepEqual(rows.map(r => r.id), ['a-1', 'a-2', 'b-1', 'b-2', 'c-1']);
});

test('a header whose rows are missing is dropped, and a short album counts what it holds', () => {
  const p: RecentPage = { rows: [t('a-1')], albums: [head('a', 'a-1', 3), head('z', 'z-1', 2)], nextOffset: null };
  const { rows, albums } = mergeRecentPages([p]);
  assert.deepEqual(rows.map(r => r.id), ['a-1']);
  assert.deepEqual(albums.map(a => [a.id, a.trackCount]), [['a', 1]]);
});

test('no pages yet: nothing', () => {
  assert.deepEqual(mergeRecentPages([]), { rows: [], albums: [] });
});

test('the added date reads as a day, and nothing when unknown', () => {
  // Keep the instant at local noon so the fixture represents Nov 29 in every
  // test timezone; addedLabel intentionally formats in the viewer's timezone.
  const localNoon = new Date(2026, 10, 29, 12).toISOString();
  assert.equal(addedLabel(localNoon), 'added 29 Nov 2026');
  assert.equal(addedLabel(null), '');
  assert.equal(addedLabel('not a date'), '');
});
