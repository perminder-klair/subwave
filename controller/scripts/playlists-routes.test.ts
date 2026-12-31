// The playlist builder's routes (routes/playlists.ts), driven against a faked
// Navidrome. Pins the things the builder's editor rests on:
//
//  * an opened playlist is the whole playlist: a never-play track stays, and is
//    flagged, because the editor saves back the list it was shown;
//  * a synced playlist answers its recipe, and a save cannot replace that
//    recipe with one that has nothing to match on (which the pool would read as
//    "the whole library");
//  * a save says what it was told about the comment and the visibility, and
//    nothing new when it was told nothing;
//  * a write answers what landed, not what was sent, and a source that refuses it
//    is a 409, never a 5xx a client reads as "it may have saved";
//  * a sync never deletes a recipe, whatever the music server answers;
//  * the flow read speaks in positions, so a deck holding a track twice works.
//
// Run: npm test -- playlists-routes

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const dir = mkdtempSync(join(tmpdir(), 'subwave-playlists-routes-'));
process.env.STATE_DIR = dir;
process.env.ADMIN_USER = 'pl-admin';
process.env.ADMIN_PASS = 'pl-pass';
process.env.NAVIDROME_URL = 'http://playlists-library.invalid';

// Every Subsonic call the routes make, recorded, and answered from here.
const calls: Array<{ method: string; params: URLSearchParams }> = [];
let playlistEntries: Array<Record<string, unknown>> = [];
// Set by a test: what a method answers instead of the default.
const answers = new Map<string, () => Response>();
const subsonicError = (code: number, message: string) => () =>
  Response.json({ 'subsonic-response': { status: 'failed', version: '1.16.1', error: { code, message } } });
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname !== 'playlists-library.invalid') return realFetch(input, init);
  const method = url.pathname.split('/').at(-1)!.replace(/\.view$/, '');
  calls.push({ method, params: url.searchParams });
  const answer = answers.get(method);
  if (answer) return answer();
  const ok = (body: Record<string, unknown> = {}) =>
    Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...body } });
  if (method === 'getPlaylist') {
    return ok({ playlist: { id: 'pl-1', name: 'Late Drive', comment: 'night roads', public: false, entry: playlistEntries } });
  }
  if (method === 'createPlaylist') {
    return ok({ playlist: { id: url.searchParams.get('playlistId') || 'pl-new', name: url.searchParams.get('name') } });
  }
  return ok();
};

const express = (await import('express')).default;
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
await library.load();
const blocklist = await import('../src/music/blocklist.js');
await blocklist.load();
const recipes = await import('../src/music/playlist-recipes.js');
const { router } = await import('../src/routes/playlists.js');

const d = db.requireDb();
function track(id: string, o: Record<string, unknown> = {}) {
  const r: Record<string, unknown> = { id, title: id, artist: 'Act', album: 'Record', moods: JSON.stringify(['warm']), ...o };
  const keys = Object.keys(r);
  d.prepare(`INSERT INTO tracks (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => r[k]));
}
track('t-120', { bpm: 120, musical_key: '8A', energy: 'low' });
track('t-123', { bpm: 123, musical_key: '8A', energy: 'medium' });
track('t-126', { bpm: 126, musical_key: '8A', energy: 'high' });
track('t-blocked', { bpm: 122, musical_key: '8A', title: 'Blocked One' });
track('t-bare');
await blocklist.add({ type: 'track', id: 't-blocked', name: 'Blocked One' });

const app = express();
app.use(express.json());
app.use(router);
const { server, url: base } = await listen(app);
server.unref();
after(async () => {
  globalThis.fetch = realFetch;
  db.close();
  await removeTempDir(dir);
});
beforeEach(() => {
  calls.length = 0;
  answers.clear();
  for (const r of recipes.list()) recipes.remove(r.playlistId);
});

const auth = { Authorization: `Basic ${Buffer.from('pl-admin:pl-pass').toString('base64')}` };
async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const r = await realFetch(`${base}${path}`, {
    method,
    headers: { ...auth, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() as T };
}
const sent = (method: string) => calls.filter(c => c.method === method);

type Detail = {
  name: string; comment: string; public: boolean; synced: boolean;
  entries: Array<{ id: string; bpm: number | null; key: string | null; blockedBy: { name?: string | null } | null }>;
  sync: null | { recipe: { prompt?: string; seedTrackIds: string[] }; seeds: Array<{ id: string; title: string }>; perSyncCap: number; history: unknown[] };
};

test('every playlist route is admin-only', async () => {
  assert.equal((await realFetch(`${base}/playlists/pl-1`)).status, 401);
  assert.equal((await realFetch(`${base}/playlists/flow`, { method: 'POST' })).status, 401);
});

test('an opened playlist keeps its never-play tracks, flagged, with what the station measured', async () => {
  playlistEntries = [
    { id: 't-120', title: 'One', artist: 'Act', duration: 200 },
    { id: 't-blocked', title: 'Blocked One', artist: 'Act', duration: 180 },
    { id: 't-bare', title: 'Bare', artist: 'Act', duration: 100 },
  ];
  const { status, body } = await call<Detail>('GET', '/playlists/pl-1');
  assert.equal(status, 200);
  assert.deepEqual(body.entries.map(e => e.id), ['t-120', 't-blocked', 't-bare'], 'nothing dropped: the editor saves this list back');
  assert.equal(body.entries[0]!.blockedBy, null);
  assert.equal(body.entries[1]!.blockedBy?.name, 'Blocked One');
  assert.equal(body.entries[0]!.bpm, 120);
  assert.equal(body.entries[0]!.key, '8A');
  assert.equal(body.entries[2]!.bpm, null, 'an unmeasured tempo is absent, never 0');
  assert.deepEqual([body.name, body.comment, body.public], ['Late Drive', 'night roads', false]);
  assert.equal(body.synced, false);
  assert.equal(body.sync, null);
});

test('a synced playlist answers its recipe, with its seed tracks by name', async () => {
  recipes.upsert({ playlistId: 'pl-1', name: 'Late Drive', recipe: { prompt: 'night roads', seedTrackIds: ['t-120', 'gone'], knobs: { moods: ['warm'] }, sources: {} }, perSyncCap: 10 });
  const { body } = await call<Detail>('GET', '/playlists/pl-1');
  assert.equal(body.synced, true);
  assert.equal(body.sync!.recipe.prompt, 'night roads');
  assert.equal(body.sync!.perSyncCap, 10);
  assert.deepEqual(body.sync!.seeds, [{ id: 't-120', title: 't-120', artist: 'Act' }, { id: 'gone', title: '', artist: '' }]);
});

test('a save cannot replace a stored recipe with one that matches the whole library', async () => {
  const stored = { prompt: 'night roads', seedTrackIds: [], knobs: {}, sources: {} };
  recipes.upsert({ playlistId: 'pl-1', name: 'Late Drive', recipe: stored });
  // What an untouched rail sends: knobs that filter nothing.
  const empty = { seedTrackIds: [], knobs: { targetCount: 25, energyArc: 'flat', moods: [], artistSpacing: 2 }, sources: { recentlyAdded: false } };
  const kept = await call<{ synced: boolean }>('POST', '/playlists', { name: 'Late Drive II', songIds: ['t-120'], playlistId: 'pl-1', keepInSync: true, recipe: empty });
  assert.equal(kept.body.synced, true);
  assert.equal(recipes.get('pl-1')!.recipe.prompt, 'night roads', 'the stored recipe stands');
  assert.equal(recipes.get('pl-1')!.name, 'Late Drive II');

  // With nothing stored there is nothing to keep: the playlist saves, unsynced.
  const fresh = await call<{ synced: boolean; playlist: { id: string } }>('POST', '/playlists', { name: 'Fresh', songIds: ['t-120'], keepInSync: true, recipe: empty });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.synced, false);
  assert.equal(recipes.get(fresh.body.playlist.id), undefined);

  // A recipe with intent replaces it, and carries the cap.
  const real = await call<{ synced: boolean }>('POST', '/playlists', { name: 'Late Drive II', songIds: ['t-120'], playlistId: 'pl-1', keepInSync: true, perSyncCap: 7, recipe: { ...empty, prompt: 'dawn' } });
  assert.equal(real.body.synced, true);
  assert.equal(recipes.get('pl-1')!.recipe.prompt, 'dawn');
  assert.equal(recipes.get('pl-1')!.perSyncCap, 7);

  await call('POST', '/playlists', { name: 'Late Drive II', songIds: ['t-120'], playlistId: 'pl-1', keepInSync: false });
  assert.equal(recipes.get('pl-1'), undefined, 'turning sync off drops the recipe');
});

test('a save carries the comment and the visibility it was given, and nothing new otherwise', async () => {
  await call('POST', '/playlists', { name: 'Old Caller', songIds: ['t-120'], playlistId: 'pl-1' });
  const legacy = sent('updatePlaylist').at(-1)!.params;
  assert.equal(legacy.get('public'), 'true', 'a caller that says nothing overwrites as before');
  assert.equal(legacy.has('comment'), false);

  calls.length = 0;
  await call('POST', '/playlists', { name: 'Private', songIds: ['t-120'], playlistId: 'pl-1', comment: '  for the late show  ', public: false });
  const told = sent('updatePlaylist').at(-1)!.params;
  assert.equal(told.get('public'), 'false');
  assert.equal(told.get('comment'), 'for the late show');

  calls.length = 0;
  await call('POST', '/playlists', { name: 'New Plain', songIds: ['t-120'] });
  assert.equal(sent('updatePlaylist').some(c => c.params.has('comment')), false, 'a plain create sends no comment');
  calls.length = 0;
  await call('POST', '/playlists', { name: 'New Private', songIds: ['t-120'], comment: 'mine', public: false });
  const created = sent('updatePlaylist').at(-1)!.params;
  assert.deepEqual([created.get('playlistId'), created.get('comment'), created.get('public')], ['pl-new', 'mine', 'false']);
});

test('a rename follows to the recipe', async () => {
  recipes.upsert({ playlistId: 'pl-1', name: 'Late Drive', recipe: { prompt: 'x', seedTrackIds: [], knobs: {}, sources: {} } });
  assert.equal((await call('PATCH', '/playlists/pl-1', { name: 'Dawn Drive' })).status, 200);
  assert.equal(recipes.get('pl-1')!.name, 'Dawn Drive');
});

test('the flow read speaks in positions, so a track held twice works', async () => {
  type Flow = { order: number[]; seams: Array<{ fit: number; why: string } | null>; facts: Array<{ bpm: number | null; key: string | null }> };
  const ids = ['t-126', 't-120', 't-bare', 't-123', 't-120'];
  const plain = await call<Flow>('POST', '/playlists/flow', { songIds: ids });
  assert.equal(plain.status, 200);
  assert.deepEqual(plain.body.order, [0, 1, 2, 3, 4], 'unarranged: the order sent');
  assert.equal(plain.body.seams.length, 4);
  assert.equal(plain.body.seams[1], null, 'into an unmeasured track');
  assert.equal(plain.body.seams[3]!.why, '−3 BPM · same key');
  assert.deepEqual(plain.body.facts.map(f => f.bpm), [126, 120, null, 123, 120]);

  const arranged = await call<Flow>('POST', '/playlists/flow', { songIds: ids, arrange: true, arc: 'flat' });
  assert.deepEqual([...arranged.body.order].sort((a, b) => a - b), [0, 1, 2, 3, 4], 'a permutation of the positions');
  assert.equal(arranged.body.order[0], 0, 'a flat arc keeps the opener');
  assert.equal(arranged.body.facts.length, 5);
  assert.deepEqual(arranged.body.facts.map(f => f.bpm), arranged.body.order.map(i => plain.body.facts[i]!.bpm), 'facts follow the order answered');

  assert.equal((await call('POST', '/playlists/flow', { songIds: [] })).status, 400);
});

test('the match count is the library\'s own filter, and an empty filter is the whole library', async () => {
  const all = await call<{ total: number; library: number }>('POST', '/playlists/match', { knobs: {} });
  assert.equal(all.body.total, 5);
  const low = await call<{ total: number }>('POST', '/playlists/match', { knobs: { energies: ['low'] } });
  assert.equal(low.body.total, 1);
  // Two energies are not one filter library.db can apply: counted as none.
  const two = await call<{ total: number }>('POST', '/playlists/match', { knobs: { energies: ['low', 'high'], moods: 'garbage' } });
  assert.equal(two.body.total, 5);
});

test('a write answers what landed: songs the playlist cannot hold are counted out', async () => {
  // A combined library keeps only the ids the playlist's own server holds.
  playlistEntries = [{ id: 't-120' }, { id: 't-blocked' }];
  const made = await call<{ added: number; skipped: number }>('POST', '/playlists', { name: 'Mixed', songIds: ['t-120', 'plex-1', 't-blocked', 'plex-2'] });
  assert.equal(made.status, 200);
  assert.deepEqual([made.body.added, made.body.skipped], [2, 2], 'a never-play track that landed is not counted out');
  const more = await call<{ added: number; skipped: number }>('POST', '/playlists/pl-1/tracks', { songIds: ['t-120', 'plex-3'] });
  assert.deepEqual([more.body.added, more.body.skipped], [1, 1]);
});

test('a save that cannot be read back still succeeds, and claims nothing was left out', async () => {
  answers.set('getPlaylist', () => new Response('busy', { status: 503 }));
  const made = await call<{ added: number; skipped: number }>('POST', '/playlists', { name: 'Fine', songIds: ['t-120', 't-123'] });
  assert.equal(made.status, 200);
  assert.deepEqual([made.body.added, made.body.skipped], [2, 0]);
});

test('a source that refuses the write is a 409 in plain words; any other failure stays a 500', async () => {
  // Asked for by name: with no `store`, the station keeps what the server refuses.
  const save = () => call<{ error: string }>('POST', '/playlists', { name: 'No', songIds: ['t-120'], store: 'server' });
  answers.set('createPlaylist', subsonicError(0, 'createPlaylist is not supported by the folder music source'));
  const none = await save();
  assert.equal(none.status, 409);
  assert.match(none.body.error, /can't save playlists/);
  answers.set('createPlaylist', subsonicError(0, 'none of these tracks are in Jellyfin, so its playlist cannot hold them'));
  const foreign = await save();
  assert.equal(foreign.status, 409);
  assert.match(foreign.body.error, /None of these tracks are in Jellyfin/);
  answers.set('createPlaylist', subsonicError(0, 'internal error'));
  assert.equal((await save()).status, 500);

  // Unsupported after the create landed: the playlist exists, so never "nothing was saved".
  answers.clear();
  answers.set('updatePlaylist', subsonicError(0, 'updatePlaylist is not supported by the thing music source'));
  assert.equal((await save()).status, 500);
  // An append is that one call, so there nothing was written.
  assert.equal((await call('POST', '/playlists/pl-1/tracks', { songIds: ['t-120'] })).status, 409);
});

// Ids go up 100 at a time and the router judges each request alone.
test('a first hundred the playlist cannot hold does not refuse the rest', async () => {
  const foreign = Array.from({ length: 100 }, (_, i) => `plex-${i}`);
  const own = Array.from({ length: 150 }, (_, i) => `nd-${i}`);
  const sent = () => calls.filter((c) => c.method === 'createPlaylist' || c.method === 'updatePlaylist')
    .map((c) => [...c.params.getAll('songId'), ...c.params.getAll('songIdToAdd')]).filter((ids) => ids.length);
  answers.set('createPlaylist', () => (sent().at(-1)!.some((id) => id.startsWith('nd-'))
    ? Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', playlist: { id: 'pl-1' } } })
    : subsonicError(0, 'none of these tracks are in Navidrome, so its playlist cannot hold them')()));
  playlistEntries = own.map((id) => ({ id }));

  const saved = await call<{ added: number; skipped: number }>('POST', '/playlists', { name: 'Mixed', playlistId: 'pl-1', songIds: [...foreign, ...own] });
  assert.equal(saved.status, 200);
  assert.deepEqual([saved.body.added, saved.body.skipped], [150, 100]);
  assert.deepEqual(sent().slice(1).flat(), own, 'the rest lands, in order');

  calls.length = 0;
  const none = await call('POST', '/playlists', { name: 'Mixed', playlistId: 'pl-1', songIds: [...foreign, ...foreign.map((id) => `${id}b`)] });
  assert.equal(none.status, 409, 'nothing in the whole list fits');
  assert.ok(calls.every((c) => c.method === 'createPlaylist'), 'and nothing was written');
});

// A source switch leaves every recipe pointing at the old server's playlists,
// and an outage answers nothing at all. Both used to delete the recipe.
test('a sync never deletes a recipe', async () => {
  const { syncAllAfterTag } = await import('../src/music/playlist-sync.js');
  const recipe = { prompt: 'night roads', seedTrackIds: [], knobs: {}, sources: {} };
  recipes.upsert({ playlistId: 'pl-old', name: 'Old server', recipe });

  answers.set('getPlaylist', subsonicError(70, 'Playlist not found'));
  await syncAllAfterTag();
  assert.ok(recipes.get('pl-old'), 'not on this source: skipped and kept');
  assert.equal((await call('POST', '/playlists/pl-old/sync')).status, 404);
  assert.ok(recipes.get('pl-old'));

  answers.set('getPlaylist', () => new Response('down', { status: 502 }));
  await syncAllAfterTag();
  assert.equal((await call('POST', '/playlists/pl-old/sync')).status, 500, 'an outage is not "gone"');
  assert.ok(recipes.get('pl-old'));
  assert.equal(recipes.get('pl-old')!.lastSyncedAt, null, 'nothing was synced, so the cutoff stands');
});

test('a playlist saved on the station never reaches the server, and lists beside its own', async () => {
  const made = await call<{ playlist: { id: string }; added: number; skipped: number; synced: boolean }>('POST', '/playlists', {
    name: 'Ours', songIds: ['t-120', 't-123'], store: 'station', comment: 'kept here', keepInSync: true,
    recipe: { prompt: 'night roads', seedTrackIds: [], knobs: {}, sources: {} },
  });
  assert.equal(made.status, 200);
  const { id } = made.body.playlist;
  assert.deepEqual([made.body.added, made.body.skipped, made.body.synced], [2, 0, true]);
  assert.deepEqual(calls, []);
  assert.ok(recipes.get(id), 'a station playlist can follow a recipe too');

  answers.set('getPlaylists', () => Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', playlists: { playlist: [{ id: 'pl-1', name: 'Late Drive', songCount: 3 }] } } }));
  const { body } = await call<{ playlists: Array<{ id: string; source: string; songCount: number; comment: string; synced: boolean }> }>('GET', '/playlists');
  assert.deepEqual(body.playlists.map((p) => [p.id, p.source, p.songCount, p.comment, p.synced]), [[id, 'station', 2, 'kept here', true], ['pl-1', 'server', 3, '', false]]);
  const opened = await call<Detail>('GET', `/playlists/${id}`);
  assert.deepEqual(opened.body.entries.map((e) => [e.id, e.bpm]), [['t-120', 120], ['t-123', 123]]);
  assert.ok(!('missing' in opened.body.entries[0]!), 'said only of a track the library lost');

  assert.equal((await call('PATCH', `/playlists/${id}`, { name: 'Ours II' })).status, 200);
  assert.equal((await call('DELETE', `/playlists/${id}/tracks`, { indexes: [0] })).status, 200);
  const after = await call<Detail>('GET', `/playlists/${id}`);
  assert.deepEqual([after.body.name, after.body.entries.map((e) => e.id)], ['Ours II', ['t-123']]);
  assert.equal((await call('DELETE', `/playlists/${id}`)).status, 200);
  assert.equal(recipes.get(id), undefined);
});

test('the stores read is not mistaken for a playlist called "stores"', async () => {
  const { status, body } = await call<{ server: boolean; default: string }>('GET', '/playlists/stores');
  assert.equal(status, 200);
  assert.deepEqual(body, { server: true, default: 'server' });
});
