// A heart press reaches every cached Track list (queries.ts applyLikeChange):
// the admin listings carry inline like fields, which outrank the shared index,
// so a row left on its snapshot showed the old heart until a refresh.
import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { applyLikeChange, libraryKeys } from './queries';
import type { Track } from './types';

const row = (id: string, extra: Partial<Track> = {}) => ({ id, title: id, ...extra }) as Track;

function seeded() {
  const qc = new QueryClient();
  const browse = libraryKeys.browse({} as never);
  qc.setQueryData(browse, { rows: [row('a', { likeCount: 0, likedByOperator: false }), row('b')], total: 2 });
  qc.setQueryData(libraryKeys.album('al'), { rows: [row('a', { likeCount: 0, likedByOperator: false })], total: 1 });
  qc.setQueryData(libraryKeys.search('x', 'text' as never), {
    pages: [{ rows: [row('a', { likeCount: 0, likedByOperator: false })], nextCursor: null }], pageParams: [null],
  });
  qc.setQueryData(libraryKeys.liked('recent' as never, 0), { rows: [row('a', { likeCount: 1, likedByOperator: false })], total: 1 });
  return { qc, browse };
}
const rowsOf = (qc: QueryClient, key: readonly unknown[]) => (qc.getQueryData(key) as { rows: Track[] }).rows;

test('a heart lights at once on every list that carries inline likes', () => {
  const { qc, browse } = seeded();
  applyLikeChange(qc, 'a', { count: 2, operator: true });
  const a = rowsOf(qc, browse).find(r => r.id === 'a')!;
  assert.equal(a.likedByOperator, true);
  assert.equal(a.likeCount, 2);
  assert.equal(rowsOf(qc, libraryKeys.album('al'))[0]!.likedByOperator, true, 'album page');
  const search = qc.getQueryData(libraryKeys.search('x', 'text' as never)) as { pages: Array<{ rows: Track[] }> };
  assert.equal(search.pages[0]!.rows[0]!.likedByOperator, true, 'paged search');
  assert.equal(rowsOf(qc, libraryKeys.liked('recent' as never, 0))[0]!.likeCount, 2, 'Liked');
});

test('a row without inline likes is left on the index', () => {
  const { qc, browse } = seeded();
  applyLikeChange(qc, 'b', { count: 1, operator: true });
  const b = rowsOf(qc, browse).find(r => r.id === 'b')!;
  assert.equal(b.likeCount, undefined);
  assert.equal(b.likedByOperator, undefined);
});

test('the last heart removed: unlit everywhere, gone from Liked', () => {
  const { qc, browse } = seeded();
  applyLikeChange(qc, 'a', { count: 2, operator: true });
  applyLikeChange(qc, 'a', null);
  const a = rowsOf(qc, browse).find(r => r.id === 'a')!;
  assert.equal(a.likedByOperator, false);
  assert.equal(a.likeCount, 0);
  assert.deepEqual(rowsOf(qc, libraryKeys.liked('recent' as never, 0)), []);
});
