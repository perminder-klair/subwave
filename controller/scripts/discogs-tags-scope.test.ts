// Which tracks a tagging run looks up on Discogs (discogs-tags-policy
// discogsTrackInScope): only the tracks the run enriches anyway, plus those an
// earlier run took in and got no answer for. Turning Discogs on must add no
// work to a run over a library that was already processed: no request, no
// stamp, no re-embed, no re-tag. The whole library is looked up only on
// request (--discogs-backfill, Retag).
//
// Run: npm test -- discogs-tags-scope

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coldLoadSettings } from './test-utils/settings.js';
import { removeTempDir } from './test-utils/temp-dir.js';

const stateDir = mkdtempSync(join(tmpdir(), 'subwave-discogs-scope-'));
process.env.STATE_DIR = stateDir;
process.env.DISCOGS_TOKEN = 'tok-scope';
delete process.env.LASTFM_API_KEY;

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const policy = await import('../src/music/discogs-tags-policy.js');
const { enrichOwed } = await import('../src/music/enrich-scope.js');
const { forgetDiscogsRefusal, setDiscogsMinGapForTests } = await import('../src/music/discogs.js');
const { discogsTagScope } = await import('../src/music/tag-library/discogs-tags-pass.js');
const { enrichSwitches, phaseEnrich } = await import('../src/music/tag-library/enrich.js');
const runlog = await import('../src/music/run-log.js');
const F = await import('../src/music/run-log-format.js');
await settings.load();
await db.open({ embeddingDim: 8, adoptStoredDim: true });
setDiscogsMinGapForTests(0);

const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  delete process.env.LASTFM_API_KEY;
  db.close?.();
  await removeTempDir(stateDir);
});

// A scripted Discogs: replies in order, every request recorded (any host).
type Reply = { status: number; body?: unknown };
const replies: Reply[] = [];
const seen: URL[] = [];
const reply = (...r: Reply[]) => { replies.push(...r); };
beforeEach(() => {
  replies.length = 0;
  seen.length = 0;
  forgetDiscogsRefusal();
  db.requireDb().exec('DELETE FROM tracks; DELETE FROM track_vectors;');
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    seen.push(url);
    const r = url.hostname === 'api.discogs.com' ? replies.shift() : undefined;
    return new Response(JSON.stringify(r?.body ?? {}), { status: r?.status ?? 500, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});

const hit = (id: number, title: string, style: string[]) =>
  ({ status: 200, body: { results: [{ type: 'master', id, title, style, genre: ['Electronic'], year: '1990' }] } });
const none = { status: 200, body: { results: [] } };

function track(id: string, artist: string, album: string) {
  db.upsertTrackMeta(id, { title: `Song ${id}`, artist, album, year: 1990, genres: ['Rock'], duration: 200 });
}
// A track as an earlier run left it: enriched (Last.fm answered, with tags or
// empty), tagged and embedded.
function processed(id: string, artist: string, album: string, lastfmTags: string[] | null) {
  track(id, artist, album);
  db.upsertTrackEnrichment(id, { lastfmTags, lyricExcerpt: null });
  db.upsertTrackTags(id, { moods: ['calm'], energy: 'low', source: 'llm' });
  db.upsertTrackVector(id, Array.from({ length: 8 }, (_, i) => (i === 0 ? 1 : 0)), null);
  db.requireDb().prepare('UPDATE tracks SET text_vector_dirty = 0 WHERE id = ?').run(id);
}
const stamped = (id: string) => db.getTrack(id)!.discogsTagsAt != null;

// Everything a run's later steps read their scope from, plus every stored row.
function snapshot() {
  return {
    rows: db.requireDb().prepare('SELECT * FROM tracks ORDER BY id').all(),
    untagged: db.untaggedIds().sort(),
    unembedded: db.unembeddedIds().sort(),
    dirty: db.textVectorDirtyIds().sort(),
  };
}

async function enrichRun(
  ids: string[],
  cfg: Record<string, unknown>,
  opts: { discogsBackfill?: boolean; rescan?: boolean } = {},
  reEnrich = false,
) {
  await coldLoadSettings({ embedding: { enrichment: { lyrics: false, originalYear: false, ...cfg } } });
  const lines: string[] = [];
  runlog.resetRunLog();
  runlog.setRunLogSink((_kind, text) => { lines.push(text); });
  try {
    await phaseEnrich(ids, reEnrich, Infinity, opts);
  } finally {
    runlog.setRunLogSink(null);
  }
  return lines;
}

// ── the rule ────────────────────────────────────────────────────────────────

test('policy: a run takes only the tracks it enriches, plus those still due; a backfill takes all', () => {
  const run = { ids: new Set(['new', 'old']), reEnrich: false, backfill: false };
  const row = (id: string, enrichedAt: string | null, discogsDue = false) => ({ id, enrichedAt, discogsDue });
  assert.equal(policy.discogsTrackInScope(row('new', null), run), true, 'in the run, not enriched yet');
  assert.equal(policy.discogsTrackInScope(row('old', '2026-01-01'), run), false, 'in the run but enriched before (a held-back untaggable)');
  assert.equal(policy.discogsTrackInScope(row('other', null), run), false, 'not in the run');
  assert.equal(policy.discogsTrackInScope(row('other', '2026-01-01', true), run), true, 'an earlier run left it unanswered');
  assert.equal(policy.discogsTrackInScope(row('old', '2026-01-01'), { ...run, reEnrich: true }), true, '--re-enrich');
  assert.equal(policy.discogsTrackInScope(row('other', '2026-01-01'), { ...run, backfill: true }), true, '--discogs-backfill');
  // The same predicate as the enrich step's own loop.
  assert.equal(enrichOwed({ enrichedAt: null }, false), true);
  assert.equal(enrichOwed({ enrichedAt: '2026-01-01' }, false), false);
  assert.equal(enrichOwed({ enrichedAt: '2026-01-01' }, true), true);
  assert.equal(enrichOwed(null, true), false);
});

// ── no extra work ───────────────────────────────────────────────────────────

test('an already-processed library: Discogs on adds no request, no stamp, no embed or tagging work', async () => {
  processed('a1', 'The Lanterns', 'Harmony', ['new wave', '80s']);
  processed('a2', 'The Lanterns', 'Harmony', null); // Last.fm answered empty
  processed('b1', 'Quiet Act', 'Low Hours', null);
  processed('b2', 'Quiet Act', 'Low Hours', []);
  // An untaggable the tagger keeps in its scope: enriched before, so not asked.
  track('u1', 'Odd Act', 'Strange Tapes');
  db.upsertTrackEnrichment('u1', { lastfmTags: null, lyricExcerpt: null });
  const ids = db.untaggedIds();
  assert.deepEqual(ids, ['u1']);

  for (const lastfm of [{ lastfmTags: false }, { lastfmTags: true }]) {
    if (lastfm.lastfmTags) process.env.LASTFM_API_KEY = 'k-test';
    await enrichRun(ids, lastfm);
    const off = snapshot();
    const offRequests = seen.length;
    const lines = await enrichRun(ids, { ...lastfm, discogsTags: true });
    assert.equal(seen.length, offRequests, `no request with Discogs on (Last.fm ${lastfm.lastfmTags ? 'on' : 'off'})`);
    assert.deepEqual(snapshot(), off, 'every row, and the tag, embed and re-embed scopes, as with Discogs off');
    // The step's title names the switches that are on; nothing else mentions Discogs.
    const said = lines.map((l) => l.replaceAll(F.enrichTitle(enrichSwitches()), ''));
    assert.ok(!said.some((l) => /Discogs/.test(l)), said.join('\n'));
    delete process.env.LASTFM_API_KEY;
  }
  assert.equal(seen.length, 0);
});

// ── new tracks ──────────────────────────────────────────────────────────────

test('new tracks: asked once per album, written only to them; a known album costs no request', async () => {
  // Old, processed, never looked up on Discogs: left alone.
  processed('x1', 'The Lanterns', 'Harmony', ['new wave']);
  processed('x2', 'The Lanterns', 'Harmony', null);
  processed('x4', 'The Lanterns', 'Harmony', ['synth-pop']);
  // Old and answered before: its answer is the album's.
  processed('z1', 'Known Act', 'Known Record', null);
  db.recordDiscogsTags(['z1'], { tags: ['house'], ref: 'master/9', via: 'album' });
  // New this run.
  track('x3', 'The Lanterns', 'Harmony');
  track('y1', 'New Act', 'First Light');
  track('y2', 'New Act', 'First Light');
  track('z2', 'Known Act', 'Known Record');
  const ids = db.untaggedIds();
  assert.deepEqual(ids.sort(), ['x3', 'y1', 'y2', 'z2']);

  const scope = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids, limit: Infinity, order: (xs) => xs });
  assert.deepEqual(scope.albums.map((a) => [a.search.artist, a.ids]), [['The Lanterns', ['x3']], ['New Act', ['y1', 'y2']]]);
  assert.equal(scope.albums[0].fragment, false, 'the album\'s size is the library\'s, not the run\'s share of it');
  assert.deepEqual(scope.copies, [{ ids: ['z2'], tags: ['house'], ref: 'master/9', via: 'album' }]);

  const lanternsFirst = (u: URL) => u.searchParams.get('artist') === 'The Lanterns';
  // Asking order is shuffled: answer by artist.
  const answers = new Map([['The Lanterns', hit(11, 'The Lanterns - Harmony', ['Synth-pop'])], ['New Act', hit(12, 'New Act - First Light', ['Ambient'])]]);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    seen.push(url);
    const r = answers.get(url.searchParams.get('artist') ?? '') ?? none;
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const lines = await enrichRun(ids, { lastfmTags: false, discogsTags: true });
  assert.equal(seen.length, 2, 'one request per new album, none for the known one');
  assert.equal(seen.filter(lanternsFirst).length, 1);
  assert.deepEqual(db.getTrack('x3')!.discogsTags, ['synth-pop', 'electronic']);
  assert.deepEqual(db.getTrack('y2')!.discogsTags, ['ambient', 'electronic']);
  assert.deepEqual(db.getTrack('z2')!.discogsTags, ['house']);
  for (const id of ['x1', 'x2', 'x4']) assert.equal(stamped(id), false, `${id}: an old track of the album is not written`);
  assert.deepEqual(db.getTrack('x1')!.lastfmTags, ['new wave']);
  assert.ok(lines.some((l) => l.includes('3 tracks on 2 albums for Discogs genres and styles (only tracks enriched this run; the rest of the library is looked up only on request)')),
    lines.join('\n'));
});

test('a new track whose lookup fails stays due, and a later run asks it again', async () => {
  track('f1', 'Flaky Act', 'Bad Luck');
  reply({ status: 500 });
  await enrichRun(['f1'], { lastfmTags: false, lyrics: true, discogsTags: true });
  assert.equal(stamped('f1'), false, 'a failure stamps nothing');
  assert.ok(db.getTrack('f1')!.enrichedAt, 'the run enriched it (lyrics on)');
  // The next run's scope no longer holds it (tagged since): only the due mark keeps it.
  reply(hit(5, 'Flaky Act - Bad Luck', ['Dub']));
  await enrichRun([], { lastfmTags: false, discogsTags: true });
  assert.deepEqual(db.getTrack('f1')!.discogsTags, ['dub', 'electronic']);
  assert.equal(db.discogsAlbumRows().find((r) => r.id === 'f1')!.discogsDue, false, 'the answer settles it');
});

test('--discogs-backfill looks up the old tracks, on request only, and marks nothing due', async () => {
  processed('o1', 'Old Act', 'Old Record', ['rock']);
  processed('o2', 'Old Act', 'Old Record', null);
  assert.equal(discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity }).albums.length, 0);
  const s = discogsTagScope(db.discogsAlbumRows(), { reEnrich: false, ids: [], limit: Infinity, backfill: true });
  assert.deepEqual(s.albums.map((a) => a.ids), [['o1', 'o2']]);
  assert.deepEqual(s.due, [], 'a backfill left unfinished never becomes a normal run\'s work');
  reply(none, none, none); // album master, release, then the fragment's song
  const lines = await enrichRun([], { lastfmTags: false, discogsTags: true }, { discogsBackfill: true });
  assert.equal(stamped('o1'), true);
  assert.ok(lines.some((l) => l.includes('2 tracks on 1 album for Discogs genres and styles (the whole library, on request)')), lines.join('\n'));
});

test('a --rescan re-enrich (the Re-scan tab) keeps the Discogs answers; a scoped --re-enrich asks again', async () => {
  processed('r1', 'Old Act', 'Old Record', ['rock']);
  processed('r2', 'Old Act', 'Old Record', null);
  processed('r3', 'Old Act', 'Old Record', null);
  processed('r4', 'Old Act', 'Old Record', null);
  db.recordDiscogsTags(['r1', 'r2', 'r3', 'r4'], { tags: ['house'], ref: 'master/9', via: 'album' });
  const ids = ['r1', 'r2', 'r3', 'r4'];
  const lines = await enrichRun(ids, { lastfmTags: false, lyrics: true, discogsTags: true }, { rescan: true }, true);
  assert.equal(seen.filter((u) => u.hostname === 'api.discogs.com').length, 0, 'no Discogs request over the already-enriched library');
  assert.ok(!lines.some((l) => /album.* Discogs|Discogs genres and styles for/.test(l)), lines.join('\n'));
  assert.deepEqual(db.getTrack('r1')!.discogsTags, ['house']);

  reply(hit(10, 'Old Act - Old Record', ['Dub']));
  await enrichRun(ids, { lastfmTags: false, lyrics: true, discogsTags: true }, {}, true);
  assert.equal(seen.filter((u) => u.hostname === 'api.discogs.com').length, 1, '--re-enrich without --rescan re-asks its albums');
  assert.deepEqual(db.getTrack('r4')!.discogsTags, ['dub', 'electronic']);
});

test('the scope line says which tracks and why the rest is not asked', () => {
  const scope = (backfill: boolean) => F.enrichScope({
    lastfm: false, lyrics: false, tracks: 0, trackTags: 0, years: 0, discogs: { tracks: 28, albums: 9, backfill }, pool: 900,
  });
  assert.equal(scope(false),
    '28 tracks on 9 albums for Discogs genres and styles (only tracks enriched this run; the rest of the library is looked up only on request), out of 900 in the library');
  assert.equal(scope(true), '28 tracks on 9 albums for Discogs genres and styles (the whole library, on request), out of 900 in the library');
});
