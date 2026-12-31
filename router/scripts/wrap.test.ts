// The enforcement layer (host/wrap.ts): full album pages, and one shared
// favourites read. The library walk below pages the way the controller does
// (controller/src/music/subsonic.ts iterateAllSongs): a page shorter than it
// asked for is the end of the library, and what it did not see is pruned.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prefixedCodec } from '../src/host/ids.js';
import { wrapPlugin } from '../src/host/wrap.js';
import type { HostSource } from '../src/host/types.js';
import type { Album, SourcePlugin } from '../src/sdk/types.js';

const quiet = { info() {}, warn() {}, error() {} };

const base: SourcePlugin = {
  song: async (id) => ({ id, title: id }),
  album: async () => undefined,
  artist: async () => undefined,
  genres: async () => [],
  albumList: async () => [],
  songsByGenre: async () => [],
  randomSongs: async () => [],
  search: async () => ({ artists: [], albums: [], songs: [] }),
  stream: async () => undefined,
  coverArt: async () => undefined,
};
const wrap = (over: Partial<SourcePlugin>, opTimeoutMs?: number): HostSource =>
  wrapPlugin({ ...base, ...over }, { name: 'fake', label: 'Fake', codec: prefixedCodec('fake'), log: quiet, opTimeoutMs });

const library = (n: number, badAt: number[] = []): Album[] =>
  Array.from({ length: n }, (_, i) => ({ id: badAt.includes(i) ? 'x'.repeat(100) + i : `a${i}`, name: `Album ${i}` }));

async function walk(src: HostSource): Promise<string[]> {
  const seen: string[] = [];
  for (let offset = 0, calls = 0; calls < 100; calls++) {
    const page = await src.albumList('alphabeticalByName', 500, offset);
    seen.push(...page.map((a) => a.id));
    if (page.length < 500) return seen;
    offset += page.length;
  }
  throw new Error('the walk never ended');
}

test('an album whose id cannot be published does not end the library walk early', async () => {
  const all = library(1200, [3, 700]);
  const seen = await walk(wrap({ albumList: async (_t, size, offset) => all.slice(offset, offset + size) }));
  assert.equal(new Set(seen).size, 1198);
});

test('a backend that caps its page size is still walked to the end', async () => {
  const all = library(1200);
  const seen = await walk(wrap({ albumList: async (_t, size, offset) => all.slice(offset, offset + Math.min(size, 200)) }));
  assert.equal(new Set(seen).size, 1200);
});

test('an album listed more than once across a page edge does not end the walk early', async () => {
  const all = library(2000);
  all[499] = all[500] = all[498]!;
  const seen = await walk(wrap({ albumList: async (_t, size, offset) => all.slice(offset, offset + size) }));
  assert.equal(new Set(seen).size, 1998);
});

test('a long run of unusable ids is walked past, and no page is over its size', async () => {
  const all = library(2000, Array.from({ length: 700 }, (_, i) => 499 + i));
  const src = wrap({ albumList: async (_t, size, offset) => all.slice(offset, offset + size) });
  assert.equal((await src.albumList('alphabeticalByName', 500, 0)).length, 500);
  assert.equal(new Set(await walk(src)).size, 1300);
});

test('a plugin that ignores the offset does not loop, and a full page costs one call', async () => {
  let calls = 0;
  const stuck = wrap({ albumList: async () => (calls++, library(3)) });
  assert.equal((await stuck.albumList('alphabeticalByName', 500, 0)).length, 3);
  assert.ok(calls <= 2, `${calls} calls`);
  calls = 0;
  const all = library(50);
  const full = wrap({ albumList: async (_t, size, offset) => (calls++, all.slice(offset, offset + size)) });
  assert.equal((await full.albumList('newest', 10, 0)).length, 10);
  assert.equal(calls, 1);
});

test('concurrent readers share one favourites read', async () => {
  let calls = 0;
  const src = wrap({
    starred: async () => {
      calls++;
      await new Promise((ok) => setTimeout(ok, 20));
      return { s1: '2024-01-01T00:00:00Z' };
    },
  });
  const maps = await Promise.all(Array.from({ length: 10 }, () => src.starred()));
  assert.ok(maps.every((m) => m.has('fake-s1')));
  assert.equal(calls, 1);
});

test('a favourites read that began before a star is not kept after it', async () => {
  const stars = new Set<string>();
  const src = wrap({
    starred: async () => {
      const seen = [...stars];
      await new Promise((ok) => setTimeout(ok, 40));
      return new Map(seen.map((id) => [id, '2024-01-01T00:00:00Z']));
    },
    star: async (ids) => {
      await new Promise((ok) => setTimeout(ok, 10));
      ids.forEach((id) => stars.add(id));
    },
  });
  const early = src.starred();
  await src.star(['fake-s1']);
  await early;
  assert.ok((await src.starred()).has('fake-s1'));
});

test('a failed favourites read is not repeated for every request behind it', async () => {
  let calls = 0;
  const src = wrap({ starred: async () => { calls++; throw new Error('favourites down'); } });
  await assert.rejects(src.starred(), /favourites down/);
  await assert.rejects(src.starred(), /favourites down/);
  assert.equal(calls, 1);
});

test('listing the favourites tries again after a failed read', async () => {
  let calls = 0;
  const src = wrap({ starred: async () => { if (calls++ === 0) throw new Error('blip'); return { s1: '2024-01-01T00:00:00Z' }; } });
  await assert.rejects(src.starred(), /blip/);
  assert.deepEqual((await src.starredSongs()).map((s) => s.id), ['fake-s1']);
});
