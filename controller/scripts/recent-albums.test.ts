// Pins music/recent-albums.ts, the page-by-album read behind the admin
// Tracks > All list: whole albums in Navidrome's newest-first order, one header
// per album, the next offset, and the legacy `limit` shape left alone.
// Run: npm test -- recent-albums

import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir } from './test-utils/temp-dir.js';
import {
  recentAlbumsQuery, recentAlbumsPage, RECENT_ALBUMS_PAGE, RECENT_ALBUMS_MAX,
  type ListedAlbum,
} from '../src/music/recent-albums.js';

// A stand-in Navidrome for the route and subsonic.ts: 25 albums newest first,
// album i holding i % 3 + 1 songs, answering getAlbumList2's size and offset.
// Every getAlbumList2 it is asked is kept, so a test can read the request.
const NAV_ALBUMS = Array.from({ length: 25 }, (_, i) => ({
  id: `nav${i}`, name: `Nav Album ${i}`, artist: `Nav Artist ${i}`, year: 1990 + i,
  created: `2026-10-${String(28 - i).padStart(2, '0')}T08:00:00Z`,
}));
const navSongs = (id: string) => Array.from({ length: Number(id.slice(3)) % 3 + 1 }, (_, k) => ({
  id: `${id}-s${k + 1}`, title: `Song ${k + 1}`, artist: 'Nav', album: id, albumId: id, duration: 200,
}));
const asked: URLSearchParams[] = [];
const navidrome = createServer((req, res) => {
  const u = new URL(req.url || '/', 'http://x');
  let body: Record<string, unknown> = {};
  if (u.pathname.endsWith('/getAlbumList2')) {
    asked.push(u.searchParams);
    const size = Number(u.searchParams.get('size') ?? 10);
    const offset = Number(u.searchParams.get('offset') ?? 0);
    body = { albumList2: { album: NAV_ALBUMS.slice(offset, offset + size) } };
  } else if (u.pathname.endsWith('/getAlbum')) {
    const id = u.searchParams.get('id') || '';
    body = { album: { id, song: navSongs(id) } };
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...body } }));
});
await new Promise<void>(r => navidrome.listen(0, '127.0.0.1', () => r()));

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-recent-albums-'));
process.env.NAVIDROME_URL = `http://127.0.0.1:${(navidrome.address() as AddressInfo).port}`;
process.env.NAVIDROME_USER = 'u';
process.env.NAVIDROME_PASS = 'p';
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const subsonic = await import('../src/music/subsonic.js');
const { router: djRouter } = await import('../src/routes/dj.js');
await settings.load();

const app = express();
app.use(djRouter);
const api = app.listen(0, '127.0.0.1');
await new Promise(r => api.once('listening', r));
const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
after(() => { api.close(); navidrome.close(); });
beforeEach(() => { asked.length = 0; });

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

test('GET /dj/recent?albums=N&offset=M answers whole albums under their headers, then the next offset', async () => {
  const res = await fetch(`${base}/dj/recent?albums=10&offset=10`);
  assert.equal(res.status, 200);
  const body = await res.json() as {
    results: Array<{ id: string }>;
    albums: Array<{ id: string; name: string; artist: string; year: number; addedAt: string; trackCount: number; firstTrackId: string }>;
    nextOffset: number | null;
  };
  assert.deepEqual([asked.length, asked[0]?.get('size'), asked[0]?.get('offset')], [1, '10', '10']);
  assert.deepEqual(body.albums.map(a => a.id), NAV_ALBUMS.slice(10, 20).map(a => a.id));
  assert.deepEqual(body.albums[0], {
    id: 'nav10', name: 'Nav Album 10', artist: 'Nav Artist 10', year: 2000,
    addedAt: '2026-10-18T08:00:00Z', trackCount: 2, firstTrackId: 'nav10-s1',
  });
  // Every album whole, in its own track order, right after its header's first row.
  assert.deepEqual(body.results.map(r => r.id), NAV_ALBUMS.slice(10, 20).flatMap(a => navSongs(a.id).map(s => s.id)));
  assert.equal(body.nextOffset, 20);

  const last = await (await fetch(`${base}/dj/recent?albums=10&offset=20`)).json() as { albums: unknown[]; nextOffset: number | null };
  assert.equal(last.albums.length, 5);
  assert.equal(last.nextOffset, null);
});

test('GET /dj/recent without albums answers the legacy song list, cut at limit, results alone', async () => {
  const res = await fetch(`${base}/dj/recent?limit=5`);
  assert.equal(res.status, 200);
  const body = await res.json() as { results: Array<{ id: string }> };
  assert.deepEqual(Object.keys(body), ['results']);
  assert.deepEqual(body.results.map(r => r.id), NAV_ALBUMS.slice(0, 5).flatMap(a => navSongs(a.id).map(s => s.id)).slice(0, 5));
  assert.deepEqual([asked.length, asked[0].get('size'), asked[0].has('offset')], [1, '5', false]);
});

test('getRecentlyAddedAlbums asks the music server for the page past the offset', async () => {
  assert.deepEqual((await subsonic.getRecentlyAddedAlbums({ size: 2, offset: 4 })).map((a: { id: string }) => a.id), ['nav4', 'nav5']);
  await subsonic.getRecentlyAddedAlbums({ size: 8 });
  assert.equal(asked.length, 2);
  assert.deepEqual([asked[0].get('type'), asked[0].get('size'), asked[0].get('offset')], ['newest', '2', '4']);
  // The existing callers (no offset) send the same request as before.
  assert.deepEqual([asked[1].get('size'), asked[1].has('offset')], ['8', false]);
});
