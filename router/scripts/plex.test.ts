// The Plex source against a stand-in server. A read that does not come back
// as JSON is not Plex talking — typically an SSO or proxy login page that
// fetch reached by following a redirect. It used to read as an empty
// container, so a misconfigured server looked healthy with 0 songs and a
// library walk could end early as if complete (#1827 review). Writes may
// still answer with nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlugin } from '../src/host/loader.js';
import type { SourcePlugin } from '../src/sdk/types.js';

const here = dirname(fileURLToPath(import.meta.url));
const quiet = { info() {}, warn() {}, error() {} };

async function plexAgainst(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ plex: SourcePlugin; seen: string[]; close(): void }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url!.split('?')[0]}`);
    handler(req, res);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const loaded = await loadPlugin(resolve(here, '../src/sources/plex'), true);
  assert.equal(loaded.error, undefined);
  const plex = await loaded.factory!({ config: { url, token: 'x', section: '1' }, fetch, log: quiet, dataDir: '/tmp' });
  return { plex, seen, close: () => (server.closeAllConnections(), server.close()) };
}

test('a login page in place of Plex is an error, not an empty library', async () => {
  const { plex, close } = await plexAgainst((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>Please sign in</body></html>');
  });
  try {
    await assert.rejects(plex.stats!(), /did not answer JSON \(text\/html\)/);
    await assert.rejects(plex.albumList('alphabeticalByName', 50, 0), /did not answer JSON/);
  } finally {
    close();
  }
});

test('a write that answers nothing is still fine', async () => {
  const { plex, seen, close } = await plexAgainst((_req, res) => {
    res.writeHead(200);
    res.end();
  });
  try {
    await plex.scrobble!('42', { submission: true });
    assert.deepEqual(seen, ['GET /:/scrobble']);
  } finally {
    close();
  }
});

// A stand-in library: section 1 holds album al1; `t-other` is a track from
// another section, which the album listing never mentions.
const TRACKS: Record<string, object> = {
  t1: { ratingKey: 't1', type: 'track', title: 'One', parentRatingKey: 'al1' },
  'other': { ratingKey: 'other', type: 'track', title: 'Elsewhere', parentRatingKey: 'al-elsewhere' },
};
function library(genres: { list: string[] } = { list: ['Rock'] }) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url!, 'http://x');
    let mc: object = {};
    if (u.pathname.endsWith('/genre')) mc = { Directory: genres.list.map((title, i) => ({ key: String(i), title })) };
    else if (u.pathname === '/library/sections/1/all') mc = u.searchParams.get('type') === '9' ? { Metadata: [{ ratingKey: 'al1', type: 'album', Genre: [{ tag: 'Rock' }] }] } : { Metadata: [TRACKS.t1] };
    else if (u.pathname === '/playlists') mc = { Metadata: Array.from({ length: 10 }, (_, i) => ({ ratingKey: `p${i}`, type: 'playlist', title: `P${i}`, leafCount: 4, duration: 90_000 })) };
    else if (u.pathname.startsWith('/playlists/')) mc = { Metadata: [TRACKS.other] };
    else if (u.pathname.startsWith('/library/metadata/')) mc = { Metadata: [TRACKS[u.pathname.split('/').pop()!]] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ MediaContainer: mc }));
  };
}
const albumListings = (seen: string[]) => seen.filter((s) => s === 'GET /library/sections/1/all').length;

test('a track from another section does not re-list the whole library each time', async () => {
  const { plex, seen, close } = await plexAgainst(library());
  try {
    assert.deepEqual((await plex.song('t1'))?.genres, ['Rock']);
    for (let i = 0; i < 10; i++) await plex.song('other');
    await Promise.all(Array.from({ length: 10 }, () => plex.song('other')));
    assert.ok(albumListings(seen) <= 2, `${albumListings(seen)} full album listings`);
  } finally {
    close();
  }
});

test('listing playlists does not read every playlist', async () => {
  const { plex, seen, close } = await plexAgainst(library());
  try {
    const all = await plex.playlists!();
    assert.equal(all.length, 10);
    assert.deepEqual([(all[0] as any).songCount, (all[0] as any).duration], [4, 90]);
    assert.deepEqual(seen, ['GET /playlists']);
  } finally {
    close();
  }
});

test('a genre added in Plex shows up without restarting the router', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const genres = { list: ['Rock'] };
  const { plex, close } = await plexAgainst(library(genres));
  try {
    assert.equal((await plex.genres()).length, 1);
    genres.list = ['Rock', 'Jazz'];
    t.mock.timers.tick(11 * 60_000);
    // Served from the old list while the new one is read.
    await plex.genres();
    for (let i = 0; i < 40 && (await plex.genres()).length < 2; i++) await new Promise((ok) => setTimeout(ok, 10));
    assert.equal((await plex.genres()).length, 2);
  } finally {
    close();
  }
});

test('songs keep coming, with their genres, while the album listing is down', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let down = false;
  const up = library();
  const { plex, seen, close } = await plexAgainst((req, res) => {
    if (down && req.url!.startsWith('/library/sections/1/all')) return void res.writeHead(500).end();
    up(req, res);
  });
  try {
    await plex.song('t1');
    down = true;
    t.mock.timers.tick(11 * 60_000);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual((await plex.song('t1'))?.genres, ['Rock']);
      await new Promise((ok) => setTimeout(ok, 20));
    }
    assert.equal(albumListings(seen), 2, 'a failed refresh is not repeated on every read');
  } finally {
    close();
  }
});
