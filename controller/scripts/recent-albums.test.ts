// Pins music/recent-albums.ts, the page-by-album read behind the admin
// Tracks > All list: whole albums in Navidrome's newest-first order, one header
// per album, the next offset, and the legacy `limit` shape left alone.
// Run: npm test -- recent-albums

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  recentAlbumsQuery, recentAlbumsPage, RECENT_ALBUMS_PAGE, RECENT_ALBUMS_MAX,
  type ListedAlbum,
} from '../src/music/recent-albums.js';

type Song = { id: string; title: string };

// A fake server: `count` albums, newest first; album i holds i % 4 + 1 songs.
function server(count: number, opts: { failing?: string[]; empty?: string[] } = {}) {
  const albums: ListedAlbum[] = Array.from({ length: count }, (_, i) => ({
    id: `al${i}`, name: `Album ${i}`, artist: `Artist ${i}`, year: 2000 + i,
    created: `2026-11-${String(30 - (i % 28)).padStart(2, '0')}T10:00:00Z`,
  }));
  const calls: Array<[number, number]> = [];
  return {
    calls,
    deps: {
      listAlbums: async (size: number, offset: number) => {
        calls.push([size, offset]);
        return albums.slice(offset, offset + size);
      },
      albumSongs: async (id: string): Promise<Song[]> => {
        if (opts.failing?.includes(id)) throw new Error('navidrome 500');
        if (opts.empty?.includes(id)) return [];
        const n = Number(id.slice(2)) % 4 + 1;
        return Array.from({ length: n }, (_, k) => ({ id: `${id}-t${k + 1}`, title: `Track ${k + 1}` }));
      },
      mapAlbums: async <T>(list: ListedAlbum[], fn: (a: ListedAlbum) => Promise<T>) => Promise.all(list.map(fn)),
      toRow: (s: Song) => ({ id: s.id, title: s.title }),
    },
  };
}

test('no albums param keeps the legacy limit shape', () => {
  assert.equal(recentAlbumsQuery({}), null);
  assert.equal(recentAlbumsQuery({ limit: '50' }), null);
  assert.equal(recentAlbumsQuery(undefined), null);
});

test('albums and offset are clamped, junk falls back to the defaults', () => {
  assert.deepEqual(recentAlbumsQuery({ albums: '20', offset: '40' }), { size: 20, offset: 40 });
  assert.deepEqual(recentAlbumsQuery({ albums: '' }), { size: RECENT_ALBUMS_PAGE, offset: 0 });
  assert.deepEqual(recentAlbumsQuery({ albums: 'x', offset: '-3' }), { size: RECENT_ALBUMS_PAGE, offset: 0 });
  assert.deepEqual(recentAlbumsQuery({ albums: '999' }), { size: RECENT_ALBUMS_MAX, offset: 0 });
  assert.deepEqual(recentAlbumsQuery({ albums: '0' }), { size: 1, offset: 0 });
});

test('a page is whole albums, in order, each under its own header', async () => {
  const { deps, calls } = server(30);
  const page = await recentAlbumsPage({ size: 20, offset: 0 }, deps);
  assert.deepEqual(calls, [[20, 0]]);
  assert.equal(page.albums.length, 20);
  // Every album complete, never cut inside one.
  assert.equal(page.rows.length, page.albums.reduce((n, a) => n + a.trackCount, 0));
  let at = 0;
  for (const a of page.albums) {
    assert.equal(page.rows[at].id, a.firstTrackId);
    assert.ok(page.rows.slice(at, at + a.trackCount).every(r => r.id.startsWith(`${a.id}-`)));
    at += a.trackCount;
  }
  assert.deepEqual(page.albums[3], {
    id: 'al3', name: 'Album 3', artist: 'Artist 3', year: 2003,
    addedAt: '2026-11-27T10:00:00Z', trackCount: 4, firstTrackId: 'al3-t1',
  });
  assert.equal(page.nextOffset, 20);
});

test('the last page says there is nothing older', async () => {
  const { deps, calls } = server(30);
  const page = await recentAlbumsPage({ size: 20, offset: 20 }, deps);
  assert.deepEqual(calls, [[20, 20]]);
  assert.equal(page.albums.length, 10);
  assert.equal(page.albums[0].id, 'al20');
  assert.equal(page.nextOffset, null);
});

test('an album that fails or lists nothing is left out without moving the next offset', async () => {
  const { deps } = server(5, { failing: ['al1'], empty: ['al2'] });
  const page = await recentAlbumsPage({ size: 5, offset: 0 }, deps);
  assert.deepEqual(page.albums.map(a => a.id), ['al0', 'al3', 'al4']);
  assert.ok(!page.rows.some(r => r.id.startsWith('al1-') || r.id.startsWith('al2-')));
  assert.equal(page.nextOffset, 5);
});

test('a header with no date or year from the server reads null, not a guess', async () => {
  const page = await recentAlbumsPage({ size: 5, offset: 0 }, {
    listAlbums: async () => [{ id: 'x', name: 'X' }],
    albumSongs: async () => [{ id: 'x1', title: 'One' }],
    mapAlbums: async (list, fn) => Promise.all(list.map(fn)),
    toRow: (s: Song) => s,
  });
  assert.deepEqual(page.albums, [{ id: 'x', name: 'X', artist: null, year: null, addedAt: null, trackCount: 1, firstTrackId: 'x1' }]);
  assert.equal(page.nextOffset, null);
});

test('GET /dj/recent answers the album page when asked, the legacy song list otherwise', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(here, '..', 'src', 'routes', 'dj.ts'), 'utf8');
  const route = src.slice(src.indexOf("router.get('/dj/recent'"), src.indexOf("router.post('/dj/queue-track'"));
  assert.match(route, /const paged = recentAlbumsQuery\(req\.query as Record<string, unknown>\);\n\s+if \(paged\) \{/);
  assert.match(route, /listAlbums: \(size, offset\) => subsonic\.getRecentlyAddedAlbums\(\{ size, offset \}\)/);
  assert.match(route, /res\.json\(\{ results: page\.rows, albums: page\.albums, nextOffset: page\.nextOffset \}\);\n\s+\} catch/);
  // The legacy branch still answers `results` alone.
  assert.match(route, /const results = songLists\.flat\(\)\.slice\(0, limit\)\.map\(toAdminRow\);\n\s+res\.json\(\{ results \}\);/);
});

test('getRecentlyAddedAlbums asks the music server for the page past the offset', async () => {
  const asked: URLSearchParams[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://x');
    if (u.pathname.endsWith('/getAlbumList2')) asked.push(u.searchParams);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', albumList2: { album: [{ id: 'a' }] } } }));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  try {
    process.env.NAVIDROME_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.NAVIDROME_USER = 'u';
    process.env.NAVIDROME_PASS = 'p';
    const subsonic = await import('../src/music/subsonic.js');
    assert.deepEqual(await subsonic.getRecentlyAddedAlbums({ size: 20, offset: 40 }), [{ id: 'a' }]);
    await subsonic.getRecentlyAddedAlbums({ size: 8 });
    assert.equal(asked.length, 2);
    assert.deepEqual([asked[0].get('type'), asked[0].get('size'), asked[0].get('offset')], ['newest', '20', '40']);
    // The existing callers (no offset) send the same request as before.
    assert.deepEqual([asked[1].get('size'), asked[1].has('offset')], ['8', false]);
  } finally {
    server.close();
  }
});
