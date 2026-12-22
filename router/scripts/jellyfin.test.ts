// The Jellyfin source against a stand-in server: how many requests an op
// costs and what it asks for.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlugin } from '../src/host/loader.js';
import type { SourcePlugin } from '../src/sdk/types.js';

const here = dirname(fileURLToPath(import.meta.url));
const quiet = { info() {}, warn() {}, error() {} };

async function against(answer: (u: URL) => unknown): Promise<{ jf: SourcePlugin; seen: URL[]; close(): void }> {
  const seen: URL[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    if (u.pathname !== '/Users') seen.push(u);
    const body = u.pathname === '/Users' ? [{ Id: 'u1', Name: 'admin' }] : answer(u);
    res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const loaded = await loadPlugin(resolve(here, '../src/sources/jellyfin'), true);
  const jf = await loaded.factory!({ config: { url, apiKey: 'k' }, fetch, log: quiet, dataDir: '/tmp' });
  return { jf, seen, close: () => (server.closeAllConnections(), server.close()) };
}
const items = (Items: unknown[]) => ({ Items, TotalRecordCount: Items.length });

test('top songs are the named artist’s, not the first partial match’s', async () => {
  const { jf, close } = await against((u) => {
    if (u.searchParams.get('IncludeItemTypes') === 'MusicArtist') {
      const all = [{ Id: 'wrong', Name: 'Airbourne' }, { Id: 'right', Name: 'Air' }];
      return items(all.slice(0, Number(u.searchParams.get('Limit'))));
    }
    return items([{ Id: `song-of-${u.searchParams.get('ArtistIds')}`, Name: 'S', Type: 'Audio' }]);
  });
  try {
    assert.deepEqual((await jf.topSongs!('Air', 5)).map((s) => s.id), ['song-of-right']);
    assert.deepEqual(await jf.topSongs!('Nobody', 5), []);
  } finally {
    close();
  }
});

test('an era is asked of Jellyfin, not picked out of a random handful', async () => {
  const { jf, seen, close } = await against(() => items([{ Id: 's', Name: 'S', Type: 'Audio', ProductionYear: 1971 }]));
  try {
    assert.equal((await jf.randomSongs(5, { fromYear: 1970, toYear: 1972 })).length, 1);
    assert.equal(seen[0]!.searchParams.get('Years'), '1970,1971,1972');
  } finally {
    close();
  }
});

test('a search asks only for the kinds of thing it was asked for', async () => {
  const { jf, seen, close } = await against(() => items([]));
  try {
    await jf.search('x', { artistCount: 1, albumCount: 0, songCount: 0 });
    assert.deepEqual(seen.map((u) => u.searchParams.get('IncludeItemTypes')), ['MusicArtist']);
  } finally {
    close();
  }
});

test('listing playlists does not read every playlist', async () => {
  const { jf, seen, close } = await against((u) =>
    u.pathname === '/Items'
      ? items(Array.from({ length: 20 }, (_, i) => ({ Id: `p${i}`, Name: `P${i}`, Type: 'Playlist', ChildCount: 7, RunTimeTicks: 600_000_000 })))
      : items([]));
  try {
    const all = await jf.playlists!();
    assert.equal(all.length, 20);
    assert.equal(seen.length, 1, `${seen.length} requests`);
    assert.deepEqual([(all[0] as any).songCount, (all[0] as any).duration], [7, 60]);
  } finally {
    close();
  }
});
