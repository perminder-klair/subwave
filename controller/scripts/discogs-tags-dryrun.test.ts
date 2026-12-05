// The read-only Discogs dry run (scripts/discogs-tags-dryrun.mjs): its copy of
// the matcher and the merge agrees with the controller's policy modules, and a
// run against a scripted Discogs and a small library prints the table and the
// totals, never prints the token, and leaves the library file byte-identical.
//
// Run: npm test -- discogs-tags-dryrun

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-discogs-dryrun-'));
process.env.STATE_DIR = stateDir;

const dry = await import('./discogs-tags-dryrun.mjs');
const policy = await import('../src/music/discogs-tags-policy.js');
const crowd = await import('../src/music/crowd-tags-policy.js');
const { nameKey } = await import('../src/music/recency.js');
const { artistKey } = await import('../src/music/discogs.js');
const db = await import('../src/music/library-db.js');

after(async () => {
  await removeTempDir(stateDir);
});

const titles = [
  'You Made Me Realise EP', "Stereotypes Selma's Dream EP", 'Against Luftwiderstand Remixes', 'Volume 3', 'Vol. 3',
  'Nude Dimensions Vol. 3', 'Deep Mix Chetvergi', 'EP',
  'Harmony', 'Harmony (Deluxe Edition)', 'Harmony [2011 Remaster]', 'Harmony - Remastered 2011',
  'Harmony: 40th Anniversary Edition', 'Harmony CD1', 'Café & Bar', '(Untitled)', 'Songs - For Drella',
  'Vol. 2 (Expanded) [Bonus Tracks]', 'Ünïcode Ålbum', 'Reworks by Björk', 'Glass - by The Lanterns', 'Stand By Me',
  'Name & Friends EP', 'Name + Friends', 'Salt and Pepper', 'Sand Castles',
];
const artists = [
  'The Lanterns', 'Lanterns, The', 'Ana Ray feat. Bo', 'Ana Ray & Bo', 'Act (2)', 'Name*', 'Various Artists', 'Björk',
  'Rook + Wren', 'Rook and Wren', 'Andy Wren',
];

test('the dry run matches exactly as the controller does', () => {
  for (const t of titles) {
    assert.equal(dry.cleanAlbumTitle(t), policy.cleanAlbumTitle(t), t);
    assert.equal(dry.albumTitleKey(t), policy.albumTitleKey(t), t);
    for (const u of titles) assert.equal(dry.titleMatch(t, u), policy.titleMatch(t, u), `${t} ~ ${u}`);
  }
  for (const g of [
    { trackCount: 1, various: false, compilation: false }, { trackCount: 4, various: false, compilation: false },
    { trackCount: 9, various: true, compilation: false }, { trackCount: 9, various: false, compilation: true },
  ]) assert.equal(dry.albumIsFragment(g), policy.albumIsFragment(g));
  for (const row of [{ artist: 'Ana Ray feat. Bo', title: 'Gold (Remastered)' }, { artist: 'Various Artists', title: 'x' }, { artist: 'A', title: '' }]) {
    assert.deepEqual(dry.trackSearchFor(row), policy.trackSearchFor(row));
  }
  const songs = [
    { type: 'release', id: 9, title: 'Various - Hits', year: '1983' },
    { type: 'release', id: 8, title: 'Ana Ray - Gold', year: '1983' },
    { type: 'master', id: 7, title: 'Ana Ray - Best Of', year: '1991' },
    { type: 'master', id: 6, title: 'Ana Ray - True', year: '1983' },
  ];
  for (const n of [1, 2, 3, 4]) {
    assert.deepEqual(dry.pickTrackRecord(songs.slice(0, n), { artist: 'Ana Ray', title: 'Gold' }),
      policy.pickTrackRecord(songs.slice(0, n), { artist: 'Ana Ray', title: 'Gold' }));
  }
  for (const s of [...titles, ...artists, 'And', '']) assert.equal(dry.discogsQueryText(s), policy.discogsQueryText(s), s);
  for (const a of artists) {
    assert.equal(dry.artistKey(a), artistKey(a), a);
    for (const t of titles) {
      for (const albumArtist of [null, '', a]) {
        const row = { artist: a, albumArtist, album: t };
        assert.deepEqual(dry.albumSearchFor(row), policy.albumSearchFor(row), `${a} / ${t}`);
        assert.equal(dry.discogsAlbumKey(row), policy.discogsAlbumKey(row));
      }
    }
  }
  const results = [
    { type: 'release', id: 2, title: 'The Lanterns - Harmony', style: ['Synth-pop'], genre: ['Electronic'] },
    { type: 'master', id: 1, title: 'Lanterns, The - Harmony (Remastered)', style: ['New Wave', 'Post-Punk'], genre: ['Rock'] },
    { type: 'master', id: 3, title: 'Various - Night Moves', style: ['House'], genre: ['Electronic'] },
    { type: 'master', id: 4, title: 'Other - Harmony', style: [], genre: [] },
  ];
  for (const want of [
    { artist: 'The Lanterns', title: 'Harmony', various: false },
    { artist: 'Various', title: 'Night Moves', various: true },
    { artist: 'Other Act', title: 'Harmony', various: false },
  ]) {
    assert.deepEqual(dry.pickAlbumMatch(results, want), policy.pickAlbumMatch(results, want), JSON.stringify(want));
    assert.deepEqual(dry.pickAlbumMatch(results.slice(0, 1), want), policy.pickAlbumMatch(results.slice(0, 1), want));
  }
  for (const r of results) assert.deepEqual(dry.discogsTagList(r), policy.discogsTagList(r));
  for (const s of ['Post Punk', '  Rock\u2019n ROLL ', 'Ünï']) assert.equal(dry.nameKey(s), nameKey(s));
  for (const [dg, lf] of [[['new wave', 'rock'], ['Rock', '80s']], [[], ['Rock', 'rock']], [['house'], []]] as Array<[string[], string[]]>) {
    assert.deepEqual(dry.mergedTags(dg, lf), crowd.crowdTags({ discogsTags: dg, lastfmTags: lf }) ?? []);
  }
});

test('a dry run prints the table and totals, hides the token and writes nothing', async () => {
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  const seed = (id: string, artist: string, album: string, lastfm: string[] | null) => {
    db.upsertTrackMeta(id, { title: `Song ${id}`, artist, album, year: 1982, genres: [], duration: 200 });
    if (lastfm) db.upsertTrackEnrichment(id, { lastfmTags: lastfm, lyricExcerpt: null });
  };
  seed('a1', 'The Lanterns', 'Harmony (Deluxe Edition)', ['80s', 'Post-Punk']);
  seed('a2', 'The Lanterns', 'Harmony (Deluxe Edition)', ['80s', 'Post-Punk']);
  seed('b1', 'Nobody Known', 'Lost Tapes', null);
  seed('c1', 'Flaky Act', 'Bad Luck', null);
  seed('d1', 'Single Act', 'Small Press EP', null);
  seed('e1', 'Track Act', 'Club Mix 05', null);
  db.close();
  const dbPath = join(stateDir, 'library.db');
  const hash = () => createHash('sha256').update(readFileSync(dbPath)).digest('hex');
  const before = hash();
  const filesBefore = readdirSync(stateDir).sort();

  const asked: URLSearchParams[] = [];
  const auth: string[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    asked.push(u.searchParams);
    auth.push(String(req.headers.authorization ?? ''));
    const artist = u.searchParams.get('artist');
    const type = u.searchParams.get('type');
    res.setHeader('content-type', 'application/json');
    if (artist === 'Flaky Act') { res.statusCode = 500; return res.end('{}'); }
    const results = artist === 'The Lanterns' && type === 'master'
      ? [{ type: 'master', id: 11, title: 'The Lanterns - Harmony', style: ['New Wave', 'Post-Punk'], genre: ['Electronic', 'Rock'] }]
      : artist === 'Single Act' && type === 'release'
        ? [{ type: 'release', id: 22, title: 'Single Act - Small Press', style: ['Synth-pop'], genre: ['Electronic'] }]
        : artist === 'Track Act' && u.searchParams.get('track')
          ? [{ type: 'master', id: 33, title: 'Track Act - Own Record', year: '2001', style: ['Electro'], genre: ['Electronic'] }]
          : [];
    res.end(JSON.stringify({ results }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  process.env.DISCOGS_TOKEN = 'secret-tok-777';
  const out: string[] = [];
  try {
    const code = await dry.main(['--all', '--n', '10', '--seed', '3', '--db', dbPath, '--gap-ms', '0', '--api', `http://127.0.0.1:${port}`], (s: string) => out.push(s));
    assert.equal(code, 0);
  } finally {
    delete process.env.DISCOGS_TOKEN;
    server.close();
  }
  const text = out.join('\n');
  assert.ok(!text.includes('secret-tok-777'), 'the token is never printed');
  assert.ok(auth.every((a) => a === 'Discogs token=secret-tok-777'), 'sent in the header');
  assert.match(text, /token from environment/);
  assert.match(text, /5 albums picked at random \(seed 3\), out of 5 albums/);
  assert.match(text, /master\/11 The Lanterns - Harmony/);
  assert.match(text, /new wave, post-punk, electronic, rock, 80s/, 'merged: Discogs first, Last.fm after, each once');
  assert.match(text, /release\/22 Single Act - Small Press \|/, 'the EP suffix is not on Discogs\' title');
  assert.match(text, /master\/33 Track Act - Own Record \(via song, 1\/1 tracks\)/);
  assert.match(text, /no match/);
  assert.match(text, /error: HTTP 500/);
  // Lanterns 1, Single Act 2, Flaky 1 (error, no song), Nobody 2 + 1 song, Track Act 2 + 1 song.
  assert.match(text, /5 albums asked: 3 matched \(75 % of those answered; 1 on a master, 1 on a release, 1 through their songs\), 1 no match, 1 error · 10 requests/);
  assert.match(text, /Tracks: 4 of 6 sampled tracks would get Discogs tags/);
  assert.match(text, /Queries tried for each album without a match:/);
  assert.match(text, /Lost Tapes — Nobody Known \(fragment: 1 track\)\n {6}type=master artist=Nobody Known release_title=Lost Tapes → 0 results, none this album\n {6}type=release artist=Nobody Known release_title=Lost Tapes → 0 results, none this album\n {6}artist=Nobody Known track=Song b1 → 0 results, none by the artist/);
  assert.match(text, /Bad Luck — Flaky Act \(fragment: 1 track\)\n {6}type=master artist=Flaky Act release_title=Bad Luck → HTTP 500/);

  // Only the albums with no Last.fm tags: the Lanterns drop out.
  const out2: string[] = [];
  process.env.DISCOGS_TOKEN = 'secret-tok-777';
  const server2 = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ results: [] })); });
  await new Promise<void>((r) => server2.listen(0, '127.0.0.1', r));
  try {
    const port2 = (server2.address() as { port: number }).port;
    await dry.main(['--all', '--no-lastfm', '--db', dbPath, '--gap-ms', '0', '--api', `http://127.0.0.1:${port2}`], (s: string) => out2.push(s));
    assert.match(out2.join('\n'), /4 albums picked at random \(seed 1\), among the 4 albums with no Last\.fm tags, out of 5 albums/);
    assert.ok(!out2.join('\n').includes('Harmony'));
    // The newest track only (inserted last): one album.
    const out3: string[] = [];
    await dry.main(['--all', '--recent', '1', '--db', dbPath, '--gap-ms', '0', '--api', `http://127.0.0.1:${port2}`], (s: string) => out3.push(s));
    assert.match(out3.join('\n'), /among the 1 albums holding one of the 1 most recently added tracks/);
    assert.match(out3.join('\n'), /Club Mix 05/);
    // By default, what the next tagging run would look up, as the controller
    // decides it: the Lanterns were enriched before, so they drop out.
    const out4: string[] = [];
    await dry.main(['--db', dbPath, '--gap-ms', '0', '--api', `http://127.0.0.1:${port2}`], (s: string) => out4.push(s));
    assert.match(out4.join('\n'), /4 albums picked at random \(seed 1\), among the 4 albums holding one of the 4 tracks the next tagging run would look up \(new tracks; --all for the whole library\), out of 5 albums/);
    assert.match(out4.join('\n'), /Next tagging run at this rate: about 4 albums/);
  } finally {
    delete process.env.DISCOGS_TOKEN;
    server2.close();
  }
  assert.equal(asked.filter((q) => q.get('artist') === 'The Lanterns').length, 1, 'one request for a two-track album');
  assert.equal(hash(), before, 'the library file is unchanged');
  // SQLite's own WAL index files appear beside a WAL database for any reader
  // (the running controller always has them); nothing else may, and the
  // write-ahead log stays empty.
  const created = readdirSync(stateDir).filter((f) => !filesBefore.includes(f));
  assert.deepEqual(created.filter((f) => f !== 'library.db-shm' && f !== 'library.db-wal'), [], 'no file of its own');
  if (existsSync(join(stateDir, 'library.db-wal'))) assert.equal(readFileSync(join(stateDir, 'library.db-wal')).length, 0, 'nothing logged to write');
});

test('the dry run picks the same next-run tracks as the controller', async () => {
  const { discogsTagScope } = await import('../src/music/tag-library/discogs-tags-pass.js');
  await db.open({ embeddingDim: 8, adoptStoredDim: true });
  try {
    db.requireDb().exec('DELETE FROM tracks;');
    const seed = (id: string, album: string, opts: { enriched?: boolean; tagged?: boolean; stamped?: boolean; due?: boolean } = {}) => {
      db.upsertTrackMeta(id, { title: `Song ${id}`, artist: 'Act', album, year: 1990, genres: [], duration: 200 });
      if (opts.enriched) db.upsertTrackEnrichment(id, { lastfmTags: null, lyricExcerpt: null });
      if (opts.tagged) db.upsertTrackTags(id, { moods: ['calm'], energy: 'low', source: 'llm' });
      if (opts.stamped) db.recordDiscogsTags([id], { tags: [], ref: null, via: 'album' });
      if (opts.due) db.markDiscogsDue([id]);
    };
    seed('n1', 'One');
    seed('o1', 'One', { enriched: true, tagged: true });
    seed('h1', 'Two', { enriched: true });
    seed('d1', 'Three', { enriched: true, tagged: true, due: true });
    seed('s1', 'Four', { enriched: true, tagged: true, stamped: true });
    const raw = db.requireDb().prepare('SELECT * FROM tracks').all() as Array<Record<string, any>>;
    const dryIds = raw.filter((r) => dry.nextRunAsks(r)).map((r) => r.id).sort();
    const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: db.untaggedIds(), limit: Infinity });
    const ctlIds = [...scope.albums.flatMap((a) => a.ids), ...scope.copies.flatMap((c) => c.ids)].sort();
    assert.deepEqual(dryIds, ['d1', 'n1']);
    assert.deepEqual(dryIds, ctlIds);
  } finally {
    db.close();
  }
});

test('without a token the dry run says how to set one, and asks nothing', async () => {
  delete process.env.DISCOGS_TOKEN;
  const out: string[] = [];
  const code = await dry.main(['--db', join(stateDir, 'library.db'), '--secrets', join(stateDir, 'none.env')], (s: string) => out.push(s));
  assert.equal(code, 2);
  assert.match(out.join('\n'), /No Discogs token/);
});
