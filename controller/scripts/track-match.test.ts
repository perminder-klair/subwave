// Finding a DJ's tracks in the library (POST /library/match, routes/library/
// match.ts over music/track-match.ts). Pins that a sure match is never another
// recording, what makes one likely and why, which copy is used, and that the
// read writes nothing and asks nobody.
//
// Run: npm test -- track-match

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const dir = mkdtempSync(join(tmpdir(), 'subwave-track-match-'));
process.env.STATE_DIR = dir;
process.env.ADMIN_USER = 'match-admin';
process.env.ADMIN_PASS = 'match-pass';

const express = (await import('express')).default;
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
await library.load();
const blocklist = await import('../src/music/blocklist.js');
await blocklist.load();
const held = await import('../src/music/held-rows.js');
const { matchTracks, MAX_CANDIDATES } = await import('../src/music/track-match.js');
const { TRACK_MATCH_MAX, trackMatchSchema } = await import('../src/schemas/track-match.js');
const { routeNeed } = await import('../src/access/scope-policy.js');
const { router } = await import('../src/routes/library/match.js');

type Match = import('../src/music/track-match.js').TrackMatch;
type Ask = import('../src/schemas/track-match.js').TrackMatchAsk;

const d = db.requireDb();
const app = express();
app.use(express.json({ limit: '600kb' }));
app.use(router);
const server = await listen(app);
const AUTH = { authorization: `Basic ${Buffer.from('match-admin:match-pass').toString('base64')}` };
const post = (body: unknown, headers: Record<string, string> = AUTH) =>
  fetch(`${server.url}/library/match`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

after(async () => { await server.close(); library.shutdown(); await removeTempDir(dir); });

interface Song { id: string; title: string; artist?: string | null; album?: string; sec?: number | null; explicit?: 'explicit' | 'clean'; bitRate?: number }
function put(...songs: Song[]) {
  for (const s of songs) {
    d.prepare('INSERT INTO tracks (id, title, artist, album, duration_sec, explicit_status, bit_rate) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(s.id, s.title, s.artist === undefined ? 'Bicep' : s.artist, s.album ?? 'Bicep', s.sec === undefined ? 269 : s.sec, s.explicit ?? null, s.bitRate ?? null);
  }
}
beforeEach(() => { d.exec('DELETE FROM tracks'); });

const ask = (title: string, over: Partial<Ask> = {}): Ask => ({ title, artist: 'Bicep', album: '', durationSec: 269, ...over });
const one = async (title: string, over: Partial<Ask> = {}) => (await matchTracks([ask(title, over)]))[0]!;
/** An answer in short: "sure glue", "likely glue:length", "missing". */
const said = (m: Match) => (m.match === 'sure' ? `sure ${m.track.id}` : m.match === 'likely' ? `likely ${m.candidates.map(c => `${c.track.id}:${c.reason}`).join(' ')}` : 'missing');
const find = async (title: string, over: Partial<Ask> = {}) => said(await one(title, over));

// ── Sure ────────────────────────────────────────────────────────────────────

test('what a tag adds without naming another recording leaves a match sure', async () => {
  put({ id: 'glue', title: 'Glue' });
  for (const title of [
    'Glue', 'GLUE', ' glue ', 'Glue (Original Mix)', 'Glue [Original Mix]', 'Glue - Original Mix', 'Glue (Album Version)', 'Glue (Radio Edit)',
    'Glue (Single Version)', 'Glue (Remastered)', 'Glue (2017 Remaster)', 'Glue - Remastered 2017', 'Glue - 2017 Remaster', 'Glue (Explicit)', 'Glue (WAV)',
    'Glue (320 kbps)', 'Glue (2017)', '01 - Glue', '1. Glue', 'Bicep - Glue', 'Bicep_-_Glue',
  ]) assert.equal(await find(title), 'sure glue', title);
});

test('the same holds when it is the library that adds it', async () => {
  for (const title of ['Glue (Original Mix)', 'Glue - 2017 Remaster', 'Bicep - Glue', '01 - Glue']) {
    d.exec('DELETE FROM tracks');
    put({ id: 'glue', title });
    assert.equal(await find('Glue'), 'sure glue', title);
  }
});

test('the same acts are sure in any order, however joined, and whichever field names them', async () => {
  put({ id: 'glue', title: 'Glue', artist: 'Bicep & Hammer' }, { id: 'x', title: 'X (feat. Clara La San)', artist: 'Bicep' }, { id: 'ewf', title: 'September', artist: 'Earth, Wind & Fire' });
  for (const artist of ['Bicep & Hammer', 'Hammer, Bicep', 'BICEP feat. Hammer', 'Bicep / Hammer', 'Bicep x Hammer']) assert.equal(await find('Glue', { artist }), 'sure glue', artist);
  for (const title of ['Glue (feat. Hammer)', 'Glue [ft. Hammer]', 'Glue feat. Hammer', 'Glue - feat. Hammer', 'Glue (feat. Hammer) (Original Mix)', 'Glue feat. Hammer (Original Mix)']) {
    assert.equal(await find(title), 'sure glue', title);
  }
  assert.equal(await find('X', { artist: 'Bicep feat. Clara La San' }), 'sure x');
  assert.equal(await find('X', { artist: 'Clara La San, Bicep' }), 'sure x');
  for (const artist of ['', 'Bicep']) assert.equal(await find('Bicep & Hammer - Glue', { artist }), 'sure glue', artist);
  assert.equal(await find('Bicep & Hammer - Glue', { artist: 'Unknown Artist' }), 'sure glue');
  assert.equal(await find('September', { artist: 'Earth, Wind and Fire' }), 'sure ewf');
});

test('accents and capitals do not count, and vowel marks do', async () => {
  put({ id: 'sig', title: 'Hoppípolla', artist: 'Sigur Rós' }, { id: 'kala', title: 'काला', artist: 'रवि' });
  assert.equal(await find('HOPPIPOLLA', { artist: 'Sigur Ros' }), 'sure sig');
  assert.equal(await find('काला', { artist: 'रवि' }), 'sure kala');
  assert.doesNotMatch(await find('कीला', { artist: 'रवि' }), /sure/);
});

test('a name with no letters is matched as it is spelt', async () => {
  put({ id: 'wink', title: ';)', artist: '!!!' });
  assert.equal(await find(';)', { artist: '!!!' }), 'sure wink');
  assert.equal(await find(':(', { artist: '!!!' }), 'missing');
  assert.equal(await find(';)', { artist: '???' }), 'missing');
});

test('lengths may differ by two seconds and no more', async () => {
  put({ id: 'glue', title: 'Glue' });
  for (const durationSec of [267, 268.4, 271]) assert.equal(await find('Glue', { durationSec }), 'sure glue');
  for (const durationSec of [266, 271.5, 362]) assert.equal(await find('Glue', { durationSec }), 'likely glue:length');
});

// ── Never sure ──────────────────────────────────────────────────────────────

test('another version is never sure, however well the lengths agree', async () => {
  put({ id: 'glue', title: 'Glue' });
  for (const title of [
    'Glue (Hammer Remix)', 'Glue (Live)', 'Glue - Live', 'Glue - Live at the Roxy', 'Glue (Extended Mix)', 'Glue (Instrumental)', 'Glue (Clean)', 'Glue (Acapella)', 'Glue (Dub)',
    'Glue (VIP)', 'Glue (Club Edit)', 'Glue (with Strings)', 'Glue (Live 2017)', 'Glue (Original Mix) (Live)', 'Glue (feat. Zed Quill) (Hammer Remix)', 'Glue feat. Zed Quill (Hammer Remix)',
    'Glue feat. Zed Quill - Live', 'Glue - feat. Zed Quill (Live)', 'Glue (Explicit) [Hammer Remix]',
  ]) assert.equal(await find(title), 'likely glue:version', title);
  d.exec('DELETE FROM tracks');
  put({ id: 'live', title: 'Glue (Live)' }, { id: 'remix', title: 'Glue feat. Zed Quill (Hammer Remix)' });
  assert.equal(await find('Glue'), 'likely live:version remix:version');
  assert.equal(await find('Glue (Live)'), 'sure live');
  assert.equal(await find('Glue (feat. Zed Quill) [Hammer Remix]'), 'sure remix');
  assert.match(await find('Glue (Hammer Remix)'), /^likely remix:artist/);
});

test('a version named inside a featured credit is still a version', async () => {
  put({ id: 'glue', title: 'Glue' }, { id: 'guest', title: 'Glue (feat. Zed Quill)' });
  for (const title of [
    'Glue feat. Zed Quill Instrumental', 'Glue ft. Zed Quill Clean', 'Glue feat. Zed Quill Hammer Remix', 'Glue_ft._Zed_Quill_Acapella',
    'Glue (feat. Zed Quill - Instrumental)', 'Glue (feat. Zed Quill Remix)', 'Glue [ft. Zed Quill Live]',
  ]) assert.equal(await find(title), 'likely glue:version guest:version', title);
  // A word the list does not know is part of the guest's name, so the acts differ.
  assert.doesNotMatch(await find('Glue feat. Zed Quill Sped Up'), /sure/);
});

test('a guest only one side names, or another guest, is never sure', async () => {
  // The real lengths: two recordings, 0.7 s apart.
  const plain: Song = { id: 'plain', title: 'Levitating', artist: 'Dua Lipa', sec: 204 };
  const guest: Song = { id: 'guest', title: 'Levitating (feat. DaBaby)', artist: 'Dua Lipa', sec: 203 };
  const withGuest: Array<[string, string]> = [['Levitating (feat. DaBaby)', 'Dua Lipa'], ['Levitating', 'Dua Lipa feat. DaBaby'], ['Levitating', 'Dua Lipa, DaBaby']];
  put(plain);
  for (const [title, artist] of withGuest) assert.equal(await find(title, { artist, durationSec: 203.064 }), 'likely plain:artist', `${artist} - ${title}`);
  assert.equal(await find('Levitating (feat. Madonna)', { artist: 'Dua Lipa', durationSec: 204 }), 'likely plain:artist');
  d.exec('DELETE FROM tracks');
  put(guest);
  assert.equal(await find('Levitating', { artist: 'Dua Lipa', durationSec: 203.808 }), 'likely guest:artist');
  assert.equal(await find('Levitating (feat. Madonna)', { artist: 'Dua Lipa', durationSec: 203 }), 'likely guest:artist');
  put(plain);
  assert.equal(await find('Levitating', { artist: 'Dua Lipa', durationSec: 203.808 }), 'sure plain');
  for (const [title, artist] of withGuest) {
    const m = await one(title, { artist, durationSec: 203.064 });
    assert.deepEqual(m.match === 'sure' && [m.track.id, m.copies], ['guest', 1], `${artist} - ${title}`);
  }
});

test('part of a credit is never sure, whether a band name or a collaboration', async () => {
  put({ id: 'ewf', title: 'September', artist: 'Earth, Wind & Fire' }, { id: 'glue', title: 'Glue', artist: 'Bicep & Hammer' }, { id: 'solo', title: 'Atlas' });
  for (const artist of ['Fire', 'Earth']) assert.equal(await find('September', { artist }), 'likely ewf:artist', artist);
  for (const artist of ['Bicep', 'Hammer', 'Zed Quill & Bicep']) assert.equal(await find('Glue', { artist }), 'likely glue:artist', artist);
  assert.equal(await find('Atlas', { artist: 'Bicep & Hammer' }), 'likely solo:artist');
});

test('an unknown artist is nobody, not an act in common', async () => {
  put({ id: 'rip', title: 'Glue', artist: '[Unknown Artist]', album: '[Unknown Album]' });
  for (const artist of ['Unknown Artist', 'unknown', 'Various Artists', 'Bicep']) assert.equal(await find('Glue', { artist }), 'likely rip:artist', artist);
});

test('a title many albums share is sure only on the album named', async () => {
  put({ id: 'a', title: 'Intro', album: 'Isles' }, { id: 'b', title: 'Intro', album: 'Chroma', sec: 270 });
  assert.equal(await find('Intro', { album: 'Isles' }), 'sure a');
  assert.equal(await find('Intro', { album: 'chroma' }), 'sure b');
  assert.equal(await find('Intro', { album: 'Isles (Deluxe Edition)' }), 'sure a');
  assert.equal(await find('Intro', { album: 'Isles (Vol. 2)' }), 'likely a:album b:album');
  assert.equal(await find('Intro'), 'likely a:album b:album');
  assert.equal(await find('Intro', { album: 'Glue EP' }), 'likely a:album b:album');
  for (const title of ['Interlude', 'Untitled', 'Track 01', 'Skit 2', 'Allegro', 'II. Adagio ma non troppo']) {
    d.exec('DELETE FROM tracks');
    put({ id: 'one', title, album: 'Isles' });
    assert.equal(await find(title), 'likely one:album', title);
    assert.equal(await find(title, { album: 'Isles' }), 'sure one', title);
  }
  // Two on one album: nothing says which.
  put({ id: 'two', title: 'II. Adagio ma non troppo', album: 'Isles' });
  assert.equal(await find('II. Adagio ma non troppo', { album: 'Isles' }), 'likely one:album two:album');
  // The word alone is what is shared, not every title holding it.
  d.exec('DELETE FROM tracks');
  put({ id: 'own', title: 'Intro to Bicep' });
  assert.equal(await find('Intro to Bicep'), 'sure own');
});

test('two different numbers in front of a title, or a sharp and a natural key, are never sure', async () => {
  put({ id: 'one', title: '1. Allegro', album: 'Isles' }, { id: 'c', title: 'Prelude in C Minor' }, { id: 'cs', title: 'Nocturne in C♯ Minor' }, { id: 'ef', title: 'Waltz in E♭' });
  assert.equal(await find('3. Allegro', { album: 'Isles' }), 'likely one:title');
  assert.equal(await find('01 - Allegro', { album: 'Isles' }), 'sure one');
  assert.doesNotMatch(await find('Prelude in C# Minor'), /sure/);
  assert.doesNotMatch(await find('Nocturne in C Minor'), /sure/);
  assert.doesNotMatch(await find('Waltz in E'), /sure/);
  for (const title of ['Nocturne in C# Minor', 'Nocturne in C-Sharp Minor', 'Nocturne in C sharp minor']) assert.equal(await find(title), 'sure cs', title);
});

test('a number or a year that is part of the title counts', async () => {
  put({ id: 'm', title: 'Movement - 1984' }, { id: 'n', title: '99 Problems' }, { id: 'y', title: '(2007)' });
  assert.equal(await find('Movement - 1984'), 'sure m');
  assert.doesNotMatch(await find('Movement'), /sure/);
  assert.doesNotMatch(await find('Problems'), /sure/);
  assert.equal(await find('(2007)'), 'sure y');
});

test('the same title by someone else is not a match', async () => {
  put({ id: 'glue', title: 'Glue' });
  assert.equal(await find('Glue', { artist: 'Zed Quill' }), 'missing');
  assert.equal(await find('Glue', { artist: 'Various Artists' }), 'likely glue:artist');
});

// ── Likely ──────────────────────────────────────────────────────────────────

test('each reason says in words what to look at', async () => {
  put({ id: 'glue', title: 'Glue' }, { id: 'untimed', title: 'Atlas', sec: null }, { id: 'nobody', title: 'Aura', artist: null });
  const why = async (title: string, over: Partial<Ask> = {}) => {
    const m = await one(title, over);
    assert.equal(m.match, 'likely', title);
    return m.match === 'likely' ? [m.candidates[0]!.reason, m.candidates[0]!.why] : [];
  };
  assert.deepEqual(await why('Glue', { durationSec: 362 }), ['length', "Yours is 6:02, the station's is 4:29"]);
  assert.deepEqual(await why('Glue', { durationSec: null }), ['no-length', 'Your track has no length']);
  assert.deepEqual(await why('Atlas'), ['no-length', "The station doesn't know its length"]);
  assert.deepEqual(await why('Glue (Live)'), ['version', 'The titles name different versions']);
  assert.deepEqual(await why('Glues'), ['title', 'The titles are written differently']);
  assert.deepEqual(await why('Glue', { artist: 'Bisep' }), ['artist', 'The artists are credited differently']);
  for (const artist of ['', 'Unknown Artist', 'Various Artists']) assert.deepEqual(await why('Glue', { artist }), ['artist', 'Your track has no artist']);
  assert.deepEqual(await why('Aura'), ['artist', 'The station has no artist for it']);
  put({ id: 'intro', title: 'Intro' }, { id: 'tagged', title: 'Opal', explicit: 'clean' });
  assert.deepEqual(await why('Intro'), ['album', "Many albums have a track with this title, and the album doesn't settle which"]);
  assert.deepEqual(await why('Opal (Explicit)'), ['explicit', "One is explicit and the other isn't"]);
});

test('without an artist, a length that differs rules a title out', async () => {
  put({ id: 'glue', title: 'Glue' });
  assert.equal(await find('Glue', { artist: '', durationSec: 180 }), 'missing');
  assert.equal(await find('Glue', { artist: '', durationSec: null }), 'likely glue:artist');
});

test('a title and an artist both misspelt are missing', async () => {
  put({ id: 'glue', title: 'Glue' });
  assert.equal(await find('Glues', { artist: 'Bisep' }), 'missing');
});

test('candidates are at most three, and one of the right length comes first', async () => {
  put({ id: 'a', title: 'Glue' }, { id: 'b', title: 'Glue (Extended Mix)', sec: 362 }, { id: 'c', title: 'Glue (Dub)', sec: 300 }, { id: 'e', title: 'Glue (Live)', sec: 420 });
  const m = await one('Glue', { durationSec: 362 });
  assert.equal(m.match === 'likely' && m.candidates.length, MAX_CANDIDATES);
  assert.equal(m.match === 'likely' && m.candidates[0]!.track.id, 'b');
});

test('a big run of near names keeps the best of them', async () => {
  put(...Array.from({ length: 200 }, (_, i) => ({ id: `n${String(i).padStart(3, '0')}`, title: `Opus Number ${i + 100}`, sec: 500 - i })));
  assert.match(await find('Opus Number 299x', { durationSec: 301 }), /^likely n199:title/);
});

test('a name in one script finds it in another', async () => {
  put({ id: 'kino', title: 'Звезда', artist: 'Кино' });
  assert.equal(await find('Zvezda', { artist: 'Кино' }), 'likely kino:title');
});

// ── Copies ──────────────────────────────────────────────────────────────────

test('of several copies it takes the one on the album named, and counts them', async () => {
  put({ id: 'a', title: 'Glue', album: 'Summer Hits' }, { id: 'b', title: 'Glue', album: 'Bicep' }, { id: 'c', title: 'Glue', album: 'Glue EP' });
  const m = await one('Glue', { album: 'bicep' });
  assert.deepEqual(m.match === 'sure' && [m.track.id, m.copies], ['b', 3]);
});

test('then the title as written, the closest length, the plain edition and the better file', async () => {
  put({ id: 'a', title: 'Glue (Radio Edit)' }, { id: 'b', title: 'Glue' });
  assert.equal(await find('Glue (Radio Edit)'), 'sure a');
  assert.equal(await find('Glue'), 'sure b');
  d.exec('DELETE FROM tracks');
  put({ id: 'a', title: 'Glue', sec: 271 }, { id: 'b', title: 'Glue', sec: 270 });
  assert.equal(await find('Glue'), 'sure b');
  d.exec('DELETE FROM tracks');
  put({ id: 'a', title: 'Glue', album: 'Bicep (Deluxe Edition)' }, { id: 'b', title: 'Glue', album: 'Bicep' });
  assert.equal(await find('Glue'), 'sure b');
  d.exec('DELETE FROM tracks');
  put({ id: 'a', title: 'Glue', bitRate: 128 }, { id: 'b', title: 'Glue', bitRate: 320 }, { id: 'c', title: 'Glue' });
  assert.equal(await find('Glue'), 'sure b');
});

test('an explicit and a clean copy are the operator\'s to choose between', async () => {
  put({ id: 'a', title: 'Glue', explicit: 'explicit' }, { id: 'b', title: 'Glue', explicit: 'clean' });
  assert.equal(await find('Glue'), 'likely a:explicit b:explicit');
  d.exec("DELETE FROM tracks WHERE id = 'a'");
  assert.equal(await find('Glue'), 'sure b');
  assert.equal(await find('Glue (Explicit)'), 'likely b:explicit');
  // The title says it where the tag does not, and a radio edit is the clean one.
  put({ id: 'c', title: 'Glue (Explicit)' });
  assert.equal(await find('Glue'), 'likely b:explicit c:explicit');
  d.exec('DELETE FROM tracks');
  put({ id: 'e', title: 'Glue', explicit: 'explicit' });
  assert.equal(await find('Glue (Radio Edit)'), 'likely e:explicit');
  assert.equal(await find('Glue (Explicit)'), 'sure e');
  assert.equal(await find('Glue'), 'sure e');
});

test('a joint credit never settles between two acts\' own songs of one name', async () => {
  put({ id: 'a', title: 'Intro', artist: 'Bicep' }, { id: 'b', title: 'Intro', artist: 'Hammer' });
  assert.match(await find('Intro', { artist: 'Bicep & Hammer' }), /^likely .*:artist .*:artist$/);
});

// ── The library and the route ───────────────────────────────────────────────

test('answers keep the order asked, a repeat included, and an empty library finds nothing', async () => {
  put({ id: 'glue', title: 'Glue' }, { id: 'atlas', title: 'Atlas' });
  assert.deepEqual((await matchTracks([ask('Atlas'), ask('Nowhere At All'), ask('Glue'), ask('Atlas')])).map(said), ['sure atlas', 'missing', 'sure glue', 'sure atlas']);
  d.exec('DELETE FROM tracks');
  assert.deepEqual((await matchTracks([ask('Glue')])).map(said), ['missing']);
});

test('it reads the whole library, page after page', async () => {
  const insert = d.prepare('INSERT INTO tracks (id, title, artist, album, duration_sec) VALUES (?, ?, ?, ?, ?)');
  d.transaction(() => { for (let i = 0; i < 1600; i++) insert.run(`s${i}`, `Song ${i} of many`, `Act ${i % 40}`, 'A', 200); })();
  const found = await matchTracks(Array.from({ length: TRACK_MATCH_MAX }, (_, i) => ask(`Song ${i * 3} of many`, { artist: `Act ${(i * 3) % 40}`, durationSec: 200 })));
  assert.deepEqual(found.map(said), found.map((_, i) => `sure s${i * 3}`));
});

test('it lets other work run inside a page, where one act\'s near names are slow to compare', async () => {
  // All in one page, so the read's own pause between pages cannot pass this.
  const words = ['love', 'night', 'sun', 'fire', 'dance', 'blue', 'rain', 'gold'];
  const name = (i: number) => [i % 8, (i >> 3) % 8, (i >> 6) % 8].map(n => words[n]).join(' ');
  put(...Array.from({ length: 480 }, (_, i) => ({ id: `w${i}`, title: name(i) })));
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 0);
  try { await matchTracks(Array.from({ length: TRACK_MATCH_MAX }, (_, i) => ask(`${name(i)} x`))); } finally { clearInterval(timer); }
  assert.ok(ticks > 8, `${ticks} timer ticks`);
});

test('a never-play track matches and says so; the archive and a held row do not', async () => {
  put({ id: 'glue', title: 'Glue' }, { id: 'arch', title: '14-00', artist: '', album: '' }, { id: 'held', title: 'Atlas' });
  await blocklist.add({ type: 'track', id: 'glue', name: 'Glue', artist: 'Bicep', album: 'Bicep' });
  try {
    const m = await one('Glue');
    assert.ok(m.match === 'sure' && m.track.blockedBy);
  } finally { await blocklist.remove('track', 'glue'); }
  assert.equal(await find('14-00', { artist: '' }), 'missing');
  assert.equal(await find('Atlas'), 'sure held');
  held.recordHeldRows(['held']);
  try { assert.equal(await find('Atlas'), 'missing'); } finally { held.recordHeldRows([]); }
});

test('the route answers Library rows with their likes, and how many tracks it knows', async () => {
  put({ id: 'glue', title: 'Glue' });
  const res = await post({ tracks: [{ title: 'Glue', artist: 'Bicep', durationSec: 269 }, { title: 'Glue', artist: 'Bicep' }, { title: 'Nowhere At All' }] });
  assert.equal(res.status, 200);
  const body = await res.json() as { library: number; tracks: Array<Record<string, any>> };
  assert.equal(body.library, 1);
  assert.deepEqual(body.tracks.map(t => t.match), ['sure', 'likely', 'missing']);
  const row = body.tracks[0]!.track;
  assert.deepEqual([row.id, row.duration, row.blockedBy, row.likeCount, row.likedByOperator, body.tracks[0]!.copies], ['glue', 269, null, 0, false, 1]);
  assert.equal(body.tracks[1]!.candidates[0].track.likeCount, 0);
});

test('a body it cannot use is refused, naming the track', async () => {
  const error = async (body: unknown) => { const r = await post(body); return [r.status, ((await r.json()) as { error: string }).error] as const; };
  const [status, message] = await error({ tracks: [{ title: 'Glue' }, { title: ' ' }] });
  assert.equal(status, 400);
  assert.match(message, /tracks\.1\.title.*required/);
  for (const body of [{}, [], { tracks: [] }, { tracks: 'Glue' }, { tracks: [null] }, { tracks: [{ title: 'Glue', durationSec: '269' }] }, { tracks: [{ title: 'Glue', durationSec: -1 }] }]) {
    assert.equal((await error(body))[0], 400, JSON.stringify(body));
  }
  const many = (n: number) => ({ tracks: Array.from({ length: n }, (_, i) => ({ title: `Song ${i}` })) });
  assert.equal((await post(many(TRACK_MATCH_MAX))).status, 200);
  assert.equal((await error(many(TRACK_MATCH_MAX + 1)))[0], 400);
});

test('missing fields read as unknown, a zero length too, and long text is cut', () => {
  const read = trackMatchSchema.parse({ tracks: [{ title: 'x'.repeat(900), artist: null, durationSec: 0, path: '/music/x.mp3' }] }).tracks[0]!;
  assert.deepEqual(read, { title: 'x'.repeat(300), artist: '', album: '', durationSec: null });
});

test('it needs the admin password or an admin token', async () => {
  assert.equal((await post({ tracks: [{ title: 'Glue' }] }, {})).status, 401);
  assert.equal(routeNeed({ method: 'POST', path: '/library/match', onAir: false }), 'admin');
});

test('it writes nothing and asks nobody', async () => {
  put({ id: 'glue', title: 'Glue' }, { id: 'live', title: 'Glue (Live)' });
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: unknown) => { calls.push(String(url)); throw new Error('no network here'); }) as typeof fetch;
  const before = d.prepare('SELECT total_changes() AS n').get();
  try { await matchTracks([ask('Glue'), ask('Glue (Dub)'), ask('Nowhere At All')]); } finally { globalThis.fetch = real; }
  assert.deepEqual(calls, []);
  assert.deepEqual(d.prepare('SELECT total_changes() AS n').get(), before);
});
