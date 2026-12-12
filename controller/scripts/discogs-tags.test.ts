// Discogs genres and styles as a crowd tag source: what a reply means, which
// result is the album (masters before releases, edition noise, "Various",
// featured artists), the merge every reader sees (Discogs first, Last.fm kept,
// additive), the client against a scripted Discogs (no stamp on a failure or a
// refused token), the album pass (one request per album, siblings copied, the
// pacer giving up), the opt-in setting through a cold load, and that with the
// setting off a run asks Discogs nothing.
//
// Run: npm test -- discogs-tags

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlockRule } from '../src/music/blocklist-rules.js';
import { coldLoadSettings } from './test-utils/settings.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-discogs-tags-'));
process.env.STATE_DIR = stateDir;
delete process.env.DISCOGS_TOKEN;
delete process.env.LASTFM_API_KEY;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const policy = await import('../src/music/discogs-tags-policy.js');
const crowd = await import('../src/music/crowd-tags-policy.js');
const { lookupDiscogsAlbumTags, discogsTagsEnabled } = await import('../src/music/discogs-tags.js');
const { artistKey, forgetDiscogsRefusal, setDiscogsMinGapForTests } = await import('../src/music/discogs.js');
const { discogsTagScope, backfillDiscogsTags, discogsPassSummary } = await import('../src/music/tag-library/discogs-tags-pass.js');
const { phaseEnrich } = await import('../src/music/tag-library/enrich.js');
const { createLastfmPacer } = await import('../src/music/lastfm-pacer.js');
const { formatEvidence } = await import('../src/music/tagger-evidence.js');
const { formatTrackText } = await import('../src/music/embeddings.js');
const { tagInputFor, untaggableKey } = await import('../src/music/tag-library/tag-input.js');
const { trackAllTags } = await import('../src/music/show-filter.js');
const { compileRules, ruleMatches } = await import('../src/music/blocklist-rules.js');
await settings.load();
await db.open({ embeddingDim: 8, adoptStoredDim: true });
setDiscogsMinGapForTests(0);

const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  db.close?.();
  await removeTempDir(stateDir);
});

// A scripted Discogs: replies in order, every request recorded.
type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
const replies: Reply[] = [];
const seen: Array<{ url: URL; headers: Headers }> = [];
const reply = (...r: Reply[]) => { replies.push(...r); };
beforeEach(() => {
  replies.length = 0;
  seen.length = 0;
  process.env.DISCOGS_TOKEN = 'tok-xyz';
  forgetDiscogsRefusal();
  db.requireDb().exec('DELETE FROM tracks;');
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    seen.push({ url, headers: new Headers(init?.headers) });
    if (url.hostname !== 'api.discogs.com') throw new Error(`unexpected request to ${url.hostname}`);
    const r = replies.shift();
    if (!r) throw new Error('no scripted reply left');
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status,
      headers: { 'Content-Type': 'application/json', ...(r.headers ?? {}) },
    });
  }) as typeof fetch;
});

type Hit = { type: string; id: number; title: string; year?: string; genre?: string[]; style?: string[] };
const results = (...r: Hit[]) => ({ status: 200, body: { pagination: { items: r.length }, results: r } });
const none = results();
const master = (id: number, title: string, style: string[], genre: string[]): Hit => ({ type: 'master', id, title, style, genre, year: '1982' });
const release = (id: number, title: string, style: string[], genre: string[]): Hit => ({ type: 'release', id, title, style, genre, year: '1982' });

// ── what a reply is worth ───────────────────────────────────────────────────

test('only a readable 200 is an answer; refusals, rate limits and odd shapes are not', () => {
  assert.equal(policy.classifyDiscogsSearch(200, { results: [] }), 'answer', 'no results is still an answer');
  assert.equal(policy.classifyDiscogsSearch(200, { results: [{}] }), 'answer');
  assert.equal(policy.classifyDiscogsSearch(200, {}), 'transient', 'a 200 without results is not understood');
  assert.equal(policy.classifyDiscogsSearch(200, null), 'transient');
  assert.equal(policy.classifyDiscogsSearch(401, {}), 'refused');
  assert.equal(policy.classifyDiscogsSearch(403, {}), 'refused');
  assert.equal(policy.classifyDiscogsSearch(429, {}), 'rate-limited');
  for (const s of [404, 500, 502, 503]) assert.equal(policy.classifyDiscogsSearch(s, { results: [] }), 'transient', String(s));
});

// ── which result is the album ───────────────────────────────────────────────

test('production misses: format suffixes and Discogs\' own spellings match the record', () => {
  const cases: Array<[string, string, string]> = [
    // [artist, file's album title, Discogs result title]
    ['My Bloody Valentine', 'You Made Me Realise EP', 'My Bloody Valentine - You Made Me Realise'],
    ['Adam Beyer', "Stereotypes Selma's Dream EP", "Adam Beyer - Stereotypes / Selma's Dream"],
    ['Paul Ritch', 'Samba EP', 'Paul Ritch - Samba'],
    ['Jesper Dahlbäck', 'Machine Dance EP', 'Jesper Dahlbäck - Machine Dance'],
    ['Basteroid', 'Against Luftwiderstand Remixes', 'Basteroid - Against Luftwiderstand (The Remixes)'],
    ['Bugge Wesseltoft', 'Volume 2 CD1', 'Bugge Wesseltoft - Vol. 2'],
    ['Tim Green', 'Walking The World EP', 'Tim Green (4) - Walking The World'],
  ];
  for (const [artist, album, theirs] of cases) {
    const want = policy.albumSearchFor({ artist, album })!;
    assert.ok(want, album);
    assert.ok(policy.pickAlbumMatch([master(1, theirs, ['Techno'], ['Electronic'])], want), `${album} ↔ ${theirs}`);
  }
  // The search itself goes out without the suffix Discogs does not carry.
  assert.equal(policy.albumSearchFor({ artist: 'Paul Ritch', album: 'Samba EP' })!.title, 'Samba');
  assert.equal(policy.cleanAlbumTitle('EP'), 'EP', 'never down to nothing');
});

test('a title that repeats its own artist after "by" is searched and matched without it', () => {
  const want = policy.albumSearchFor({ artist: 'Nora Väljas', album: 'Parallels: Wax Reworks by Nora Väljas' })!;
  assert.deepEqual(want, { artist: 'Nora Väljas', title: 'Parallels: Wax Reworks', various: false });
  assert.ok(policy.pickAlbumMatch([master(1, 'Nora Väljas - Parallels: Wax Reworks', [], [])], want));
  // Case and accents aside, bracketed, after a separator, with edition noise, or
  // naming the album artist or the track artist.
  for (const [row, title] of [
    [{ artist: 'Nora Väljas', album: 'Parallels by NORA VALJAS' }, 'Parallels'],
    [{ artist: 'Nora Väljas', album: 'Parallels (by Nora Väljas)' }, 'Parallels'],
    [{ artist: 'Nora Väljas', album: 'Parallels - by Nora Väljas' }, 'Parallels'],
    [{ artist: 'Nora Väljas', album: 'Parallels by Nora Väljas (Deluxe Edition)' }, 'Parallels'],
    [{ artist: 'The Lanterns', album: 'Harmony by Lanterns' }, 'Harmony'],
    [{ artist: 'Ana Ray feat. Bo', albumArtist: 'Ana Ray', album: 'Glass by Ana Ray' }, 'Glass'],
    [{ artist: 'Ana Ray', albumArtist: 'Ana Ray & Bo', album: 'Glass by Ana Ray & Bo' }, 'Glass'],
    [{ artist: 'Ana Ray', albumArtist: 'Various Artists', album: 'Night Moves by Ana Ray' }, 'Night Moves'],
  ] as Array<[{ artist: string; albumArtist?: string; album: string }, string]>) {
    assert.equal(policy.albumSearchFor(row)!.title, title, row.album);
  }
});

test('"by" that does not name the album\'s own artist stays in the title', () => {
  for (const [row, title] of [
    [{ artist: 'Ben Nolan', album: 'Stand By Me' }, 'Stand By Me'],
    [{ artist: 'Ben Nolan', album: 'Songs by Ana Ray' }, 'Songs by Ana Ray'],
    [{ artist: 'Ana Ray', album: 'Covers by Ana Rayburn' }, 'Covers by Ana Rayburn'],
    [{ artist: 'Ana Ray', album: 'By Ana Ray' }, 'By Ana Ray'],
    [{ artist: 'Ana Ray', album: 'Stand By Ana Ray Forever' }, 'Stand By Ana Ray Forever'],
  ] as Array<[{ artist: string; album: string }, string]>) {
    assert.equal(policy.albumSearchFor(row)!.title, title, row.album);
  }
});

test('"&", "+" and "and" are one word in titles, artists and the query', () => {
  const want = policy.albumSearchFor({ artist: 'Eduardo Mcgregor', album: 'Eduardo Mcgregor & Friends EP' })!;
  assert.equal(policy.titleMatch(want.title, 'Eduardo McGregor + Friends'), 'exact');
  assert.equal(policy.titleMatch('Salt and Pepper', 'Salt + Pepper'), 'exact');
  assert.equal(policy.titleMatch('Salt & Pepper', 'Salt and Pepper'), 'exact');
  assert.ok(policy.pickAlbumMatch([master(1, 'Eduardo McGregor - Eduardo McGregor + Friends', [], [])], want));
  assert.equal(artistKey('Rook & Wren'), artistKey('Rook + Wren'));
  assert.equal(artistKey('Rook and Wren'), artistKey('Rook & Wren'));
  assert.ok(policy.pickAlbumMatch([master(2, 'Rook + Wren - Harmony', [], [])], { artist: 'Rook and Wren', title: 'Harmony', various: false }));
  // Only the word: "and" inside a word stays.
  assert.notEqual(policy.albumTitleKey('Sand Castles'), policy.albumTitleKey('S Castles'));
  assert.notEqual(artistKey('Andy Wren'), artistKey('y Wren'));
  assert.notEqual(artistKey('Band of Rooks'), artistKey('B of Rooks'));
  // The query leaves the joining word out, so every spelling Discogs filed finds it.
  assert.equal(policy.discogsQueryText('Eduardo Mcgregor & Friends'), 'Eduardo Mcgregor Friends');
  assert.equal(policy.discogsQueryText('Salt + Pepper and Oil'), 'Salt Pepper Oil');
  assert.equal(policy.discogsQueryText('Andromeda Band'), 'Andromeda Band');
  assert.equal(policy.discogsQueryText('And'), 'And', 'never down to nothing');
});

test('client: the album query leaves "&" out of the title', async () => {
  reply(results(master(12, 'Eduardo McGregor - Eduardo McGregor + Friends', ['Deep House'], ['Electronic'])));
  const want = policy.albumSearchFor({ artist: 'Eduardo Mcgregor', album: 'Eduardo Mcgregor & Friends EP' })!;
  const got = await lookupDiscogsAlbumTags(want);
  assert.equal(got.kind, 'found');
  assert.equal(seen[0].url.searchParams.get('release_title'), 'Eduardo Mcgregor Friends');
  assert.equal(seen[0].url.searchParams.get('artist'), 'Eduardo Mcgregor');
});

test('a close title answers only after every exact one, and never across artists', () => {
  const want = { artist: 'Tim Green', title: 'Walking The World', various: false };
  const close = master(1, 'Tim Green - Walking The World / Other Side', [], []);
  const exact = release(2, 'Tim Green - Walking The World', [], []);
  assert.equal(policy.pickAlbumMatch([close, exact], want), exact, 'an exact release beats a close master');
  assert.equal(policy.pickAlbumMatch([close], want), close);
  assert.equal(policy.pickAlbumMatch([master(3, 'Someone Else - Walking The World', [], [])], want), null);
  // Too little in common: one shared word, or a short title inside a long one.
  assert.equal(policy.titleMatch('Harmony', 'Harmony Live'), null);
  assert.equal(policy.titleMatch('Live', 'Live At The Hall Of Fame'), null);
  assert.equal(policy.titleMatch('Volume 3', 'Vol. 3'), 'exact');
  assert.equal(policy.titleMatch('Nude Dimensions Vol. 3', 'Nude Dimensions Volume 3'), 'exact');
  assert.equal(policy.titleMatch('Deep Mix Chetvergi', 'Deep Mix Chetvergi 2'), 'close');
});

test('a fragment: up to three tracks, a compilation flag or a Various credit', () => {
  assert.equal(policy.albumIsFragment({ trackCount: 1, various: false, compilation: false }), true);
  assert.equal(policy.albumIsFragment({ trackCount: 3, various: false, compilation: false }), true);
  assert.equal(policy.albumIsFragment({ trackCount: 4, various: false, compilation: false }), false);
  assert.equal(policy.albumIsFragment({ trackCount: 20, various: true, compilation: false }), true);
  assert.equal(policy.albumIsFragment({ trackCount: 20, various: false, compilation: true }), true);
});

test('a song search answers with the artist\'s own earliest record, never a compilation', () => {
  const want = policy.trackSearchFor({ artist: 'Spandau Ballet', title: 'Gold (Remastered)' })!;
  assert.deepEqual(want, { artist: 'Spandau Ballet', title: 'Gold' });
  const results = [
    { type: 'release', id: 9, title: 'Various - Hits 1983', year: '1983', style: ['Pop Rock'], genre: ['Pop'] },
    { type: 'release', id: 8, title: 'Spandau Ballet - Gold', year: '1983', style: ['Synth-pop'], genre: ['Electronic'] },
    { type: 'master', id: 7, title: 'Spandau Ballet - The Best Of', year: '1991', style: ['Pop Rock'], genre: ['Pop'] },
    { type: 'master', id: 6, title: 'Spandau Ballet - True', year: '1983', style: ['New Wave', 'Synth-pop'], genre: ['Electronic', 'Pop'] },
  ];
  assert.equal(policy.pickTrackRecord(results, want)?.id, 6, 'earliest master by the artist');
  assert.equal(policy.pickTrackRecord(results.slice(0, 2), want)?.id, 8, 'no master: their release');
  assert.equal(policy.pickTrackRecord(results.slice(0, 1), want), null, 'a Various compilation never answers');
  assert.equal(policy.trackSearchFor({ artist: 'Various Artists', title: 'x' }), null);
});

test('the album search: album artist first, Various for a compilation, featured acts dropped, placeholders never asked', () => {
  assert.deepEqual(policy.albumSearchFor({ artist: 'Ana Ray feat. Bo', albumArtist: '', album: 'Glass' }),
    { artist: 'Ana Ray', title: 'Glass', various: false });
  assert.deepEqual(policy.albumSearchFor({ artist: 'Ana Ray', albumArtist: 'Various Artists', album: 'Night Moves Vol. 2' }),
    { artist: 'Various', title: 'Night Moves Vol. 2', various: true });
  assert.equal(policy.albumSearchFor({ artist: 'Ana Ray', album: '' }), null);
  assert.equal(policy.albumSearchFor({ artist: '', albumArtist: '', album: 'Glass' }), null);
  assert.equal(policy.albumSearchFor({ artist: 'Ana Ray', album: '[non-album tracks]' }), null);
  assert.equal(policy.albumSearchFor({ artist: 'Ana Ray', album: 'Unknown Album' }), null);
});

test('edition noise is dropped from album titles', () => {
  const cases: Array<[string, string]> = [
    ['Harmony (Deluxe Edition)', 'Harmony'],
    ['Harmony [2011 Remaster]', 'Harmony'],
    ['Harmony - Remastered 2011', 'Harmony'],
    ['Harmony (Expanded) [Bonus Tracks]', 'Harmony'],
    ['Harmony CD1', 'Harmony'],
    ['Harmony (Disc 2)', 'Harmony'],
    ['Harmony: 40th Anniversary Edition', 'Harmony'],
    ['Songs - For Drella', 'Songs - For Drella'],
    ['(Untitled)', '(Untitled)'],
  ];
  for (const [raw, want] of cases) assert.equal(policy.cleanAlbumTitle(raw), want, raw);
  assert.equal(policy.albumTitleKey('Café & Bar'), policy.albumTitleKey('cafe and bar'));
});

test('a master is preferred to a release, each only when artist AND title match', () => {
  const want = { artist: 'The Lanterns', title: 'Harmony', various: false };
  const m = master(11, 'Lanterns, The - Harmony', ['New Wave'], ['Rock']);
  const r = release(22, 'The Lanterns - Harmony', ['Synth-pop'], ['Electronic']);
  assert.equal(policy.pickAlbumMatch([r, m], want), m, 'master wins even when listed second');
  assert.equal(policy.pickAlbumMatch([r], want), r, 'no master: the release');
  assert.equal(policy.pickAlbumMatch([master(1, 'Other Band - Harmony', [], [])], want), null, 'another act never answers');
  assert.equal(policy.pickAlbumMatch([master(1, 'The Lanterns - Harmony Live', [], [])], want), null, 'another record never answers');
  assert.equal(policy.pickAlbumMatch([{ type: 'artist', id: 5, title: 'The Lanterns' }], want), null, 'artist results carry no " - "');
  // Discogs disambiguates names ("(2)") and marks name variations ("*").
  assert.ok(policy.pickAlbumMatch([master(3, 'The Lanterns (2) - Harmony', [], [])], want));
  assert.ok(policy.pickAlbumMatch([master(4, 'Lanterns* - Harmony (Remastered)', [], [])], want), 'edition noise on their side too');
  // A deluxe edition in the library matches the plain master.
  assert.ok(policy.pickAlbumMatch([m], { ...want, title: policy.cleanAlbumTitle('Harmony (Deluxe Edition)') }));
  // A joint credit matches on its first act.
  assert.ok(policy.pickAlbumMatch([master(6, 'The Lanterns & Bo - Harmony', [], [])], want));
});

test('a compilation matches only Discogs\' "Various"', () => {
  const want = { artist: 'Various', title: 'Night Moves Vol. 2', various: true };
  assert.ok(policy.pickAlbumMatch([master(7, 'Various - Night Moves Vol. 2', ['House'], ['Electronic'])], want));
  assert.equal(policy.pickAlbumMatch([master(8, 'Some DJ - Night Moves Vol. 2', [], [])], want), null);
});

test('the stored list: styles first, then genres, lower-cased, each once', () => {
  assert.deepEqual(
    policy.discogsTagList({ style: ['New Wave', 'Post-Punk', ' Synth-pop '], genre: ['Electronic', 'Rock', 'new wave'] }),
    ['new wave', 'post-punk', 'synth-pop', 'electronic', 'rock'],
  );
  assert.deepEqual(policy.discogsTagList({}), []);
  assert.deepEqual(policy.discogsTagList({ style: 'x', genre: [3, null, 'Jazz'] }), ['jazz']);
});

test('an album key keeps two acts\' same-named albums apart, and uses the track artist without an album artist', () => {
  const a = policy.discogsAlbumKey({ artist: 'A', albumArtist: null, album: 'Greatest Hits' });
  const b = policy.discogsAlbumKey({ artist: 'B', albumArtist: null, album: 'Greatest Hits' });
  assert.notEqual(a, b);
  assert.equal(
    policy.discogsAlbumKey({ artist: 'Guest', albumArtist: 'Various Artists', album: 'Mix' }),
    policy.discogsAlbumKey({ artist: 'Other', albumArtist: 'various artists ', album: 'Mix' }),
  );
});

// ── the merge every reader sees ─────────────────────────────────────────────

test('crowd tags: Discogs first, Last.fm kept, each tag once by the blocklist fold', () => {
  const t = { discogsTags: ['new wave', 'post-punk', 'rock'], lastfmTags: ['Post-Punk', '80s', 'Rock', 'british'] };
  assert.deepEqual(crowd.crowdTags(t), ['new wave', 'post-punk', 'rock', '80s', 'british']);
  assert.deepEqual(crowd.crowdTagGroups(t), [
    { label: 'Discogs', tags: ['new wave', 'post-punk', 'rock'] },
    { label: 'Last.fm', tags: ['80s', 'british'] },
  ]);
});

test('crowd tags are additive: every Last.fm tag still matches, by the same fold', () => {
  const lastfm = ['Post-Punk', '80s', 'Rock'];
  const merged = crowd.crowdTags({ discogsTags: ['post-punk', 'rock'], lastfmTags: lastfm })!;
  const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const tag of lastfm) assert.ok(merged.some(m => fold(m) === fold(tag)), tag);
});

test('without Discogs tags the list is the stored Last.fm list, untouched', () => {
  const lastfm = ['Rock', 'rock', 'Indie'];
  assert.deepEqual(crowd.crowdTags({ lastfmTags: lastfm }), lastfm, 'not even deduped');
  assert.deepEqual(crowd.crowdTags({ lastfmTags: lastfm, discogsTags: [] }), lastfm);
  assert.equal(crowd.crowdTags({ lastfmTags: null }), null);
  assert.equal(crowd.crowdTags({ lastfmTags: [] }), null);
  assert.equal(crowd.crowdTags({}), null);
  assert.deepEqual(crowd.crowdTags({ discogsTags: ['house'], lastfmTags: null }), ['house']);
});

// ── text surfaces: off is byte-identical ────────────────────────────────────

test('the evidence line: no change without Discogs, a labelled line with it; the embed text never carries it', () => {
  const lastfmOnly = { lastfmTags: ['shoegaze', 'dream pop'] };
  assert.deepEqual(formatEvidence(lastfmOnly), { sound: null, discogs: null, lastfm: 'Last.fm: shoegaze, dream pop' });
  const both = { lastfmTags: ['shoegaze', 'Dream Pop', '90s'], discogsTags: ['dream pop', 'rock'] };
  assert.deepEqual(formatEvidence(both), { sound: null, discogs: 'Discogs: dream pop, rock', lastfm: 'Last.fm: shoegaze, 90s' });

  const song = { title: 'T', artist: 'A', album: 'L', year: 1991, genres: ['Rock'] };
  assert.equal(formatTrackText(song, lastfmOnly), 'A — T · L (1991) [Rock]\nLast.fm: shoegaze, dream pop');
  // Discogs tags stay out of the vectors: the text is byte-identical with and
  // without them, so turning the source on rebuilds no vector.
  const withDiscogs = { ...lastfmOnly, discogsTags: ['dream pop', 'rock'], lyricExcerpt: 'la la' };
  assert.equal(formatTrackText(song, withDiscogs), formatTrackText(song, { ...lastfmOnly, lyricExcerpt: 'la la' }));
  const discogsOnly = { lastfmTags: null, discogsTags: ['house'] };
  assert.equal(formatTrackText(song, discogsOnly), 'A — T · L (1991) [Rock]');
  assert.doesNotMatch(formatTrackText(song, both), /Discogs/);
});

test('Discogs tags reach the tagger input and its untaggable key', () => {
  db.upsertTrackMeta('k1', { title: 'T', artist: 'A', album: 'L', year: 1991, genres: ['Rock'], duration: 200 });
  const before = untaggableKey(tagInputFor(db.getTrack('k1')!), 'p', 'm');
  db.recordDiscogsTags(['k1'], { tags: ['post-punk'], ref: 'master/1', via: 'album' });
  const input = tagInputFor(db.getTrack('k1')!);
  assert.deepEqual(input.discogsTags, ['post-punk']);
  assert.notEqual(untaggableKey(input, 'p', 'm'), before, 'new evidence is a new question');
});

// ── a never-play `tag` rule ─────────────────────────────────────────────────

test('a `tag` rule matches a Discogs style, and still matches its Last.fm tag', () => {
  db.upsertTrackMeta('r1', { title: 'T', artist: 'A', album: 'L', year: 1991, genres: ['Rock'], duration: 200 });
  db.upsertTrackEnrichment('r1', { lastfmTags: ['80s'], lyricExcerpt: null });
  const blocks = (value: string) => ruleMatches(
    compileRules([{ id: 'r', field: 'tag', values: [value], showIds: [], addedAt: '2026-01-01' } as unknown as BlockRule])[0],
    db.getTrack('r1')!,
    null,
  );
  assert.equal(blocks('post-punk'), false, 'red before: no Discogs tags yet');
  assert.equal(blocks('80s'), true);
  db.recordDiscogsTags(['r1'], { tags: ['post-punk', 'rock'], ref: 'master/9', via: 'album' });
  assert.equal(blocks('Post-Punk'), true);
  assert.equal(blocks('80s'), true, 'additive');
  assert.ok(trackAllTags(db.getTrack('r1')).includes('post-punk'));
  const rows = db.ruleMatchRows().find(r => r.id === 'r1')!;
  assert.deepEqual(rows.discogsTags, ['post-punk', 'rock'], 'the blocklist listing reads them too');
});

// ── the client ──────────────────────────────────────────────────────────────

const want = { artist: 'The Lanterns', title: 'Harmony', various: false };

test('client: a master answers in one request, token in the header and never the URL', async () => {
  reply(results(master(11, 'The Lanterns - Harmony', ['New Wave', 'Post-Punk'], ['Electronic', 'Rock'])));
  assert.deepEqual(await lookupDiscogsAlbumTags(want), {
    kind: 'found', ref: 'master/11', title: 'The Lanterns - Harmony',
    tags: ['new wave', 'post-punk', 'electronic', 'rock'], requests: 1,
  });
  assert.equal(seen.length, 1);
  const q = Object.fromEntries(seen[0].url.searchParams);
  assert.deepEqual(q, { type: 'master', artist: 'The Lanterns', release_title: 'Harmony', per_page: '50' });
  assert.equal(seen[0].headers.get('authorization'), 'Discogs token=tok-xyz');
  assert.ok(!seen[0].url.href.includes('tok-xyz'));
});

test('client: no master, then a release; nothing at all is a settled miss', async () => {
  reply(none, results(release(22, 'The Lanterns - Harmony', ['Synth-pop'], ['Electronic'])));
  const got = await lookupDiscogsAlbumTags(want);
  assert.equal(got.kind, 'found');
  assert.equal((got as { ref: string }).ref, 'release/22');
  assert.equal(seen[1].url.searchParams.get('type'), 'release');
  reply(none, none);
  assert.deepEqual(await lookupDiscogsAlbumTags(want), { kind: 'not-found', requests: 2 });
});

test('client: a 5xx, a timeout or a 429 after its retry are errors, never a miss', async () => {
  reply({ status: 500 });
  assert.equal((await lookupDiscogsAlbumTags(want)).kind, 'error');
  reply(new TypeError('fetch failed'));
  assert.equal((await lookupDiscogsAlbumTags(want)).kind, 'error');
  reply({ status: 429, headers: { 'Retry-After': '0' } }, { status: 429, headers: { 'Retry-After': '0' } });
  const rl = await lookupDiscogsAlbumTags(want);
  assert.equal(rl.kind, 'error');
  assert.equal((rl as { rateLimited: boolean }).rateLimited, true);
  reply({ status: 200, body: { message: 'odd' } });
  assert.equal((await lookupDiscogsAlbumTags(want)).kind, 'error', 'an unreadable 200');
  // A 429 whose retry answers is an answer.
  reply({ status: 429, headers: { 'Retry-After': '0' } }, results(master(11, 'The Lanterns - Harmony', [], ['Rock'])));
  assert.equal((await lookupDiscogsAlbumTags(want)).kind, 'found');
});

test('client: a refused token takes no part, and is not asked again', async () => {
  reply({ status: 401 });
  assert.equal((await lookupDiscogsAlbumTags(want)).kind, 'skipped');
  assert.equal(discogsTagsEnabled({ discogsTags: true }), false, 'the gate closes on a refused token');
  assert.equal((await lookupDiscogsAlbumTags(want)).kind, 'skipped');
  assert.equal(seen.length, 1, 'no second request');
  delete process.env.DISCOGS_TOKEN;
  assert.deepEqual(await lookupDiscogsAlbumTags(want), { kind: 'skipped', requests: 0 });
});

test('client: a spent minute budget holds the next request for the window', async () => {
  setDiscogsMinGapForTests(0, 300);
  try {
    reply({ status: 200, body: { results: [] }, headers: { 'X-Discogs-Ratelimit-Remaining': '0' } }, none);
    reply(results(master(11, 'The Lanterns - Harmony', [], ['Rock'])));
    const t0 = Date.now();
    await lookupDiscogsAlbumTags(want);
    const second = Date.now() - t0;
    assert.ok(second >= 280, `the release search waited out the window (${second} ms)`);
    await lookupDiscogsAlbumTags(want);
    assert.ok(Date.now() - t0 - second < 250, 'a budget left (no header) adds no wait');
  } finally {
    setDiscogsMinGapForTests(0);
  }
});

// ── the album pass ──────────────────────────────────────────────────────────

function seedAlbum(prefix: string, n: number, artist: string, album: string, albumArtist: string | null = null) {
  for (let i = 0; i < n; i++) {
    db.upsertTrackMeta(`${prefix}${i}`, {
      title: `Song ${i}`, artist, album, year: 1982, genres: ['Rock'], duration: 200,
      ...(albumArtist ? { albumArtist } : {}),
    });
  }
}
const inOrder = <T,>(xs: T[]) => xs;
const fastPacer = () => createLastfmPacer({ minGapMs: 0, failureBackoffMs: 1, rateLimitBackoffMs: 1, maxConsecutiveFailures: 3 });

test('pass: twelve tracks of one album cost one request, and a new track later costs none', async () => {
  seedAlbum('a', 12, 'The Lanterns', 'Harmony (Deluxe Edition)');
  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  assert.equal(scope.albums.length, 1);
  assert.equal(scope.albums[0].ids.length, 12);
  assert.equal(scope.albums[0].search.title, 'Harmony');
  reply(results(master(11, 'The Lanterns - Harmony', ['New Wave'], ['Rock'])));
  const stats = await backfillDiscogsTags(scope, fastPacer());
  assert.equal(seen.length, 1);
  assert.deepEqual({ albums: stats.albums, matched: stats.matched, tracks: stats.tracks }, { albums: 1, matched: 1, tracks: 12 });
  for (let i = 0; i < 12; i++) {
    const t = db.getTrack(`a${i}`)!;
    assert.deepEqual(t.discogsTags, ['new wave', 'rock']);
    assert.equal(t.discogsRef, 'master/11');
    assert.ok(t.discogsTagsAt);
  }
  // A track added to the answered album takes the answer without a request.
  db.upsertTrackMeta('a99', { title: 'Bonus', artist: 'The Lanterns', album: 'Harmony (Deluxe Edition)', year: 1982, genres: [], duration: 200 });
  const next = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  assert.equal(next.albums.length, 0);
  assert.deepEqual(next.copies, [{ ids: ['a99'], tags: ['new wave', 'rock'], ref: 'master/11', via: 'album' }]);
  await backfillDiscogsTags(next, fastPacer());
  assert.equal(seen.length, 1, 'no request for the copy');
  assert.deepEqual(db.getTrack('a99')!.discogsTags, ['new wave', 'rock']);
});

test('pass: a miss is stamped as answered-empty; a failure stamps nothing', async () => {
  // Full albums (more than a fragment), so a miss asks no song.
  seedAlbum('m', 4, 'Nobody Known', 'Lost Tapes');
  seedAlbum('f', 4, 'Flaky Act', 'Bad Luck');
  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  const order = scope.albums.map(a => a.search.artist);
  // Lost Tapes: master none, release none = miss. Bad Luck: 503 twice = error.
  for (const artist of order) {
    if (artist === 'Nobody Known') reply(none, none);
    else reply({ status: 503, headers: { 'Retry-After': '0' } }, { status: 503, headers: { 'Retry-After': '0' } });
  }
  const stats = await backfillDiscogsTags(scope, fastPacer());
  assert.deepEqual({ matched: stats.matched, missed: stats.missed, errors: stats.errors }, { matched: 0, missed: 1, errors: 1 });
  assert.equal(db.getTrack('m0')!.discogsTags, null);
  assert.ok(db.getTrack('m0')!.discogsTagsAt, 'a miss is an answer');
  assert.equal(db.getTrack('f0')!.discogsTagsAt, null, 'a failure leaves the album owed');
  const again = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  assert.deepEqual(again.albums.map(a => a.search.artist), ['Flaky Act']);
});

test('pass: a run of failures ends it, and an outage marks nothing done', async () => {
  for (const n of [1, 2, 3, 4, 5]) seedAlbum(`o${n}-`, 1, `Act ${n}`, `Record ${n}`);
  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  for (let i = 0; i < 5; i++) reply({ status: 500 });
  const stats = await backfillDiscogsTags(scope, fastPacer());
  assert.equal(stats.gaveUp, true);
  assert.equal(stats.errors, 3, 'stops after three in a row');
  assert.equal(seen.length, 3);
  const stamped = db.requireDb().prepare('SELECT COUNT(*) AS n FROM tracks WHERE discogs_tags_at IS NOT NULL').get() as { n: number };
  assert.equal(stamped.n, 0);
});

test('pass: a refused token ends the pass at once', async () => {
  seedAlbum('x', 1, 'Act X', 'Rec X');
  seedAlbum('y', 1, 'Act Y', 'Rec Y');
  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  reply({ status: 403 });
  const stats = await backfillDiscogsTags(scope, fastPacer());
  assert.equal(stats.refused, true);
  assert.equal(seen.length, 1);
  assert.equal(db.getTrack('x0')!.discogsTagsAt, null);
});

test('scope: the run\'s own albums first, --limit caps albums, --re-enrich re-asks answered ones', () => {
  seedAlbum('s', 3, 'Act S', 'Rec S');
  seedAlbum('t', 3, 'Act T', 'Rec T');
  seedAlbum('u', 1, 'Act U', 'Rec U');
  const rows = db.discogsAlbumRows();
  const s = discogsTagScope(rows, { reEnrich: false, ids: ['u0'], limit: Infinity, order: inOrder });
  assert.equal(s.albums[0].search.artist, 'Act U');
  assert.equal(discogsTagScope(rows, { reEnrich: false, ids: [], limit: 2, backfill: true, order: inOrder }).albums.length, 2);
  db.recordDiscogsTags(['s0', 's1', 's2'], { tags: ['house'], ref: 'master/5', via: 'album' });
  const later = db.discogsAlbumRows();
  assert.ok(!discogsTagScope(later, { reEnrich: false, ids: ['s0'], limit: Infinity }).albums.some(a => a.search.artist === 'Act S'));
  assert.ok(discogsTagScope(later, { reEnrich: true, ids: ['s0'], limit: Infinity }).albums.some(a => a.search.artist === 'Act S'));
});

test('a Discogs write leaves the text vector alone', () => {
  seedAlbum('v', 1, 'Act V', 'Rec V');
  db.upsertTrackVector('v0', Array.from({ length: 8 }, (_, i) => (i === 0 ? 1 : 0)), null);
  const dirty = () => (db.requireDb().prepare('SELECT text_vector_dirty AS d FROM tracks WHERE id = ?').get('v0') as { d: number }).d;
  // As a finished embed pass leaves it.
  db.requireDb().prepare('UPDATE tracks SET text_vector_dirty = 0 WHERE id = ?').run('v0');
  assert.equal(dirty(), 0);
  assert.equal(db.recordDiscogsTags(['v0'], { tags: [], ref: null, via: 'album' }), 0, 'a miss on a row with none counts no change');
  assert.equal(dirty(), 0);
  assert.equal(db.recordDiscogsTags(['v0'], { tags: ['house'], ref: 'master/1', via: 'album' }), 1, 'a new list counts as a change');
  assert.equal(dirty(), 0, 'the embed text carries no Discogs tags, so the vector stays clean');
  assert.equal(db.recordDiscogsTags(['v0'], { tags: ['techno'], ref: 'master/2', via: 'album' }), 1);
  assert.equal(dirty(), 0);
  // A row already dirty for another reason stays dirty.
  db.requireDb().prepare('UPDATE tracks SET text_vector_dirty = 1 WHERE id = ?').run('v0');
  db.recordDiscogsTags(['v0'], { tags: [], ref: null, via: 'album' });
  assert.equal(dirty(), 1);
});

test('pass: a compilation fragment the album search misses takes each artist\'s own record', async () => {
  // Two cuts of one DJ mix, filed under the track artists with a Various
  // album artist; a third artist whose song search fails stays owed.
  const mix = 'Some Club Live 08 - Mixed';
  db.upsertTrackMeta('c1', { title: 'Hold On (Original Mix)', artist: 'Act One', album: mix, year: 2003, genres: [], duration: 300, albumArtist: 'Various Artists' });
  db.upsertTrackMeta('c2', { title: 'Second', artist: 'Act One feat. Guest', album: mix, year: 2003, genres: [], duration: 300, albumArtist: 'Various Artists' });
  db.upsertTrackMeta('c3', { title: 'Night', artist: 'Act Two', album: mix, year: 2003, genres: [], duration: 300, albumArtist: 'Various Artists' });
  db.upsertTrackMeta('c4', { title: 'Flaky', artist: 'Act Three', album: mix, year: 2003, genres: [], duration: 300, albumArtist: 'Various Artists' });
  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  assert.equal(scope.albums.length, 1);
  assert.equal(scope.albums[0].fragment, true, 'a Various credit is a fragment');
  reply(none, none); // the album: master, release
  reply(results({ type: 'master', id: 41, title: 'Act One - Hold On', year: '2001', style: ['Electro'], genre: ['Electronic'] }));
  reply(results({ type: 'release', id: 42, title: 'Act Two - Night', year: '2002', style: ['Deep House'], genre: ['Electronic'] }));
  reply({ status: 500 });
  const stats = await backfillDiscogsTags(scope, fastPacer());
  assert.equal(seen.length, 5, 'two album searches, then one song search per artist');
  const q = Object.fromEntries(seen[2].url.searchParams);
  assert.deepEqual(q, { artist: 'Act One', track: 'Hold On', per_page: '100' });
  assert.deepEqual(db.getTrack('c1')!.discogsTags, ['electro', 'electronic']);
  assert.deepEqual(db.getTrack('c2')!.discogsTags, ['electro', 'electronic'], 'one search per artist, featured credit folded');
  assert.equal(db.getTrack('c2')!.discogsRef, 'master/41');
  assert.deepEqual(db.getTrack('c3')!.discogsTags, ['deep house', 'electronic']);
  assert.equal(db.getTrack('c4')!.discogsTagsAt, null, 'a failed song search leaves its tracks owed');
  assert.equal(stats.errors, 1);
});

test('pass: a full album that misses asks no song', async () => {
  seedAlbum('n', 5, 'Full Act', 'Whole Record');
  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  assert.equal(scope.albums[0].fragment, false);
  reply(none, none);
  await backfillDiscogsTags(scope, fastPacer());
  assert.equal(seen.length, 2);
  assert.ok(db.getTrack('n0')!.discogsTagsAt);
});

// A compilation answered per artist: a song-search answer is one act's record,
// so it is never copied onto another act's new track (the review's probe).
const compRow = (o: Record<string, unknown>) => ({
  albumArtist: 'Various Artists', album: 'Fabric 50', isCompilation: true, discogsDue: false,
  enrichedAt: null, discogsTags: null, discogsRef: null, discogsTagsAt: null, discogsVia: null, ...o,
}) as unknown as Parameters<typeof discogsTagScope>[0][number];
const answeredA = (via: 'album' | 'track' | null) => compRow({
  id: 'a1', title: 'Song A', artist: 'Artist A', enrichedAt: '2026-11-01',
  discogsTags: ['deep house', 'electronic'], discogsRef: 'master/111', discogsTagsAt: '2026-11-01T00:00:00Z', discogsVia: via,
});
const newB = compRow({ id: 'b1', title: 'Song B', artist: 'Artist B' });

test('scope: a song-search answer is never copied to another artist\'s new track on the album', () => {
  const s = discogsTagScope([answeredA('track'), newB], { reEnrich: false, ids: ['b1'], limit: Infinity, order: inOrder });
  assert.deepEqual(s.copies, [], 'artist B does not take artist A\'s record');
  assert.deepEqual(s.albums.map((a) => [a.ids, a.songsOnly]), [[['b1'], true]], 'asked as a song: the album search already missed');
  assert.deepEqual(s.due, ['b1']);
});

test('scope: an album-search answer is the whole album\'s; a song answer goes to the same artist only', () => {
  const album = discogsTagScope([answeredA('album'), newB], { reEnrich: false, ids: ['b1'], limit: Infinity, order: inOrder });
  assert.deepEqual(album.copies, [{ ids: ['b1'], tags: ['deep house', 'electronic'], ref: 'master/111', via: 'album' }]);
  assert.equal(album.albums.length, 0);
  const sameArtist = compRow({ id: 'a2', title: 'Song A2', artist: 'Artist A feat. Guest' });
  const song = discogsTagScope([answeredA('track'), sameArtist], { reEnrich: false, ids: ['a2'], limit: Infinity, order: inOrder });
  assert.deepEqual(song.copies, [{ ids: ['a2'], tags: ['deep house', 'electronic'], ref: 'master/111', via: 'track' }],
    'the song search groups by the first credited act, and so does the copy');
  assert.equal(song.albums.length, 0);
});

test('scope: a row stamped before the kind was stored is trusted only like a song answer', () => {
  const s = discogsTagScope([answeredA(null), newB], { reEnrich: false, ids: ['b1'], limit: Infinity, order: inOrder });
  assert.deepEqual(s.copies, []);
  assert.deepEqual(s.albums.map((a) => [a.ids, a.songsOnly]), [[['b1'], false]], 'unknown kind: the album is asked whole');
  const same = discogsTagScope([answeredA(null), compRow({ id: 'a3', title: 'Song A3', artist: 'Artist A' })],
    { reEnrich: false, ids: ['a3'], limit: Infinity, order: inOrder });
  assert.equal(same.copies.length, 1, 'the same artist still takes it');
});

test('pass: a new act on a compilation answered per artist is asked as a song, its own record stored', async () => {
  const mix = 'Some Club Live 09';
  const on = (id: string, title: string, artist: string) =>
    db.upsertTrackMeta(id, { title, artist, album: mix, year: 2003, genres: [], duration: 300, albumArtist: 'Various Artists' });
  on('k1', 'Hold On', 'Act One');
  on('k2', 'Night', 'Act Two');
  reply(none, none);
  reply(results({ type: 'master', id: 41, title: 'Act One - Hold On', year: '2001', style: ['Electro'], genre: ['Electronic'] }));
  reply(results({ type: 'master', id: 42, title: 'Act Two - Night', year: '2002', style: ['Deep House'], genre: ['Electronic'] }));
  await backfillDiscogsTags(discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder }), fastPacer());
  assert.deepEqual(db.discogsAlbumRows().filter((r) => r.discogsTagsAt).map((r) => r.discogsVia), ['track', 'track']);
  const asked = seen.length;

  on('k3', 'Late', 'Act Four'); // another act: its own song search
  on('k4', 'Later', 'Act One'); // the same act: copied, no request
  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder });
  assert.deepEqual(scope.copies.map((c) => [c.ids, c.ref]), [[['k4'], 'master/41']]);
  assert.deepEqual(scope.albums.map((a) => [a.ids, a.songsOnly]), [[['k3'], true]]);
  reply(results({ type: 'release', id: 43, title: 'Act Four - Late', year: '2004', style: ['Techno'], genre: ['Electronic'] }));
  await backfillDiscogsTags(scope, fastPacer());
  assert.equal(seen.length, asked + 1, 'one song search, no album search again');
  assert.deepEqual(Object.fromEntries(seen.at(-1)!.url.searchParams), { artist: 'Act Four', track: 'Late', per_page: '100' });
  assert.deepEqual(db.getTrack('k3')!.discogsTags, ['techno', 'electronic']);
  assert.equal(db.getTrack('k3')!.discogsRef, 'release/43');
  assert.deepEqual(db.getTrack('k4')!.discogsTags, ['electro', 'electronic']);
});

test('pass: an album-search answer is stored as the album\'s', async () => {
  seedAlbum('w', 4, 'Whole Act', 'Whole Thing');
  reply(results(master(77, 'Whole Act - Whole Thing', ['Dub'], ['Reggae'])));
  await backfillDiscogsTags(discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder }), fastPacer());
  assert.deepEqual([...new Set(db.discogsAlbumRows().map((r) => r.discogsVia))], ['album']);
  // A settled miss of a full album is the album's too.
  seedAlbum('m', 4, 'Miss Act', 'Nowhere');
  reply(none, none);
  await backfillDiscogsTags(discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true, order: inOrder }), fastPacer());
  assert.equal(db.discogsAlbumRows().find((r) => r.id === 'm0')!.discogsVia, 'album');
});

test('re-enrich: only a run with its own scope re-asks Discogs; a --rescan re-enrich keeps the answers', () => {
  assert.equal(policy.discogsReAsks({ reEnrich: true, rescan: false }), true);
  assert.equal(policy.discogsReAsks({ reEnrich: true, rescan: true }), false);
  assert.equal(policy.discogsReAsks({ reEnrich: false, rescan: false }), false);
});

// ── the setting ─────────────────────────────────────────────────────────────

test('setting: off by default, survives a cold load, and needs a token', async () => {
  assert.equal((await coldLoadSettings({})).embedding.enrichment.discogsTags, false, 'absent = off');
  assert.equal((await coldLoadSettings({ embedding: { enrichment: { discogsTags: true } } })).embedding.enrichment.discogsTags, true);
  assert.equal((await coldLoadSettings({ embedding: { enrichment: { discogsTags: 'yes' } } })).embedding.enrichment.discogsTags, false, 'malformed = off');
  await coldLoadSettings({});
  await settings.update({ embedding: { enrichment: { discogsTags: true } } });
  assert.equal(settings.get().embedding.enrichment.discogsTags, true);
  assert.equal(discogsTagsEnabled(settings.get().embedding.enrichment), true);
  delete process.env.DISCOGS_TOKEN;
  assert.equal(discogsTagsEnabled(settings.get().embedding.enrichment), false, 'no token, no lookups');
  await coldLoadSettings({});
});

test('enrich step: with the setting off Discogs is never asked; on, it fills the albums', async () => {
  seedAlbum('e', 2, 'The Lanterns', 'Harmony');
  await coldLoadSettings({ embedding: { enrichment: { lastfmTags: false, lyrics: false, originalYear: false } } });
  await phaseEnrich(['e0', 'e1'], false);
  assert.equal(seen.length, 0, 'off: no request');
  assert.equal(db.getTrack('e0')!.discogsTagsAt, null, 'off: nothing written');

  await coldLoadSettings({ embedding: { enrichment: { lastfmTags: false, lyrics: false, originalYear: false, discogsTags: true } } });
  reply(results(master(11, 'The Lanterns - Harmony', ['New Wave'], ['Rock'])));
  await phaseEnrich(['e0', 'e1'], false);
  assert.equal(seen.length, 1);
  assert.deepEqual(db.getTrack('e1')!.discogsTags, ['new wave', 'rock']);
  await coldLoadSettings({});
});

test('pass summary wording', () => {
  const stats = { albums: 3, matched: 2, missed: 0, errors: 1, tracks: 30, copied: 0, requests: 4, gaveUp: false, refused: false };
  assert.equal(
    discogsPassSummary(stats, 3),
    'Discogs genres and styles: 2 of 3 albums matched (30 tracks written, 4 requests), 1 left for the next run (1 lookup failed)',
  );
  assert.equal(
    discogsPassSummary({ ...stats, errors: 0, missed: 1 }, 3),
    'Discogs genres and styles: 2 of 3 albums matched (30 tracks written, 4 requests)',
  );
  assert.match(discogsPassSummary({ ...stats, refused: true }, 10), /refused the token, so 8 albums are left/);
  assert.match(discogsPassSummary({ ...stats, gaveUp: true }, 10, 'HTTP 503'), /stopped answering \(HTTP 503\), so 8 albums are left for the next run/);
  assert.equal(
    discogsPassSummary({ ...stats, albums: 1, matched: 1, errors: 0, tracks: 1, requests: 1 }, 1),
    'Discogs genres and styles: 1 of 1 album matched (1 track written, 1 request)',
  );
});
