// Merged sets: routing by owner, the raw-id fallback owner, and album-list
// paging served from one snapshot instead of offset+size per child per page.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createComposite } from '../src/host/composite.js';
import { prefixedCodec, rawCodec } from '../src/host/ids.js';
import { loadPlugin } from '../src/host/loader.js';
import { wrapPlugin } from '../src/host/wrap.js';
import type { HostSource } from '../src/host/types.js';
import type { SourcePlugin } from '../src/sdk/types.js';

const here = dirname(fileURLToPath(import.meta.url));
const quiet = { info() {}, warn() {}, error() {} };

async function load(dir: string, builtin: boolean, config: Record<string, unknown> = {}): Promise<SourcePlugin> {
  const p = await loadPlugin(dir, builtin);
  assert.equal(p.error, undefined);
  return p.factory!({ config: config as Record<string, string>, fetch, log: quiet, dataDir: '/tmp' });
}

async function mock(): Promise<HostSource> {
  return wrapPlugin(await load(resolve(here, '../src/sources/mock'), true), { name: 'mock', label: 'Mock', codec: prefixedCodec('mock'), log: quiet });
}

async function good(raw = false): Promise<HostSource> {
  const plugin = await load(resolve(here, 'fixtures/plugins/good'), false, { greeting: 'g' });
  return wrapPlugin(plugin, { name: 'good', label: 'Good', codec: raw ? rawCodec() : prefixedCodec('good'), rawIds: raw, log: quiet });
}

test('ids route to their owner; unknown prefixes resolve to nothing', async () => {
  const c = createComposite([await mock(), await good()]);
  assert.equal((await c.song('good-s2'))?.title, 'Song 2');
  const m = (await c.randomSongs(1, {}))[0]!;
  assert.ok(await c.song(m.id));
  assert.equal(await c.song('px-123'), undefined);
  assert.equal(c.owns('px-123'), false);
});

test('sonic similarity routes to the id\'s owner, like similarSongs', async () => {
  const m = await mock();
  const g = await good();
  const c = createComposite([m, g]);
  assert.equal(c.capabilities.sonicSimilarity, true, 'the union: the mock has it');
  const seed = (await m.randomSongs(1, {}))[0]!;
  const viaSet = await c.sonicSimilar(seed.id, 4);
  assert.equal(viaSet.length, 4);
  assert.deepEqual(viaSet.map((s) => s.id), (await m.sonicSimilar(seed.id, 4)).map((s) => s.id));
  // The fixture's track belongs to a source without it: empty, not someone else's answer.
  assert.deepEqual(await c.sonicSimilar('good-s1', 4), []);
  assert.deepEqual(await c.sonicSimilar('px-123', 4), []);
});

test('a raw-id source owns whatever no prefixed source claims, and is asked last', async () => {
  const m = await mock();
  const c = createComposite([await good(true), m]);
  assert.equal((await c.song('s1'))?.title, 'Song 1', 'raw id resolves through the raw source');
  const mockSong = (await m.randomSongs(1, {}))[0]!;
  assert.equal((await c.song(mockSong.id))?.id, mockSong.id, 'a prefixed id is not swallowed by the raw source');
  await assert.rejects(async () => createComposite([await good(true), await good(true)]), /only one source/);
});

test('album-list paging returns every album exactly once, from one pass per child', async () => {
  const m = await mock();
  let calls = 0;
  const counted: HostSource = { ...m, albumList: async (...args) => (calls++, m.albumList(...args)) };
  const c = createComposite([counted, await good()]);
  const seen: string[] = [];
  for (let offset = 0; ; offset += 7) {
    const page = await c.albumList('alphabeticalByName', 7, offset);
    seen.push(...page.map((a) => a.id));
    if (page.length < 7) break;
  }
  assert.equal(seen.length, 29 + 1);
  assert.equal(new Set(seen).size, seen.length);
  assert.equal(calls, 1, 'the mock was walked once for the whole paged read');
});

test('scan status: any source scanning is scanning; sources that cannot tell are left out', async () => {
  const m = await mock();
  const scanning: HostSource = { ...m, scanStatus: async () => ({ scanning: true, count: 5 }) };
  assert.deepEqual(await createComposite([m, await good()]).scanStatus(), { scanning: false, count: 261 });
  assert.deepEqual(await createComposite([scanning, m]).scanStatus(), { scanning: true, count: 266 });
  const g1 = await good();
  const g2 = { ...(await good()), name: 'good2' };
  assert.equal(await createComposite([g1, g2]).scanStatus(), null);
});

test('scan status: a source with no song total leaves the merged total unknown, never 0', async () => {
  const m = await mock();
  // Jellyfin and Plex report whether they scan, not how many songs they hold.
  const noCount: HostSource = { ...m, name: 'nocount', scanStatus: async () => ({ scanning: false }) };
  assert.deepEqual(await createComposite([noCount, m]).scanStatus(), { scanning: false });
});

test('a child that fails a merged read shrinks the answer instead of failing it', async () => {
  const m = await mock();
  const broken: HostSource = { ...(await good()), search: async () => { throw new Error('backend down'); } };
  const hit = await createComposite([m, broken]).search('neon', { artistCount: 5, albumCount: 5, songCount: 5 });
  assert.ok(hit.songs.length > 0);
});

// The controller's library walk pages alphabeticalByName to the end and prunes
// whatever it did not see. A merged answer that quietly left out a dead source
// read as "that source's tracks were deleted".
test('an enumeration fails when a source is down; discovery lists still shrink', async () => {
  const m = await mock();
  let down = true;
  const g = await good();
  const flaky: HostSource = {
    ...g,
    albumList: async (...args) => {
      if (down) throw new Error('connection refused');
      return g.albumList(...args);
    },
  };
  const c = createComposite([m, flaky]);
  await assert.rejects(c.albumList('alphabeticalByName', 500, 0), /Good did not answer \(connection refused\), so the merged library cannot be listed in full/);
  const newest = await c.albumList('newest', 500, 0);
  assert.equal(newest.length, 29, 'a discovery list leaves the dead source out');
  // A failure is not cached: once the source answers again, the walk sees everything.
  down = false;
  assert.equal((await c.albumList('alphabeticalByName', 500, 0)).length, 29 + 1);
});

// #1827 review: the first song's owner took the playlist even when it could
// not hold one, so a list led by a music-folder track was refused outright.
test('a playlist goes to the first owner that can hold one', async () => {
  const m = await mock();
  const g = await good();
  assert.equal(g.capabilities.playlists, false);
  const c = createComposite([g, m]);
  const song = (await m.randomSongs(1, {}))[0]!;
  const pl = await c.createPlaylist('folder first', ['good-s1', song.id]);
  assert.match(pl.id, /^mock-pl-/);
  assert.deepEqual(pl.songs.map((s) => s.id), [song.id]);
  await c.deletePlaylist(pl.id);
  const g2 = { ...(await good()), name: 'good2' };
  await assert.rejects(createComposite([await good(), g2]).createPlaylist('none', ['good-s1']), /createPlaylist/);
});

test('stars and playlists go to the owner; ids a backend cannot hold are dropped', async () => {
  const m = await mock();
  const c = createComposite([m, await good()]);
  const song = (await m.randomSongs(1, {}))[0]!;
  await c.star([song.id, 'good-s1']);
  assert.ok((await c.starred()).has(song.id));
  const pl = await c.createPlaylist('mixed', [song.id, 'good-s1']);
  assert.match(pl.id, /^mock-pl-/);
  assert.deepEqual(pl.songs.map((s) => s.id), [song.id]);
  await c.unstar([song.id]);
  await c.deletePlaylist(pl.id);
});

// Dropping every id used to leave an empty playlist, or empty the one overwritten.
test('a playlist write whose every track is elsewhere is refused, and changes nothing', async () => {
  const m = await mock();
  const c = createComposite([m, await good()]);
  const song = (await m.randomSongs(1, {}))[0]!;
  const pl = await c.createPlaylist('kept', [song.id]);
  const before = (await c.playlists()).length;
  // The controller matches this sentence (music/subsonic.ts playlistRefusal).
  const refusal = /^Error: none of these tracks are in .+, so its playlist cannot hold them$/;
  await assert.rejects(c.overwritePlaylist(pl.id, 'kept', ['good-s1']), refusal);
  assert.deepEqual((await c.playlist(pl.id))!.songs.map((s) => s.id), [song.id]);
  await assert.rejects(c.createPlaylist('empty', ['good-s1']), refusal);
  assert.equal((await c.playlists()).length, before);
  // Asked for no songs is not the same as none landing: clearing one still works.
  assert.deepEqual((await c.overwritePlaylist(pl.id, 'kept', []))!.songs, []);
  await c.deletePlaylist(pl.id);
});

test('scan status: wrap passes a plugin’s missing song total through as absent', async () => {
  const plugin = await load(resolve(here, 'fixtures/plugins/good'), false, { greeting: 'g' });
  const wrapped = (scan: () => Promise<{ scanning: boolean; count?: number }>) =>
    wrapPlugin({ ...plugin, scanStatus: scan }, { name: 'good', label: 'Good', codec: prefixedCodec('good'), log: quiet }).scanStatus();
  assert.deepEqual(await wrapped(async () => ({ scanning: true })), { scanning: true });
  assert.deepEqual(await wrapped(async () => ({ scanning: false, count: 0 })), { scanning: false, count: 0 }, 'a real 0 stays 0');
  assert.deepEqual(await wrapped(async () => ({ scanning: false, count: 42.4 })), { scanning: false, count: 42 });
});

// A backend that answers at most 500 rows whatever it is asked, as Navidrome does.
function genreSource(name: string, n: number, counted = true): { src: HostSource; asked: number[] } {
  const asked: number[] = [];
  const all = Array.from({ length: n }, (_, i) => ({ id: `${name}-${i}` }));
  const src = {
    name, label: name, rawIds: false, capabilities: {}, owns: (id: string) => id.startsWith(`${name}-`),
    genres: async () => [{ value: 'Rock', songCount: counted ? n : 0, albumCount: 0 }],
    songsByGenre: async (_g: string, count: number, offset: number) => (asked.push(count), all.slice(offset, offset + Math.min(count, 500))),
  } as unknown as HostSource;
  return { src, asked };
}

test('a deep page of a merged genre has songs, and paging reaches each one once', async () => {
  const a = genreSource('aa', 3000);
  const b = genreSource('bb', 200);
  const c = createComposite([a.src, b.src]);
  assert.equal((await c.songsByGenre('rock', 20, 2500)).length, 20);
  assert.ok(Math.max(...a.asked) <= 20, `asked one source for ${Math.max(...a.asked)} songs to answer 20`);
  const seen: string[] = [];
  for (let offset = 0; ; offset += 130) {
    const page = await c.songsByGenre('Rock', 130, offset);
    seen.push(...page.map((s) => s.id));
    if (page.length < 130) break;
  }
  assert.equal(seen.length, 3200);
  assert.equal(new Set(seen).size, 3200);
  // A source that does not count its genres still leaves the page full.
  const u = createComposite([a.src, genreSource('bb', 200, false).src]);
  assert.equal((await u.songsByGenre('Rock', 20, 2000)).length, 20);
});

test('a source slow to count its genres does not hold up a deep page', async () => {
  const slow = genreSource('bb', 200);
  (slow.src as any).genres = () => new Promise((ok) => setTimeout(() => ok([]), 8000).unref());
  const started = Date.now();
  const page = await createComposite([genreSource('aa', 3000).src, slow.src]).songsByGenre('Rock', 20, 1000);
  assert.equal(page.length, 20);
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started}ms`);
});

test('a short discovery list does not read the whole of every library', async () => {
  const m = await mock();
  const asked: number[] = [];
  const counted: HostSource = { ...m, albumList: async (t, size, offset) => (asked.push(size), m.albumList(t, size, offset)) };
  const c = createComposite([counted, await good()]);
  const page = await c.albumList('newest', 8, 4);
  assert.deepEqual(asked, [12]);
  const whole = await c.albumList('newest', 500, 0);
  assert.deepEqual(page.map((a) => a.id), whole.slice(4, 12).map((a) => a.id));
});
