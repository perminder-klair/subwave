// The operator Library's Albums and Artists views (routes/library/catalogue.ts
// over music/library-catalogue.ts): one row per album and per artist in the
// library mirror, paged and sorted from one cached pass that reads covering
// indexes only (#1937), and an album page in the record's running order, read
// from a fake Subsonic server on a real socket: the order POST /dj/queue-block
// queues in.
//
// Run: npm test -- library-catalogue

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const dir = mkdtempSync(join(tmpdir(), 'subwave-library-catalogue-'));
process.env.STATE_DIR = dir;
process.env.ADMIN_USER = 'catalogue-admin';
process.env.ADMIN_PASS = 'catalogue-pass';

const { config } = await import('../src/config.js');
const express = (await import('express')).default;
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
await library.load();
const blocklist = await import('../src/music/blocklist.js');
await blocklist.load();
const catalogue = await import('../src/music/library-catalogue.js');
const likes = await import('../src/broadcast/likes.js');
const { router } = await import('../src/routes/library/catalogue.js');

const d = db.requireDb();

// ── The library ─────────────────────────────────────────────────────────────

const T = (day: string) => `${day}T00:00:00.000Z`;
function track(id: string, o: Record<string, unknown>) {
  const r: Record<string, unknown> = { id, ...o };
  for (const k of ['genres', 'moods']) if (Array.isArray(r[k])) r[k] = JSON.stringify(r[k]);
  const keys = Object.keys(r);
  d.prepare(`INSERT INTO tracks (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => r[k]));
}

const blue = { album: 'Blue Lines', album_id: 'al-blue', album_artist: 'Massive', album_artist_id: 'ar-mass', artist_id: 'ar-mass' };
const mezz = { album: 'Mezzanine', album_id: 'al-mezz', album_artist: 'Massive', album_artist_id: 'ar-mass', artist_id: 'ar-mass', artist: 'Massive', year: 1998 };
const comp = { album: 'Now 10', album_id: 'al-comp', album_artist: 'Various Artists', album_artist_id: 'ar-va', year: 2001 };
const abba = { album: 'arrival', album_id: 'al-abba', album_artist: 'Abba', album_artist_id: 'ar-abba', artist: 'Abba', artist_id: 'ar-abba', year: 1976 };

track('b1', { ...blue, title: 'Safe', artist: 'Massive', year: 1991, duration_sec: 300, tagged_at: T('2026-01-03'), genres: ['trip hop', 'electronic'], moods: ['dark', 'night'] });
// A guest credit on the host's own id: it must not rename the artist.
track('b2', { ...blue, title: 'One Love', artist: 'Massive feat. Horace', year: 1991, duration_sec: 280, tagged_at: T('2026-01-05'), genres: ['trip hop'], moods: ['dark'] });
// Untagged, and an older year than its siblings.
track('b3', { ...blue, title: 'Blue', artist: 'Massive', year: 1990, duration_sec: 200, genres: ['dub'] });
// One unknown length: the album's total is unknown, not short.
track('m1', { ...mezz, title: 'Angel', tagged_at: T('2026-02-01'), genres: ['trip hop'], moods: ['dark'] });
track('m2', { ...mezz, title: 'Teardrop', duration_sec: 330, tagged_at: T('2026-02-02'), genres: ['trip hop'], moods: ['calm'] });
track('c1', { ...comp, title: 'Karma', artist: 'Massive', artist_id: 'ar-mass', duration_sec: 240, tagged_at: T('2026-01-10'), genres: ['electronic'], moods: ['warm'] });
// A joint credit: the music server gives it an artist id of its own, which leads no album.
track('c2', { ...comp, title: 'Zed Song', artist: 'Zed & Yoko', artist_id: 'ar-joint', duration_sec: 200, tagged_at: T('2026-01-10'), genres: ['pop'], moods: ['warm'] });
track('c3', { ...comp, title: 'Waterloo', artist: 'Abba', artist_id: 'ar-abba', duration_sec: 180, tagged_at: T('2026-01-10'), genres: ['pop'], moods: ['warm'] });
track('a1', { ...abba, title: 'Dancing', duration_sec: 230, tagged_at: T('2025-12-01'), genres: ['pop', 'disco'], moods: ['warm'] });
track('a2', { ...abba, title: 'Money', duration_sec: 190, tagged_at: T('2025-12-02'), genres: ['pop'], moods: ['warm'] });
// No walk has stamped an album id or an album artist on this row: an artist's track, on no album.
track('x1', { title: 'Loose One', artist: 'Zed', artist_id: 'ar-zed', album: 'Loose', year: 2010, duration_sec: 100, genres: ['pop'] });
// The station's own hourly mixdown, indexed by an old tagger (#273).
track('arch', { title: '14-00', album_id: 'al-arch', artist_id: 'ar-arch', duration_sec: 3600 });

// ── The music server ────────────────────────────────────────────────────────

const song = (id: string, title: string, o: Record<string, unknown> = {}) =>
  ({ id, title, artist: 'Massive', album: 'Blue Lines', albumId: 'al-blue', artistId: 'ar-mass', ...o });
const fake = { asked: [] as string[] };
const nd = await listen((req, res) => {
  const u = new URL(req.url || '/', 'http://x');
  const id = u.searchParams.get('id') || '';
  if (u.pathname !== '/rest/getAlbum') { res.writeHead(404); return res.end(); }
  fake.asked.push(id);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  if (id !== 'al-blue') {
    return res.end('{"subsonic-response":{"status":"failed","error":{"code":70,"message":"not found"}}}');
  }
  res.end(JSON.stringify({
    'subsonic-response': {
      status: 'ok',
      album: {
        id,
        // Out of order, as a server may answer: disc 2 first, then disc 1.
        song: [
          song('b3', 'Blue', { discNumber: 2, track: 1, duration: 200 }),
          song('b1', 'Safe', { discNumber: 1, track: 2, duration: 300 }),
          // On the server, not walked into the mirror yet, and with no disc tag.
          song('b-new', 'Brand New', { track: 3, year: 1991, duration: 150, genres: [{ name: 'trip hop' }] }),
          song('b2', 'One Love', { artist: 'Massive feat. Horace', discNumber: 1, track: 1, duration: 280 }),
          { id: 'mix', title: '14-00', path: 'archive/2026-01-01/14-00.mp3' },
        ],
      },
    },
  }));
});
nd.server.unref();
config.navidrome.url = nd.url;

const app = express();
app.use(router);
const { server, url: base } = await listen(app);
server.unref();
after(async () => { db.close(); await removeTempDir(dir); });

const auth = { Authorization: `Basic ${Buffer.from('catalogue-admin:catalogue-pass').toString('base64')}` };
async function get<T = any>(path: string, status = 200): Promise<T> {
  const r = await fetch(`${base}${path}`, { headers: auth });
  assert.equal(r.status, status, path);
  return await r.json() as T;
}
const ids = (rows: Array<{ id: string }>) => rows.map(r => r.id);

beforeEach(async () => {
  d.exec('DELETE FROM plays');
  for (const e of blocklist.list()) await blocklist.remove(e.type, e.id);
  for (const r of blocklist.listRules()) await blocklist.removeRule(r.id);
  catalogue._resetCatalogueCache();
  fake.asked = [];
});

function play(trackId: string) {
  db.recordPlay({ trackId, title: 't', artist: 'a', album: 'b', playedAt: new Date().toISOString(), source: 'dj', requestedBy: null, showId: null, showName: null } as any);
}

// ── Admin only ──────────────────────────────────────────────────────────────

test('every route is admin-only', async () => {
  for (const path of ['/library/albums', '/library/albums/al-blue', '/library/artists', '/library/artists/ar-mass']) {
    assert.equal((await fetch(`${base}${path}`)).status, 401, path);
  }
  assert.deepEqual(fake.asked, [], 'an unauthenticated ask never reaches the music server');
});

// ── Albums ──────────────────────────────────────────────────────────────────

test('one row per album, newest tagged first, with its totals and a cover id', async () => {
  const { total, rows } = await get('/library/albums');
  assert.equal(total, 4, 'the station archive and the row with no album id are no album');
  assert.deepEqual(ids(rows), ['al-mezz', 'al-comp', 'al-blue', 'al-abba']);
  assert.deepEqual(rows[2], {
    id: 'al-blue', name: 'Blue Lines', artist: 'Massive', artistId: 'ar-mass',
    year: 1991, trackCount: 3, durationSec: 780, coverId: 'b1', blockedCount: 0,
    taggedAt: T('2026-01-05'),
  });
  assert.equal(rows[0].durationSec, null, 'one unknown length leaves the total unknown');
  assert.deepEqual(
    { artist: rows[1].artist, artistId: rows[1].artistId },
    { artist: 'Various Artists', artistId: 'ar-va' },
    'a compilation is its album artist\'s, not its first track\'s',
  );
});

test('albums page with the browse clamps', async () => {
  const page = await get('/library/albums?limit=2&offset=1');
  assert.equal(page.total, 4);
  assert.deepEqual(ids(page.rows), ['al-comp', 'al-blue']);
  assert.equal((await get('/library/albums?limit=999')).rows.length, 4);
  assert.equal((await get('/library/albums?limit=0')).rows.length, 1);
  assert.deepEqual(ids((await get('/library/albums?offset=-5&limit=1')).rows), ['al-mezz']);
  assert.deepEqual((await get('/library/albums?offset=50')).rows, []);
});

test('albums sort by name, artist and year; an unknown sort is the default', async () => {
  const order = async (sort: string) => ids((await get(`/library/albums?sort=${sort}`)).rows);
  // Case aside: "arrival" files under A.
  assert.deepEqual(await order('name'), ['al-abba', 'al-blue', 'al-mezz', 'al-comp']);
  // An artist's records oldest first.
  assert.deepEqual(await order('artist'), ['al-abba', 'al-blue', 'al-mezz', 'al-comp']);
  assert.deepEqual(await order('year'), ['al-comp', 'al-mezz', 'al-blue', 'al-abba']);
  assert.deepEqual(await order('recent'), ['al-mezz', 'al-comp', 'al-blue', 'al-abba']);
  assert.deepEqual(await order('__proto__'), ['al-mezz', 'al-comp', 'al-blue', 'al-abba']);
});

test('q finds an album by its name or its artist\'s, case aside', async () => {
  const found = async (q: string) => get(`/library/albums?sort=name&q=${encodeURIComponent(q)}`);
  assert.deepEqual(ids((await found('massive')).rows), ['al-blue', 'al-mezz']);
  assert.deepEqual(ids((await found('ARRIV')).rows), ['al-abba']);
  assert.deepEqual(await found('nothing here'), { total: 0, rows: [] });
});

test('blockedCount counts what the never-play list keeps off, and moves with the list at once', async () => {
  const counts = async () => Object.fromEntries((await get('/library/albums')).rows.map((r: any) => [r.id, r.blockedCount]));
  assert.deepEqual(await counts(), { 'al-blue': 0, 'al-mezz': 0, 'al-comp': 0, 'al-abba': 0 });
  await blocklist.add({ type: 'track', id: 'b1' });
  await blocklist.add({ type: 'album', id: 'al-mezz', name: 'Mezzanine', artist: 'Massive' });
  await blocklist.addRule({ label: 'No disco', field: 'genre', values: ['disco'] });
  // No cache reset: the list's own state is what makes the last pass stale.
  assert.deepEqual(await counts(), { 'al-blue': 1, 'al-mezz': 2, 'al-comp': 0, 'al-abba': 1 });
  await blocklist.remove('track', 'b1');
  assert.equal((await counts())['al-blue'], 0);
});

test('blockedCount sees a `tag` rule that matches only an album\'s Discogs style', async () => {
  const counts = async () => Object.fromEntries((await get('/library/albums')).rows.map((r: { id: string; blockedCount: number }) => [r.id, r.blockedCount]));
  // Waterloo carries no Last.fm tag and no mood that says schlager: only Discogs does.
  d.prepare('UPDATE tracks SET discogs_tags = ? WHERE id = ?').run(JSON.stringify(['schlager', 'pop']), 'c3');
  try {
    await blocklist.addRule({ label: 'No schlager', field: 'tag', values: ['Schlager'] });
    assert.deepEqual(await counts(), { 'al-blue': 0, 'al-mezz': 0, 'al-comp': 1, 'al-abba': 0 });
  } finally {
    d.prepare('UPDATE tracks SET discogs_tags = NULL WHERE id = ?').run('c3');
  }
});

// ── One album ───────────────────────────────────────────────────────────────

test('an album page lists the record in its running order: disc, then track', async () => {
  await blocklist.add({ type: 'track', id: 'b1' });
  const page = await get('/library/albums/al-blue');
  assert.equal(page.album.id, 'al-blue');
  assert.equal(page.album.blockedCount, 1);
  assert.deepEqual(
    page.tracks.map((t: any) => [t.id, t.discNumber, t.trackNumber]),
    [['b2', 1, 1], ['b1', 1, 2], ['b-new', null, 3], ['b3', 2, 1]],
    'a missing disc is disc 1; the archive mixdown is not a track',
  );
  const [b2, b1, fresh] = page.tracks;
  // A browse row, plus the ids, the two numbers and the like flags.
  assert.deepEqual(b2, {
    id: 'b2', title: 'One Love', artist: 'Massive feat. Horace', album: 'Blue Lines', year: 1991,
    originalYear: null, originalYearSource: null, isCompilation: null, eraUntrusted: null,
    genres: ['trip hop'], genre: 'trip hop', language: null, duration: 280, moods: ['dark'], energy: null, source: null,
    taggedAt: T('2026-01-05'), bpm: null, musicalKey: null, loudnessLufs: null, paceMean: null,
    instrumental: null, explicitStatus: null, albumId: 'al-blue', artistId: 'ar-mass', blockedBy: null,
    discNumber: 1, trackNumber: 1, likeCount: 0, likedByOperator: false,
  });
  // A never-play track stays listed, badged with what blocks it.
  assert.deepEqual(
    { kind: b1.blockedBy.kind, type: b1.blockedBy.type, id: b1.blockedBy.id },
    { kind: 'entry', type: 'track', id: 'b1' },
  );
  // On the server but not in the mirror yet: the same row, nothing measured.
  // Built by Browse's own mapper, so its keys come in the same order as a walked row's.
  assert.deepEqual(Object.keys(fresh), Object.keys(b2));
  assert.deepEqual(fresh, {
    id: 'b-new', title: 'Brand New', artist: 'Massive', album: 'Blue Lines', year: 1991,
    originalYear: null, originalYearSource: null, isCompilation: null, eraUntrusted: null,
    genres: ['trip hop'], genre: 'trip hop', language: null, duration: 150, moods: [], energy: null, source: null,
    taggedAt: null, bpm: null, musicalKey: null, loudnessLufs: null, paceMean: null,
    instrumental: null, explicitStatus: null, albumId: 'al-blue', artistId: 'ar-mass', blockedBy: null,
    discNumber: null, trackNumber: 3, likeCount: 0, likedByOperator: false,
  });
  assert.deepEqual(page.genres, ['trip hop', 'dub', 'electronic']);
  assert.deepEqual(page.moods, ['dark', 'night']);
});

test('when the music server cannot answer, the mirror lists the album by title with no numbers', async () => {
  const page = await get('/library/albums/al-mezz');
  assert.deepEqual(fake.asked, ['al-mezz']);
  assert.deepEqual(page.tracks.map((t: any) => [t.id, t.title, t.discNumber, t.trackNumber]),
    [['m1', 'Angel', null, null], ['m2', 'Teardrop', null, null]]);
  assert.equal(page.album.trackCount, 2);
});

test('an unknown album is a 404, and its id never reaches the music server', async () => {
  assert.deepEqual(await get('/library/albums/al-nope', 404), { error: 'this album is not in the library' });
  await get('/library/albums/al-arch', 404);
  assert.deepEqual(fake.asked, []);
});

// ── Artists ─────────────────────────────────────────────────────────────────

test('one row per artist who leads an album, by name', async () => {
  const { total, rows } = await get('/library/artists');
  assert.equal(total, 4, 'the joint credit "Zed & Yoko" leads no album: it has a page, not a row');
  assert.deepEqual(rows.map((r: any) => r.name), ['Abba', 'Massive', 'Various Artists', 'Zed']);
  assert.deepEqual(rows[1], {
    id: 'ar-mass',
    // Most of their rows say "Massive": one guest credit does not rename them.
    name: 'Massive',
    // Two of their own and the compilation they are on.
    albumCount: 3,
    trackCount: 6,
    genres: ['trip hop', 'electronic', 'dub'],
    // Nothing aired yet: their newest own album, not the newer compilation.
    coverId: 'm1',
  });
  // A row no walk has named an album artist for lists its track artist, with
  // the track's own art when there is no album to show.
  assert.deepEqual(rows[3], { id: 'ar-zed', name: 'Zed', albumCount: 0, trackCount: 1, genres: ['pop'], coverId: 'x1' });
  assert.deepEqual((await get('/library/artists?q=yoko')), { total: 0, rows: [] });
});

test('artists sort by track count, search by name and page', async () => {
  assert.deepEqual(ids((await get('/library/artists?sort=tracks')).rows), ['ar-mass', 'ar-abba', 'ar-va', 'ar-zed']);
  assert.deepEqual(ids((await get('/library/artists?q=VARIOUS')).rows), ['ar-va']);
  const page = await get('/library/artists?limit=2&offset=1');
  assert.equal(page.total, 4);
  assert.deepEqual(ids(page.rows), ['ar-mass', 'ar-va']);
});

test('an artist\'s cover is the album their own tracks aired from most', async () => {
  const cover = async (id: string) => (await get('/library/artists')).rows.find((r: any) => r.id === id).coverId;
  assert.equal(await cover('ar-abba'), 'a1');
  play('b1'); play('b2');
  // Other acts' plays on the compilation are not this artist's.
  play('c2'); play('c2'); play('c2');
  catalogue._resetCatalogueCache();
  assert.equal(await cover('ar-mass'), 'b1', 'Blue Lines aired most');
  assert.equal(await cover('ar-abba'), 'a1', 'someone else\'s plays on Now 10 did not move it');
});

test('an artist page: their albums newest first, their tracks a page at a time, and the full count', async () => {
  const page = await get('/library/artists/ar-mass');
  assert.equal(page.artist.id, 'ar-mass');
  assert.deepEqual(ids(page.albums), ['al-comp', 'al-mezz', 'al-blue']);
  assert.deepEqual(page.albums[2], (await get('/library/albums?q=blue')).rows[0], 'the same album row as the listing');
  // Album by album in that order, by title within one: on the compilation,
  // only the track that is theirs.
  assert.deepEqual(ids(page.tracks), ['c1', 'm1', 'm2', 'b3', 'b2', 'b1']);
  assert.equal(page.total, 6);
  assert.deepEqual(
    { albumId: page.tracks[0].albumId, artistId: page.tracks[0].artistId, blockedBy: page.tracks[0].blockedBy },
    { albumId: 'al-comp', artistId: 'ar-mass', blockedBy: null },
  );
  assert.equal('discNumber' in page.tracks[0], false, 'running order belongs to the album page');

  const second = await get('/library/artists/ar-mass?limit=2&offset=1');
  assert.deepEqual(ids(second.tracks), ['m1', 'm2']);
  assert.equal(second.total, 6);

  // An artist the listing leaves out still has a page: a track row's artistId opens it.
  const joint = await get('/library/artists/ar-joint');
  assert.deepEqual(joint.artist, { id: 'ar-joint', name: 'Zed & Yoko', albumCount: 1, trackCount: 1, genres: ['pop'], coverId: 'c1' });
  assert.deepEqual(ids(joint.tracks), ['c2']);
  assert.deepEqual(ids(joint.albums), ['al-comp']);
  // The album artist of a compilation holds every track on it.
  assert.deepEqual(ids((await get('/library/artists/ar-va')).tracks), ['c1', 'c3', 'c2']);
});

test('an artist entry blocks their tracks by id on the artist page', async () => {
  await blocklist.add({ type: 'artist', id: 'ar-abba', name: 'Abba' });
  const page = await get('/library/artists/ar-abba');
  assert.deepEqual(page.tracks.map((t: any) => t.blockedBy?.type), ['artist', 'artist', 'artist']);
  assert.deepEqual(page.albums.map((a: any) => [a.id, a.blockedCount]), [['al-comp', 1], ['al-abba', 2]]);
});

test('album and artist track rows carry likeCount and likedByOperator, a row not walked yet included', async () => {
  await likes.operatorLike({ id: 'b1', title: 'Safe' });
  await likes.recordLike({ track: { id: 'b1' }, startedAt: '2026-12-01T10:00:00.000Z', ip: '203.0.113.1' });
  await likes.recordLike({ track: { id: 'b-new' }, startedAt: '2026-12-01T10:00:00.000Z', ip: '203.0.113.1' });
  try {
    const flags = (rows: any[]) => Object.fromEntries(rows.map(t => [t.id, [t.likeCount, t.likedByOperator]]));
    const album = flags((await get('/library/albums/al-blue')).tracks);
    assert.deepEqual(album.b1, [2, true]);
    assert.deepEqual(album['b-new'], [1, false], 'the music server\'s row, not in the mirror yet');
    assert.deepEqual(album.b2, [0, false]);
    const artist = flags((await get('/library/artists/ar-mass')).tracks);
    assert.deepEqual(artist.b1, [2, true]);
    assert.deepEqual(artist.m1, [0, false]);
  } finally {
    await likes.clear();
  }
});

test('an unknown artist is a 404', async () => {
  assert.deepEqual(await get('/library/artists/ar-nope', 404), { error: 'this artist is not in the library' });
  await get('/library/artists/ar-arch', 404);
});

// ── The pass and its cache ──────────────────────────────────────────────────

test('the pass reads its two covering indexes, never the wide rows (#1937)', () => {
  const plan = (sql: string, ...args: unknown[]) =>
    (d.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map(r => r.detail).join(' | ');
  // A page is a range seek on the index's leading id, in id order: no sort step.
  const rows = () => plan(catalogue.catalogueRowsSql(), '', catalogue.PASS_PAGE_ROWS);
  const extras = () => plan(catalogue.catalogueExtrasSql(), '', 'zzz');
  // The Discogs tags: only the rows that have any, from their partial index.
  const discogs = () => plan(catalogue.catalogueDiscogsSql(), '', 'zzz');
  assert.match(rows(), /^SEARCH tracks USING COVERING INDEX idx_tracks_overview \(id>\?\)$/);
  assert.match(extras(), /^SEARCH tracks USING COVERING INDEX idx_tracks_catalogue \(id>\? AND id<\?\)$/);
  assert.match(discogs(), /^SEARCH tracks USING COVERING INDEX idx_tracks_discogs_tags \(id>\? AND id<\?\)$/);
  d.exec('ANALYZE');
  assert.match(rows(), /^SEARCH tracks USING COVERING INDEX idx_tracks_overview \(id>\?\)$/, 'still chosen once ANALYZE has run');
  assert.match(extras(), /^SEARCH tracks USING COVERING INDEX idx_tracks_catalogue \(id>\? AND id<\?\)$/, 'still chosen once ANALYZE has run');
  assert.match(discogs(), /^SEARCH tracks USING COVERING INDEX idx_tracks_discogs_tags \(id>\? AND id<\?\)$/, 'still chosen once ANALYZE has run');
});

test('a library larger than one page of the pass is read whole', async () => {
  const extra = catalogue.PASS_PAGE_ROWS + 25;
  const ins = d.prepare('INSERT INTO tracks (id, title, artist, artist_id, album, album_id, year) VALUES (?, ?, ?, ?, ?, ?, ?)');
  try {
    d.transaction(() => {
      for (let i = 0; i < extra; i++) ins.run(`zz${String(i).padStart(6, '0')}`, `Bulk ${i}`, 'Bulk Act', 'ar-bulk', `Bulk ${i % 50}`, `al-bulk-${i % 50}`, 2020);
    })();
    catalogue._resetCatalogueCache();
    const cat = await catalogue.getCatalogue();
    assert.equal(cat.artistById.get('ar-bulk')?.trackCount, extra);
    assert.equal(cat.artistById.get('ar-bulk')?.albumCount, 50);
    // The second read of each page still lands on its row: a year from the last page.
    assert.equal(cat.albumById.get(`al-bulk-${(extra - 1) % 50}`)?.year, 2020);
    assert.equal(cat.albumById.get('al-blue')?.trackCount, 3, 'the first page is intact');
  } finally {
    d.exec("DELETE FROM tracks WHERE id LIKE 'zz%'");
  }
});

test('a commit is read at most once per floor; a never-play change is read at once', async () => {
  let now = 1_000_000;
  const clock = () => now;
  const first = await catalogue.getCatalogue(clock);
  assert.equal(await catalogue.getCatalogue(clock), first, 'an unchanged library is not read again');
  try {
    track('late', { title: 'Late', artist: 'Late Act', artist_id: 'ar-late', album: 'Late LP', album_id: 'al-late' });
    now += catalogue.MIN_REBUILD_MS - 1;
    assert.equal(await catalogue.getCatalogue(clock), first, 'inside the floor a commit waits');
    now += 1;
    const second = await catalogue.getCatalogue(clock);
    assert.notEqual(second, first);
    assert.equal(second.albumById.get('al-late')?.trackCount, 1);

    await blocklist.add({ type: 'track', id: 'late' });
    const third = await catalogue.getCatalogue(clock);
    assert.notEqual(third, second, 'no wait for the floor');
    assert.equal(third.albumById.get('al-late')?.blockedCount, 1);
  } finally {
    d.prepare('DELETE FROM tracks WHERE id = ?').run('late');
  }
});

// ── The builder ─────────────────────────────────────────────────────────────

test('an album no walk named an album artist for takes its tracks\' artist only when they agree', () => {
  const row = (id: string, o: Partial<Parameters<typeof catalogue.buildCatalogue>[0][number]>) => ({
    id, title: id, artist: null, album: 'LP', albumId: 'al-1', artistId: null, albumArtist: null, albumArtistId: null,
    genres: null, genre: null, moods: [], audioMoods: [], lastfmTags: [], durationSec: 60, year: null, taggedAt: null, ...o,
  });
  const agreed = catalogue.buildCatalogue([
    row('t1', { artist: 'Solo', artistId: 'ar-solo' }),
    row('t2', { artist: 'Solo', artistId: 'ar-solo' }),
  ], () => null);
  assert.deepEqual(
    { artist: agreed.albums[0].artist, artistId: agreed.albums[0].artistId, year: agreed.albums[0].year, taggedAt: agreed.albums[0].taggedAt },
    { artist: 'Solo', artistId: 'ar-solo', year: null, taggedAt: null },
  );
  const mixed = catalogue.buildCatalogue([
    row('t1', { artist: 'One', artistId: 'ar-one' }),
    row('t2', { artist: 'Two', artistId: 'ar-two' }),
    row('t3', {}),
  ], () => null);
  assert.deepEqual({ artist: mixed.albums[0].artist, artistId: mixed.albums[0].artistId }, { artist: null, artistId: null });
  // A row with neither id is on the album and belongs to no artist.
  assert.equal(mixed.albums[0].trackCount, 3);
  assert.deepEqual(mixed.artists.map(a => [a.id, a.trackCount]), [['ar-one', 1], ['ar-two', 1]]);
});

const built = (rows: Array<Partial<Parameters<typeof catalogue.buildCatalogue>[0][number]> & { id: string }>) =>
  catalogue.buildCatalogue(rows.map(o => ({
    title: o.id, artist: null, album: null, albumId: null, artistId: null, albumArtist: null, albumArtistId: null,
    genres: null, genre: null, moods: [], audioMoods: [], lastfmTags: [], durationSec: 60, year: null, taggedAt: null, ...o,
  })), () => null);

test('an artist is named by the lead of their credits, and listed only when they lead an album', () => {
  const cat = built([
    // The only rows on this id carry a guest credit: the name is still the host.
    { id: 't1', artist: 'Host Feat. Guest', artistId: 'ar-host', album: 'Single', albumId: 'al-s', albumArtist: 'Host Feat. Guest', albumArtistId: 'ar-host' },
    // A joint credit on the host's record: an id of its own, leading no album.
    { id: 't2', artist: 'Host & Friend', artistId: 'ar-pair', album: 'LP', albumId: 'al-lp', albumArtist: 'Host', albumArtistId: 'ar-host' },
    { id: 't3', title: 'Loose', artist: 'Host & Friend', artistId: 'ar-pair' },
  ]);
  assert.equal(cat.artistById.get('ar-host')?.name, 'Host');
  // But a whole credit the server keeps as an artist of its own is not
  // shortened onto a name someone else already goes by: no second "Host".
  const kept = built([
    { id: 't1', artist: 'Host', artistId: 'ar-host', albumId: 'al-1', albumArtist: 'Host', albumArtistId: 'ar-host' },
    { id: 't2', artist: 'Host Featuring Guest', artistId: 'ar-whole', albumId: 'al-2', albumArtist: 'Host Featuring Guest', albumArtistId: 'ar-whole' },
    { id: 't3', artist: 'Host feat. Other', artistId: 'ar-host', albumId: 'al-1', albumArtist: 'Host', albumArtistId: 'ar-host' },
  ]);
  assert.deepEqual(kept.artists.map(a => [a.id, a.name]).sort(), [['ar-host', 'Host'], ['ar-whole', 'Host Featuring Guest']]);
  // The joint track is on the page of the artist who leads its album.
  assert.equal(cat.artistById.get('ar-host')?.trackCount, 2);
  // t3 has no album artist yet (no walk named one), so its track artist is listed, as before that column.
  assert.deepEqual(cat.artists.map(a => a.id).sort(), ['ar-host', 'ar-pair']);
  const walked = built([
    { id: 't1', artist: 'Host', artistId: 'ar-host', albumId: 'al-lp', albumArtist: 'Host', albumArtistId: 'ar-host' },
    { id: 't2', artist: 'Host & Friend', artistId: 'ar-pair', albumId: 'al-lp', albumArtist: 'Host', albumArtistId: 'ar-host' },
  ]);
  assert.deepEqual(walked.artists.map(a => a.id), ['ar-host']);
  assert.equal(walked.artistById.get('ar-pair')?.trackCount, 1, 'unlisted, but it has a page');
  // An artist's tracks: their albums first, a track on no album after them.
  assert.deepEqual(catalogue.artistTrackIds(cat, 'ar-pair'), ['t2', 't3']);
});

test('search ignores accents, and names file under their first letter or digit', () => {
  const cat = built([
    { id: 't1', album: "'G' Maane", albumId: 'al-g', artist: 'Prabh', artistId: 'ar-p', albumArtist: 'Prabh', albumArtistId: 'ar-p' },
    { id: 't2', album: '#Hashtag', albumId: 'al-h', artist: 'Beyoncé', artistId: 'ar-b', albumArtist: 'Beyoncé', albumArtistId: 'ar-b' },
    { id: 't3', album: 'Apple', albumId: 'al-a', artist: 'JAŸ-Z', artistId: 'ar-j', albumArtist: 'JAŸ-Z', albumArtistId: 'ar-j' },
    { id: 't4', album: '2 Much', albumId: 'al-2', artist: '¥$', artistId: 'ar-y', albumArtist: '¥$', albumArtistId: 'ar-y' },
    { id: 't5', album: 'Zebra', albumId: 'al-z', artist: 'Zed', artistId: 'ar-z', albumArtist: 'Zed', albumArtistId: 'ar-z' },
  ]);
  const names = (opts: object) => catalogue.listAlbums(cat, opts).rows.map(a => a.name);
  // Not ahead of the whole alphabet: under G and H. Digits still come first.
  assert.deepEqual(names({ sort: 'name' }), ['2 Much', 'Apple', "'G' Maane", '#Hashtag', 'Zebra']);
  // A name with no letter or digit sorts as written.
  assert.deepEqual(catalogue.listArtists(cat).rows.map(a => a.name), ['¥$', 'Beyoncé', 'JAŸ-Z', 'Prabh', 'Zed']);
  assert.deepEqual(names({ q: 'beyonce' }), ['#Hashtag']);
  assert.deepEqual(names({ q: 'BEYONCÉ' }), ['#Hashtag']);
  assert.deepEqual(catalogue.listArtists(cat, { q: 'jay-z' }).rows.map(a => a.name), ['JAŸ-Z']);
  assert.deepEqual(catalogue.listArtists(cat, { q: 'jaÿ' }).rows.map(a => a.name), ['JAŸ-Z']);
  assert.deepEqual(names({ q: "'g'" }), ["'G' Maane"]);
});
