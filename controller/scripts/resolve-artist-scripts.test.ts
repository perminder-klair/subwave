// subsonic.resolveArtist reads a name in any script. Its fold once kept only
// a-z and 0-9, so a name written wholly in another script ("坂本龍一", "Кино",
// "ਦਿਲਜੀਤ ਦੋਸਾਂਝ") folded to nothing and the lookup gave up before it asked the
// server: an artist request, the operator's "latest by" queue block and the
// picker's recent-by-artist tool all came back empty. Here the server is a fake
// Navidrome on fetch, so each case says what was asked and what came back.
//
// Run: `npm test -- resolve-artist-scripts`.
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

process.env.NAVIDROME_URL = 'http://artist-scripts-fixture.invalid';
const subsonic = await import('../src/music/subsonic.js');

type Song = { id: string; title: string; artist: string; album: string; path: string };
type Album = { id: string; name: string; year: number; songs: Song[] };
type Artist = { id: string; name: string; albums?: Album[] };

// Whole-name search by default: every artist whose name holds the query, in
// the library's order, the raw strings compared as they arrive (no Unicode
// normalisation, like a server that stores NFC and matches bytes).
function fakeNavidrome(t: TestContext, artists: Artist[], search?: (query: string) => Artist[]) {
  const searches: string[] = [];
  const endpoints: string[] = [];
  const answer = (body: object) => Response.json({ 'subsonic-response': { status: 'ok', ...body } });
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(String(input));
    const endpoint = url.pathname.split('/').pop()!;
    endpoints.push(endpoint);
    if (endpoint === 'search3') {
      const query = url.searchParams.get('query') ?? '';
      searches.push(query);
      const hits = search ? search(query) : artists.filter((a) => a.name.toLowerCase().includes(query.toLowerCase()));
      return answer({ searchResult3: { artist: hits.map(({ id, name }) => ({ id, name })) } });
    }
    if (endpoint === 'getArtist') {
      const a = artists.find((x) => x.id === url.searchParams.get('id'));
      return answer({ artist: a && { id: a.id, name: a.name, album: (a.albums ?? []).map(({ id, name, year }) => ({ id, name, year })) } });
    }
    if (endpoint === 'getAlbum') {
      const album = artists.flatMap((a) => a.albums ?? []).find((x) => x.id === url.searchParams.get('id'));
      return answer({ album: album && { id: album.id, name: album.name, song: album.songs } });
    }
    throw new Error(`unexpected endpoint ${endpoint}`);
  });
  return { searches, endpoints };
}

const decoy: Artist = { id: 'queen', name: 'Queen' };

test('a name in any script resolves on its exact search', async (t) => {
  const names = [
    '坂本龍一', // Han
    '嵐', // one character
    'Кино', // Cyrillic
    'ਦਿਲਜੀਤ ਦੋਸਾਂਝ', // Gurmukhi: vowel signs are marks
    'श्रेया घोषाल', // Devanagari: virama and vowel signs
    'บอดี้สแลม', // Thai: vowel and tone marks
    'ゆず', // kana: NFD splits the voiced mark off ず
    '방탄소년단', // Hangul: NFD splits each syllable into jamo
    'Ελευθερία Αρβανιτάκη', // Greek
  ];
  for (const name of names) {
    await t.test(name, async (t) => {
      const artist = { id: `id-${name}`, name };
      const fake = fakeNavidrome(t, [decoy, artist], () => [decoy, artist]);
      assert.equal((await subsonic.resolveArtist(name))?.id, artist.id);
      assert.deepEqual(fake.searches, [name], 'found on the exact search, before any per-word search');
    });
  }
});

test('both sides fold the same way: case, Greek accents and NFD input', async (t) => {
  const greek = { id: 'greek', name: 'Ελευθερία Αρβανιτάκη' };
  const hangul = { id: 'hangul', name: '방탄소년단' };
  const kana = { id: 'kana', name: 'ゆず' };
  fakeNavidrome(t, [decoy, greek, hangul, kana], () => [decoy, greek, hangul, kana]);
  assert.equal((await subsonic.resolveArtist('ΕΛΕΥΘΕΡΙΑ ΑΡΒΑΝΙΤΑΚΗ'))?.id, 'greek');
  assert.equal((await subsonic.resolveArtist('방탄소년단'.normalize('NFD')))?.id, 'hangul');
  assert.equal((await subsonic.resolveArtist('ゆず'.normalize('NFD')))?.id, 'kana');
});

test('vowel signs, the nukta and voiced marks still tell two names apart', async (t) => {
  // Each pair differs only by marks. The look-alike comes first in the answer,
  // so a fold that dropped the marks would return it.
  const pairs: Array<[asked: string, lookAlike: string]> = [
    ['ਦਲਜੀਤ', 'ਦਿਲਜੀਤ'], // Daljit, Diljit
    ['कबीर', 'कबर'],
    ['क\u093Cव्वाली', 'कव्वाली'], // with and without the nukta
    ['บอดี้สแลม', 'บอดสแลม'],
    ['ゆず', 'ゆす'],
  ];
  for (const [asked, lookAlike] of pairs) {
    await t.test(asked, async (t) => {
      const wanted = { id: 'wanted', name: asked };
      const other = { id: 'look-alike', name: lookAlike };
      fakeNavidrome(t, [other, wanted], () => [other, wanted]);
      assert.equal((await subsonic.resolveArtist(asked))?.id, 'wanted');
    });
  }
});

test('a per-word search sends each word as the library writes it, one character is not a word', async (t) => {
  // The exact search finds nothing for NFD input on a byte-matching server, so
  // the words are searched: recomposed, and the fuzzy rank takes the hit.
  const band = { id: 'band', name: '아이유 밴드' };
  const fake = fakeNavidrome(t, [band]);
  const asked = '아이유 밴드'.normalize('NFD');
  assert.equal((await subsonic.resolveArtist(asked))?.id, 'band');
  assert.deepEqual(fake.searches, [asked, '아이유', '밴드']);

  // A character outside the BMP is two UTF-16 units but one character.
  const spaced = fakeNavidrome(t, [], () => []);
  assert.equal(await subsonic.resolveArtist('𠮷 野家 嵐'), null);
  assert.deepEqual(spaced.searches, ['𠮷 野家 嵐', '野家'], 'only the two-character word is searched on its own');
});

test('a name made only of symbols reaches the exact search and matches only itself', async (t) => {
  const bang = { id: 'bang', name: '!!!' };
  const huh = { id: 'huh', name: '???' };
  const star = { id: 'star', name: '★' };

  const found = fakeNavidrome(t, [huh, bang], () => [huh, bang]);
  assert.equal((await subsonic.resolveArtist('!!!'))?.id, 'bang');
  assert.deepEqual(found.searches, ['!!!'], 'one exact search, no per-word search');

  const absent = fakeNavidrome(t, [huh, star], () => [huh, star]);
  assert.equal(await subsonic.resolveArtist('!!!'), null, 'two names that fold to nothing are not one name');
  assert.deepEqual(absent.searches, ['!!!']);

  const blank = fakeNavidrome(t, [bang]);
  assert.equal(await subsonic.resolveArtist('   '), null);
  assert.deepEqual(blank.searches, [], 'an empty name still asks nothing');
});

test('a name never matches one that folds to nothing', async (t) => {
  const kino = { id: 'kino', name: 'Кино' };
  const bang = { id: 'bang', name: '!!!' };
  const sakamoto = { id: 'sakamoto', name: '坂本龍一' };
  fakeNavidrome(t, [kino, bang, sakamoto], () => [kino, bang, sakamoto]);
  assert.equal(await subsonic.resolveArtist('Kino'), null);
  assert.equal(await subsonic.resolveArtist('Ryuichi Sakamoto'), null);
  assert.equal(await subsonic.resolveArtist('Мумий Тролль'), null);
});

test('names that resolved before resolve the same way, with the same searches', async (t) => {
  await t.test('accents aside', async (t) => {
    const fake = fakeNavidrome(t, [{ id: 'bey', name: 'Beyoncé' }], () => [{ id: 'bey', name: 'Beyoncé' }]);
    assert.equal((await subsonic.resolveArtist('Beyonce'))?.id, 'bey');
    assert.deepEqual(fake.searches, ['Beyonce']);
  });
  await t.test('a spelling variance, through the per-word search', async (t) => {
    const sikander = { id: 'sikander', name: 'Sikander Kahlon' };
    const fake = fakeNavidrome(t, [sikander], (q) => (q === 'kahlon' ? [sikander] : []));
    assert.equal((await subsonic.resolveArtist('Sikandar Kahlon'))?.id, 'sikander');
    assert.deepEqual(fake.searches, ['Sikandar Kahlon', 'sikandar', 'kahlon']);
  });
  await t.test('punctuation', async (t) => {
    const fake = fakeNavidrome(t, [{ id: 'acdc', name: 'AC/DC' }], () => [{ id: 'acdc', name: 'AC/DC' }]);
    assert.equal((await subsonic.resolveArtist('AC DC'))?.id, 'acdc');
    assert.deepEqual(fake.searches, ['AC DC']);
  });
  await t.test('a Latin name written beside another script', async (t) => {
    const bts = { id: 'bts', name: 'BTS (방탄소년단)' };
    fakeNavidrome(t, [bts], () => [bts]);
    assert.equal((await subsonic.resolveArtist('BTS'))?.id, 'bts');
  });
  await t.test('a different name stays apart', async (t) => {
    const fake = fakeNavidrome(t, [{ id: 'blake', name: 'Blake' }], () => [{ id: 'blake', name: 'Blake' }]);
    assert.equal(await subsonic.resolveArtist('Drake'), null);
    assert.deepEqual(fake.searches, ['Drake', 'drake']);
  });
});

test('getRecentSongsByArtist answers a name in any script, newest release first', async (t) => {
  const song = (id: string, album: string): Song => ({ id, title: id, artist: '坂本龍一', album, path: `坂本龍一/${album}/${id}.flac` });
  const sakamoto: Artist = {
    id: 'sakamoto',
    name: '坂本龍一',
    albums: [
      { id: 'older', name: 'B-2 Unit', year: 1980, songs: [song('riot', 'B-2 Unit')] },
      { id: 'newer', name: 'async', year: 2017, songs: [song('andata', 'async'), song('solari', 'async')] },
    ],
  };
  const kino: Artist = {
    id: 'kino',
    name: 'Кино',
    albums: [{ id: 'gruppa', name: 'Группа крови', year: 1988, songs: [{ id: 'krovi', title: 'Группа крови', artist: 'Кино', album: 'Группа крови', path: 'Кино/krovi.flac' }] }],
  };
  const fake = fakeNavidrome(t, [sakamoto, kino]);

  const songs = await subsonic.getRecentSongsByArtist('坂本龍一', { albums: 2, count: 10 });
  assert.deepEqual(songs.map((s: Song) => s.id), ['andata', 'solari', 'riot']);
  assert.deepEqual(fake.endpoints, ['search3', 'getArtist', 'getAlbum', 'getAlbum']);

  assert.deepEqual((await subsonic.getRecentSongsByArtist('КИНО')).map((s: Song) => s.id), ['krovi'], 'the listener\'s casing');
  assert.deepEqual(await subsonic.getRecentSongsByArtist('ਦਿਲਜੀਤ ਦੋਸਾਂਝ'), [], 'an artist the library lacks');
});
