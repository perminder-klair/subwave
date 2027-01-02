// The library walk asks for a few albums at once (subsonic.ts readAhead) and stores
// songs by the batch. What it yields, and what a failed walk leaves, stay those of
// the one-album-at-a-time walk.
//
// Run: npm test -- library-walk-ahead

import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from '../src/config.js';
import { claimLibraryCreation } from '../src/music/library-db/creator.js';
import * as db from '../src/music/library-db.js';
import { iterateAllSongs, WALK_READ_AHEAD } from '../src/music/subsonic.js';
import { walkNavidrome } from '../src/music/tag-library/flags.js';
import { readAhead } from '../src/util/async-pool.js';

Object.assign(config.navidrome, { url: 'http://navidrome.test', user: 'u', password: 'p' });
const ALBUMS = Array.from({ length: 30 }, (_, i) => ({ id: `al${i}`, name: `Album ${i}`, artist: `Artist ${i}` }));
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
let failing: string | null = null;
let live = 0;
let peak = 0;

globalThis.fetch = (async (input: unknown) => {
  const url = new URL(String(input));
  const answer = (body: object, status = 'ok') =>
    new Response(JSON.stringify({ 'subsonic-response': { status, ...body } }), { headers: { 'content-type': 'application/json' } });
  if (url.pathname.includes('getAlbumList2')) return answer({ albumList2: { album: ALBUMS } });
  if (!url.pathname.includes('getAlbum')) return answer({ error: { code: 0, message: 'not here' } }, 'failed');
  const album = ALBUMS.find(a => a.id === url.searchParams.get('id'))!;
  live += 1;
  peak = Math.max(peak, live);
  // Later albums answer first.
  await wait(8 - Number(album.id.slice(2)) % 8);
  live -= 1;
  if (album.id === failing) return answer({ error: { code: 70, message: 'gone' } }, 'failed');
  return answer({ album: { ...album, song: [0, 1, 2].map(n => ({ id: `${album.id}-${n}`, title: `T${n}`, artist: album.artist, album: album.name, size: 10 })) } });
}) as typeof fetch;

const ORDER = ALBUMS.flatMap(a => [0, 1, 2].map(n => `${a.id}-${n}`));
async function walk(opts: Parameters<typeof iterateAllSongs>[0]) {
  const seen: string[] = [];
  let error: Error | null = null;
  peak = 0;
  try { for await (const s of iterateAllSongs(opts)) seen.push(s.id); } catch (err) { error = err as Error; }
  return { seen, error, peak };
}

test('songs come out in album order, and only a walk that asks reads ahead', async () => {
  failing = null;
  const one = await walk({ requireComplete: true });
  const ahead = await walk({ requireComplete: true, readAhead: WALK_READ_AHEAD });
  assert.deepEqual(one.seen, ORDER);
  assert.deepEqual(ahead.seen, ORDER);
  assert.equal(one.peak, 1);
  assert.equal(ahead.peak, WALK_READ_AHEAD);
});

test('a failed album ends a complete walk at its own place, and is skipped by a best-effort one', async () => {
  failing = 'al9';
  const complete = await walk({ requireComplete: true, readAhead: WALK_READ_AHEAD });
  assert.match(complete.error?.message ?? '', /album al9 could not be read/);
  assert.deepEqual(complete.seen, ORDER.slice(0, 27));
  const loose = await walk({ readAhead: WALK_READ_AHEAD });
  assert.equal(loose.error, null);
  assert.deepEqual(loose.seen, ORDER.filter(id => !id.startsWith('al9-')));
});

test('a walk that fails part-way keeps the songs it read, and a whole one stores them all', async () => {
  claimLibraryCreation('test: library-walk-ahead');
  await db.open({ embeddingDim: 3 });
  failing = 'al9';
  await assert.rejects(walkNavidrome(), /album al9/);
  assert.equal(db.trackCount(), 27);
  failing = null;
  const { walked, liveIds } = await walkNavidrome();
  assert.equal(walked, 90);
  assert.deepEqual([...liveIds], ORDER);
  assert.equal(db.trackCount(), 90);
  db.close();
});

test('readAhead: a failure behind the one being read is not an unhandled rejection', async () => {
  const seen: number[] = [];
  await assert.rejects(async () => {
    for await (const n of readAhead([1, 2, 3, 4], 3, async (x) => { if (x > 1) throw new Error(`no ${x}`); await wait(5); return x; })) seen.push(n);
  }, /no 2/);
  assert.deepEqual(seen, [1]);
});
