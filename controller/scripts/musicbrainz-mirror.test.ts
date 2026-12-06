import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

process.env.MUSICBRAINZ_URL = 'http://mb.example.lan:5000/mb/';

const { lookupOriginalYear, requestGapMs } = await import('../src/music/musicbrainz.js');

const track = { title: 'After Laughter (Comes Tears)', artist: 'Wendy Rene', year: 2012 };
const hit = () => new Response(
  JSON.stringify({ recordings: [{ score: 100, title: track.title, 'first-release-date': '1964', 'artist-credit': [{ name: track.artist }] }] }),
  { status: 200, headers: { 'Content-Type': 'application/json' } },
);

// Each request is recorded; while `held` is set, the next request waits for it.
const seen: Array<{ url: URL; at: number }> = [];
let held: Promise<void> | null = null;
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => {
  seen.length = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    seen.push({ url: new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url), at: Date.now() });
    const wait = held;
    held = null;
    if (wait) await wait;
    return hit();
  }) as typeof fetch;
});

test('lookups go to the mirror, under its path, with no 1 req/s gap', async () => {
  const outcomes = await Promise.all([1, 2, 3].map(() => lookupOriginalYear(track)));

  assert.deepEqual(outcomes, Array(3).fill({ kind: 'found', year: 1964 }));
  assert.deepEqual(seen.map(({ url }) => url.origin + url.pathname), Array(3).fill('http://mb.example.lan:5000/mb/ws/2/recording'));
  const span = seen[2].at - seen[0].at;
  assert.ok(span < 1000, `three mirror lookups spanned ${span} ms`);
});

test('a mirror is asked one request at a time', async () => {
  let release!: () => void;
  held = new Promise((r) => { release = r; });
  const first = lookupOriginalYear(track);
  const second = lookupOriginalYear(track);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.length, 1, 'the second request started before the first answered');
  release();
  await Promise.all([first, second]);
  assert.equal(seen.length, 2);
});

test('only MetaBrainz hosts keep the gap', () => {
  assert.equal(requestGapMs('https://musicbrainz.org'), 1100);
  assert.equal(requestGapMs('https://beta.musicbrainz.org'), 1100);
  assert.equal(requestGapMs('https://musicbrainz.org.'), 1100);
  assert.equal(requestGapMs('http://mb.example.lan:5000'), 0);
  assert.equal(requestGapMs('https://notmusicbrainz.org'), 0);
});
