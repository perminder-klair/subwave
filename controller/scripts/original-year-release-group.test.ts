// Album-level original-year lookup from the MusicBrainz release group (#2402):
// a plain single-artist reissue gets its true first-release year from the
// release group's first-release-date, with a two-year margin and a compilation
// guard. One request per album; answered albums are remembered; errors retry;
// the operator can undo and the album is not re-applied.

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';

const stateDir = mkdtempSync(join(tmpdir(), 'subwave-release-group-'));
process.env.STATE_DIR = stateDir;
delete process.env.DISCOGS_TOKEN;

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const policy = await import('../src/music/original-year-policy.js');
const { _setMusicBrainzGapForTests, lookupReleaseGroupYear } = await import('../src/music/musicbrainz.js');
const { runAlbumYearLookups, dueAlbumYearCandidates } = await import('../src/music/original-year.js');
_setMusicBrainzGapForTests(0);
await settings.load();
await db.open({ embeddingDim: 8, adoptStoredDim: true });

const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  db.close?.();
  await removeTempDir(stateDir);
});

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
let replies: Reply[] = [];
let seen: string[] = [];
beforeEach(() => {
  replies = [];
  seen = [];
  db.requireDb().exec(`DELETE FROM track_facet_status; DELETE FROM tracks; DELETE FROM album_year_lookup;`);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    seen.push(url.pathname + url.search);
    const r = replies.shift();
    if (!r) throw new Error(`unexpected request ${url.pathname}`);
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status, headers: { 'Content-Type': 'application/json', ...(r.headers ?? {}) },
    });
  }) as typeof fetch;
});

const group = (year: string, secondary: string[] = []) => ({
  status: 200,
  body: { id: 'rg-moanin', title: "Moanin'", 'first-release-date': year, 'secondary-types': secondary },
});
const releaseWithGroup = (year: string, secondary: string[] = []) => ({
  status: 200,
  body: { id: 'rel-1', 'release-group': { id: 'rg-moanin', title: "Moanin'", 'first-release-date': year, 'secondary-types': secondary } },
});
const seed = (id: string, o: Record<string, unknown> = {}) =>
  db.upsertTrackMeta(id, {
    title: `Song ${id}`, artist: 'Art Blakey', album: "Moanin'", albumArtist: 'Art Blakey',
    year: 2022, eraUntrusted: false, isCompilation: false,
    albumMusicBrainzId: 'rel-1', albumReleaseGroupId: 'rg-moanin', ...o,
  });

// ── pure policy ───────────────────────────────────────────────────────────

test('the margin: two years earlier applies, one year does not, and a compilation never does', () => {
  assert.equal(policy.releaseGroupYearApplies({ firstYear: 1958, taggedYear: 2022 }), true);
  assert.equal(policy.releaseGroupYearApplies({ firstYear: 2021, taggedYear: 2022 }), false, 'one year is not enough');
  assert.equal(policy.releaseGroupYearApplies({ firstYear: 2020, taggedYear: 2022 }), true);
  assert.equal(policy.releaseGroupYearApplies({ firstYear: 1958, taggedYear: 2022, secondaryTypes: ['Compilation'] }), false);
  assert.equal(policy.releaseGroupYearApplies({ firstYear: 1958, taggedYear: 2022, secondaryTypes: ['Live'] }), true);
  assert.equal(policy.releaseGroupYearApplies({ firstYear: null, taggedYear: 2022 }), false);
  assert.equal(policy.releaseGroupYearApplies({ firstYear: 1958, taggedYear: null }), false);
  assert.equal(policy.isCompilationReleaseGroup([' compilation ']), true);
  assert.equal(policy.isCompilationReleaseGroup(['Album']), false);
  assert.equal(policy.releaseGroupAlbumKey('rg-1', 'rel-1'), 'rg:rg-1');
  assert.equal(policy.releaseGroupAlbumKey(null, 'rel-1'), 'rel:rel-1');
  assert.equal(policy.releaseGroupAlbumKey(' ', null), null);
});

// ── the MusicBrainz release-group client ──────────────────────────────────

test('direct release-group id and release-id fallback both resolve the first year', async () => {
  replies.push(group('1958-08-07'));
  assert.deepEqual(await lookupReleaseGroupYear({ releaseGroupId: 'rg-moanin' }), {
    kind: 'found', year: 1958, releaseGroupId: 'rg-moanin', secondaryTypes: [],
  });
  assert.match(seen[0], /^\/ws\/2\/release-group\/rg-moanin\?fmt=json$/);

  replies.push(releaseWithGroup('1958'));
  const rel = await lookupReleaseGroupYear({ releaseId: 'rel-1' });
  assert.deepEqual(rel, { kind: 'found', year: 1958, releaseGroupId: 'rg-moanin', secondaryTypes: [] });
  assert.match(seen[1], /^\/ws\/2\/release\/rel-1\?inc=release-groups&fmt=json$/);
});

test('a 404 is not-found and a 503 is retried once then reported as error', async () => {
  replies.push({ status: 404 });
  assert.deepEqual(await lookupReleaseGroupYear({ releaseGroupId: 'rg-missing' }), {
    kind: 'not-found', releaseGroupId: 'rg-missing',
  });
  replies.push({ status: 503, headers: { 'Retry-After': '0' } }, { status: 503, headers: { 'Retry-After': '0' } });
  const err = await lookupReleaseGroupYear({ releaseGroupId: 'rg-busy' });
  assert.equal(err.kind, 'error');
  assert.equal(seen.length, 3);
});

// ── the album pass ────────────────────────────────────────────────────────

test('an ordinary single-artist reissue takes the release-group year, with source and vector mark', async () => {
  seed('m1');
  db.upsertTrackVector('m1', new Array(8).fill(0.01), 2022);
  replies.push(group('1958-08-07'));
  const stats = await runAlbumYearLookups();
  assert.deepEqual(stats, { albums: 1, found: 1, notFound: 0, errors: 0, tracks: 1 });
  const t = db.getTrack('m1')!;
  assert.equal(t.originalYear, 1958);
  assert.equal(t.originalYearSource, 'musicbrainz-release-group');
  assert.equal(t.eraUntrusted, false, 'the detection verdict is untouched');
  assert.ok(t.originalYearCheckedAt);
  assert.equal(db.resolvedEraYearForTrack('m1'), 1958);
  assert.ok(db.textVectorDirtyIds().includes('m1'), 'the Era: line moved, so the vector is due again');
  const facet = db.requireDb()
    .prepare(`SELECT status, reason FROM track_facet_status WHERE track_id = 'm1' AND facet = 'year'`)
    .get() as { status: string; reason: string };
  assert.deepEqual(facet, { status: 'ok', reason: 'musicbrainz-release-group' });
});

test('one year earlier and a Compilation release group are left alone and not re-asked', async () => {
  seed('close', { year: 1959 });
  replies.push(group('1958'));
  assert.deepEqual(await runAlbumYearLookups(), { albums: 1, found: 1, notFound: 0, errors: 0, tracks: 0 });
  assert.equal(db.getTrack('close')!.originalYear, null);
  assert.deepEqual(dueAlbumYearCandidates(), [], 'the album was answered');

  seed('comp', { album: 'Comp LP' });
  replies.push(group('1958', ['Compilation']));
  await runAlbumYearLookups();
  assert.equal(db.getTrack('comp')!.originalYear, null);
  assert.deepEqual(dueAlbumYearCandidates(), []);
});

test('a per-track manual year, MusicBrainz or Discogs answer is never replaced by the album pass', async () => {
  seed('manual', { year: 2022 });
  db.setManualOriginalYear('manual', 1970);
  seed('mb', { year: 2022 });
  db.setOriginalYear('mb', 1969, 'musicbrainz');
  seed('disc', { year: 2022 });
  db.setOriginalYear('disc', 1968, 'discogs');
  assert.deepEqual(dueAlbumYearCandidates(), [], 'all three albums are already resolved');
});

test('each album is asked once; a new track of an answered album takes the year without a request', async () => {
  seed('m1');
  replies.push(group('1958'));
  await runAlbumYearLookups();
  assert.deepEqual(dueAlbumYearCandidates(), []);
  assert.equal((await runAlbumYearLookups()).albums, 0);
  assert.equal(seen.length, 1, 'one request for the album');

  seed('m2', { title: 'Moanin (Alt)' });
  // A walk of a track added after the answer applies the remembered year.
  assert.equal(db.applyStoredAlbumYear('m2', policy.releaseGroupAlbumKey('rg-moanin', 'rel-1')!), true);
  assert.equal(db.getTrack('m2')!.originalYear, 1958);
  assert.equal(db.getTrack('m2')!.originalYearSource, 'musicbrainz-release-group');
});

test('a release-id lookup learns and stores the release-group id', async () => {
  seed('r1', { albumReleaseGroupId: null });
  replies.push(releaseWithGroup('1958'));
  await runAlbumYearLookups();
  assert.equal(db.getTrack('r1')!.originalYear, 1958);
  assert.equal(db.getTrack('r1')!.albumReleaseGroupId, 'rg-moanin');
  assert.deepEqual(dueAlbumYearCandidates(), []);
});

test('an error records nothing and the album is tried again', async () => {
  seed('e1');
  replies.push({ status: 503, headers: { 'Retry-After': '0' } }, { status: 503, headers: { 'Retry-After': '0' } });
  assert.deepEqual(await runAlbumYearLookups(), { albums: 0, found: 0, notFound: 0, errors: 1, tracks: 0 });
  assert.equal(db.getTrack('e1')!.originalYear, null);
  assert.equal(dueAlbumYearCandidates().length, 1, 'still owed');
  replies.push(group('1958'));
  assert.equal((await runAlbumYearLookups()).tracks, 1);
  assert.deepEqual(dueAlbumYearCandidates(), []);
});

test('undoing an album release-group year clears it and is not re-applied', async () => {
  seed('u1');
  replies.push(group('1958'));
  await runAlbumYearLookups();
  assert.equal(db.getTrack('u1')!.originalYear, 1958);
  db.setManualOriginalYear('u1', null);
  const t = db.getTrack('u1')!;
  assert.equal(t.originalYear, null);
  assert.equal(t.originalYearSource, null);
  assert.deepEqual(dueAlbumYearCandidates(), [], 'a dismissed album is not asked again');
  assert.equal(db.applyStoredAlbumYear('u1', policy.releaseGroupAlbumKey('rg-moanin', 'rel-1')!), false);
  replies.push(group('1958'));
  await runAlbumYearLookups();
  assert.equal(seen.length, 1, 'no new request for the dismissed album');
  assert.equal(db.getTrack('u1')!.originalYear, null);
});

test('clearing a hand-set year never dissmisses a sibling album-tag year, nor touches a per-track lookup', () => {
  seed('s1', { originalYear: 1973, eraUntrusted: false });
  assert.equal(db.getTrack('s1')!.originalYearSource, 'album-tag');
  db.setManualOriginalYear('s1', null);
  assert.equal(db.getTrack('s1')!.originalYear, 1973);
  assert.equal(db.getTrack('s1')!.originalYearSource, 'album-tag');
});
