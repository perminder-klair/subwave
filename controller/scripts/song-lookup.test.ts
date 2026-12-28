// The now-playing dig on DuckDuckGo, the default provider (#2757). Instant
// Answers knows names, never keywords, so the dig's own query found nothing for
// any song. These run the shipped tool through both callers with recorded
// replies (fixtures/duckduckgo-songs.json); a query with no recording gets the
// empty reply DuckDuckGo gives.
//
// Run: npm test -- song-lookup

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-song-lookup-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { buildSegmentTools, fetchSegmentData } = await import('../src/llm/segment-tools.js');
const { identifiesSong, lookupSong, songNames } = await import('../src/skills/song-lookup.js');
const dig = (await import('../src/skills/builtins/now-playing-dig/tool.mjs')).default;
const webSearch = (await import('../src/skills/builtins/web-search/tool.mjs')).default;

const REPLIES = JSON.parse(readFileSync(new URL('./fixtures/duckduckgo-songs.json', import.meta.url), 'utf8'));
const EMPTY = { Heading: '', AbstractText: '', RelatedTopics: [] };

const realFetch = globalThis.fetch;
let asked: string[] = [];
let reply: (query: string) => unknown = (query) => REPLIES[query] ?? EMPTY;

beforeEach(async () => {
  asked = [];
  reply = (query) => REPLIES[query] ?? EMPTY;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'api.duckduckgo.com');
    const query = url.searchParams.get('q') ?? '';
    asked.push(query);
    return new Response(JSON.stringify(reply(query)), { status: 200 });
  }) as typeof fetch;
  await settings.update({ search: { provider: 'duckduckgo' } } as never);
});

after(async () => {
  globalThis.fetch = realFetch;
  queue.current = null;
  await removeTempDir(root);
});

const cap = (kind = 'now-playing-dig', toolFn: unknown = dig) => ({ kind, toolFn, toolName: 'skill_dig', toolDesc: 'dig' });
const play = (artist: string, title: string) => { queue.current = { track: { id: 't', artist, title } } as never; };

test('the song from the report gets its real sample, on the direct path', async () => {
  play('The Chemical Brothers', 'Hey Boy Hey Girl');
  const data = await fetchSegmentData(cap(), {}, {});
  assert.match(data.answer, /The Roof Is on Fire/);
  assert.notEqual(data.available, false);
});

test('the agent path gets it too', async () => {
  play('Daft Punk', 'Get Lucky');
  const seen: unknown[] = [];
  const tools = buildSegmentTools({}, {}, [cap()], { onResult: (_kind, data) => seen.push(data) });
  const data = await tools.skill_dig.execute({});
  assert.match(data.answer, /by the French electronic music duo Daft Punk/);
  assert.deepEqual(seen, [data]);
});

test('a title that names something else falls through to the song, or to nothing', async () => {
  play('Gorillaz', 'Clint Eastwood');
  assert.match((await fetchSegmentData(cap(), {}, {})).answer, /English virtual band Gorillaz/);
  play('Bonobo', 'Kerala');
  assert.deepEqual(await fetchSegmentData(cap(), {}, {}), { available: false });
  // Another act's song of the same name is not evidence either.
  play('Floating Points', 'Silhouettes');
  assert.deepEqual(await fetchSegmentData(cap(), {}, {}), { available: false });
});

test('a song change while the search is out never pairs one song with another\'s facts', async () => {
  play('Massive Attack', 'Teardrop');
  reply = (query) => {
    // The mixer moves on while the dig's own search is still waiting.
    if (asked.length === 1) play('Gorillaz', 'Clint Eastwood');
    return REPLIES[query] ?? EMPTY;
  };
  assert.deepEqual(await fetchSegmentData(cap(), {}, {}), { available: false });
  assert.deepEqual(asked.slice(1), ['Teardrop (Massive Attack song)', 'Teardrop (song)', 'Teardrop']);
});

test('a search that found something is kept, and no lookup is made', async () => {
  play('Portishead', 'Glory Box');
  reply = () => ({ Heading: 'x', AbstractText: 'Portishead sampled Isaac Hayes.', RelatedTopics: [] });
  assert.equal((await fetchSegmentData(cap(), {}, {})).answer, 'Portishead sampled Isaac Hayes.');
  assert.equal(asked.length, 1);
});

test('no other skill gets the lookup', async () => {
  play('Kanye West', 'Stronger');
  assert.deepEqual(await fetchSegmentData(cap('web-search', webSearch), {}, {}), { available: false });
  assert.equal(asked.length, 1);
});

test('no other provider gets the lookup', async () => {
  play('The Verve', 'Bitter Sweet Symphony');
  await settings.update({ search: { provider: 'searxng', baseUrl: 'http://searx.invalid' } } as never);
  const hosts: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    hosts.push(new URL(String(input)).hostname);
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  }) as typeof fetch;
  assert.deepEqual(await fetchSegmentData(cap(), {}, {}), { available: false });
  assert.deepEqual(hosts, ['searx.invalid']);
});

test('a lookup that could not ask is a failure, unless another form found the song', async () => {
  const song = { artist: 'Gorillaz', title: 'Clint Eastwood' };
  const found = { answer: REPLIES['Clint Eastwood (song)'].AbstractText, results: [] };
  const nothing = { answer: '', results: [] };
  const down = () => Promise.reject(new Error('DuckDuckGo HTTP 503'));
  assert.deepEqual(await lookupSong(song, (q) => (q === 'Clint Eastwood (song)' ? Promise.resolve(found) : down())), found);
  await assert.rejects(lookupSong(song, (q) => (q === 'Clint Eastwood' ? down() : Promise.resolve(nothing))), /503/);
  assert.deepEqual(await lookupSong(song, () => Promise.resolve(nothing)), nothing);
});

test('version notes and guest credits leave the name an article uses', () => {
  for (const [artist, title, wantArtist, wantTitle] of [
    ['Daft Punk feat. Pharrell Williams', 'Get Lucky (Radio Edit)', 'Daft Punk', 'Get Lucky'],
    ['Oasis', 'Wonderwall - Remastered 2014', 'Oasis', 'Wonderwall'],
    ['Earth, Wind & Fire', 'September', 'Earth, Wind & Fire', 'September'],
    ['Queen', 'Seaside Rendezvous - Live at the Bowl', 'Queen', 'Seaside Rendezvous'],
    ['Fleetwood Mac', 'Oh Well - Part 1', 'Fleetwood Mac', 'Oh Well - Part 1'],
  ]) assert.deepEqual(songNames(artist, title), { artist: wantArtist, title: wantTitle });
});

test('an answer has to be a recording, by the artist, with the title', () => {
  const song = { artist: 'Beyonce', title: 'Halo' };
  assert.equal(identifiesSong('"Halo" is a song recorded by American singer Beyoncé for her third album.', song), true);
  assert.equal(identifiesSong('A halo is a ring of light. Beyoncé is a singer.', song), false);
  assert.equal(identifiesSong('"Halo" is a song by American rock band Machine Head.', song), false);
  assert.equal(identifiesSong('"Irreplaceable" is a song by Beyoncé.', song), false);
  assert.equal(identifiesSong('', song), false);
  // A title track's album is not the song, however its article goes on.
  const track = { artist: 'Massive Attack', title: 'Blue Lines' };
  for (const [opening, want] of [
    ['is the debut studio album by Massive Attack. It was preceded by the single "Unfinished Sympathy".', false],
    ['is an instrumental hip hop album by Massive Attack.', false],
    ['is a single album by Massive Attack.', false],
    ['is an EP by Massive Attack.', false],
    ['is a song by Massive Attack from the album of the same name.', true],
    ['is an album track by Massive Attack.', true],
    ['is an instrumental by Massive Attack from their first album.', true],
  ] as const) assert.equal(identifiesSong(`"Blue Lines" ${opening}`, track), want, opening);
  // A name made only of symbols can't be checked, so it never matches.
  assert.equal(identifiesSong('"Halo" is a song by !!!.', { artist: '!!!', title: 'Halo' }), false);
});
