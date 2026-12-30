// The station's own playlists (music/station-playlists.ts, music/playlists.ts),
// with a faked music server beside them. Pins what they are for:
//
//  * they work with no playlists on the server, and hold tracks from anywhere;
//  * a track keeps its place when its id changes, and is flagged, never dropped,
//    when the library loses it;
//  * a library reset and a backup restore leave them standing;
//  * every reader gets one list, and the server's half behaves as before.
//
// Run: npm test -- station-playlists

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const dir = mkdtempSync(join(tmpdir(), 'subwave-station-playlists-'));
process.env.STATE_DIR = dir;
process.env.NAVIDROME_URL = 'http://station-playlists.invalid';

const calls: string[] = [];
const songs = new Map<string, Record<string, unknown>>();
let serverLists: Array<Record<string, unknown>> = [];
/** Set by a test: what a method answers instead of the default. */
const answers = new Map<string, () => Response>();
const reply = (body: Record<string, unknown>) => Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...body } });
const refuse = (code: number, message: string) => () =>
  Response.json({ 'subsonic-response': { status: 'failed', version: '1.16.1', error: { code, message } } });
/** What GET /internal/serving answers; null = the router is down. */
let serving: { sources: number; playlists: boolean } | null = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.pathname === '/internal/serving') {
    if (!serving) throw new TypeError('fetch failed');
    return Response.json(serving);
  }
  if (url.hostname !== 'station-playlists.invalid') return realFetch(input, init);
  const method = url.pathname.split('/').at(-1)!.replace(/\.view$/, '');
  calls.push(method);
  const answer = answers.get(method);
  if (answer) return answer();
  if (method === 'getPlaylists') return reply({ playlists: { playlist: serverLists } });
  if (method === 'createPlaylist') return reply({ playlist: { id: 'srv-new', name: url.searchParams.get('name') } });
  if (method === 'getSong') {
    const song = songs.get(url.searchParams.get('id')!);
    return song ? reply({ song }) : refuse(70, 'Song not found')();
  }
  return reply({});
};

const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
await library.load();
const store = await import('../src/music/station-playlists.js');
const playlists = await import('../src/music/playlists.js');
const subsonic = await import('../src/music/subsonic.js');
const blocklist = await import('../src/music/blocklist.js');
await blocklist.load();
const { recordHeldRows } = await import('../src/music/held-rows.js');
const { resolveShowPlaylistPool, resolveExcludedPlaylistIds, clearPlaylistCache } = await import('../src/music/show-playlist.js');
const { canonicalId } = await import('../src/music/id-canonical.js');
const musicSource = await import('../src/setup/music-source.js');
const { clearSourceSwitch } = await import('../src/music/source-switch.js');
const { musicSelectionSchema } = await import('../src/schemas/music-source.js');

function row(id: string, title: string, o: { artist?: string; album?: string; duration?: number } = {}) {
  db.upsertTrackMeta(id, { title, artist: o.artist ?? 'Act', album: o.album ?? 'Record', year: 2001, genres: ['Dub'], duration: o.duration ?? 200 } as any);
}
const dropRow = (id: string) => db.requireDb().prepare('DELETE FROM tracks WHERE id = ?').run(id);
const ids = async (id: string) => (await playlists.getPlaylist(id)).map((s) => s.id);
const LATER = () => new Date(Date.now() + 1000).toISOString();

after(async () => {
  globalThis.fetch = realFetch;
  store.close();
  db.close();
  await removeTempDir(dir);
});
beforeEach(async () => {
  calls.length = 0;
  answers.clear();
  songs.clear();
  serverLists = [];
  serving = null;
  clearPlaylistCache();
  recordHeldRows([]);
  musicSource.setCurrentSelection(musicSelectionSchema.parse({ mode: 'navidrome' }));
  await store.load();
  for (const p of store.list()) store.remove(p.id);
  db.requireDb().prepare('DELETE FROM tracks').run();
  row('a', 'One', { duration: 100 });
  row('b', 'Two', { duration: 200 });
  row('plex-c', 'Three', { duration: 300 });
});

test('a station playlist holds tracks from any source, in order and with repeats, and no server call makes it', async () => {
  const p = await playlists.createPlaylist('Mixed', ['plex-c', 'a', 'plex-c'], { store: 'station' });
  assert.ok(playlists.isStationPlaylistId(p.id));
  assert.equal(canonicalId(p.id), p.id, 'an id rotation never rewrites it');
  assert.deepEqual(await ids(p.id), ['plex-c', 'a', 'plex-c']);
  assert.deepEqual(calls, []);
  const [first] = await playlists.getPlaylist(p.id);
  assert.deepEqual([first.title, first.artist, first.duration, first.genres], ['Three', 'Act', 300, ['Dub']], 'a row the queue and the show filters can read');

  await playlists.addToPlaylist(p.id, ['b']);
  await playlists.removeFromPlaylist(p.id, [0]);
  assert.deepEqual(await ids(p.id), ['a', 'plex-c', 'b'], 'removal is by position: the other copy stays');
  await playlists.updatePlaylistMeta(p.id, { name: 'Renamed' });
  const detail = await playlists.getPlaylistDetail(p.id);
  assert.deepEqual([detail.name, detail.comment, detail.songs.length], ['Renamed', '', 3]);
  await playlists.createPlaylist('Renamed', ['b'], { playlistId: p.id });
  assert.deepEqual(await ids(p.id), ['b']);
  await playlists.deletePlaylist(p.id);
  await assert.rejects(playlists.getPlaylist(p.id), subsonic.isNotFound, 'gone reads as a server says it');
  await assert.rejects(playlists.addToPlaylist(p.id, ['a']), subsonic.isNotFound);
});

test('one list for every reader; a server that does not answer is an error, never a short list', async () => {
  serverLists = [{ id: 'srv-1', name: 'Theirs', songCount: 4 }];
  const p = await playlists.createPlaylist('Ours', ['a', 'b'], { store: 'station' });
  const all = await playlists.getPlaylists();
  assert.deepEqual(all.map((x) => [x.id, x.songCount]), [[p.id, 2], ['srv-1', 4]]);
  assert.equal(all[0].duration, 300);
  answers.set('getPlaylists', () => new Response('down', { status: 503 }));
  await assert.rejects(playlists.getPlaylists());
  assert.deepEqual(await ids(p.id), ['a', 'b'], 'the playlist itself airs with the server down');
});

test('a show can anchor on one, and never-play tracks stay off air but in the editor', async () => {
  const p = await playlists.createPlaylist('Anchor', ['a', 'b', 'plex-c'], { store: 'station' });
  await blocklist.add({ type: 'track', id: 'b', name: 'Two' });
  try {
    const pool = await resolveShowPlaylistPool({ playlistIds: [p.id] });
    assert.deepEqual([...pool!.ids], ['a', 'plex-c']);
    assert.deepEqual(pool!.names, ['Anchor']);
    assert.equal((await playlists.getPlaylistDetail(p.id)).songs.length, 3);
    assert.equal((await playlists.getPlaylist(p.id, { includeBlocked: true })).length, 3);
  } finally {
    await blocklist.remove('track', 'b');
  }
});

test('where a playlist goes when nobody says', async () => {
  const where = async () => (playlists.isStationPlaylistId((await playlists.createPlaylist('X', ['a'])).id) ? 'station' : 'server');
  assert.deepEqual(await playlists.playlistStores(), { server: true, default: 'server' });
  assert.equal(await where(), 'server', 'direct Navidrome saves where it always did');

  const viaRouter = musicSelectionSchema.parse({ mode: 'router', sources: [{ plugin: 'jellyfin', config: {} }] });
  await musicSource.writeRouterConfig(viaRouter, { url: '', user: '', password: '' }); // the credentials the controller calls it with
  musicSource.setCurrentSelection(viaRouter);
  serving = { sources: 1, playlists: true };
  assert.equal(await where(), 'server');
  serving = { sources: 1, playlists: false };
  assert.deepEqual(await playlists.playlistStores(), { server: false, default: 'station' });
  assert.equal(await where(), 'station', 'a folder of files');
  serving = { sources: 2, playlists: true };
  assert.deepEqual(await playlists.playlistStores(), { server: true, default: 'station' }, 'several libraries: a set is a mix');

  // A router too old or too slow to say: the write itself answers.
  serving = null;
  answers.set('createPlaylist', refuse(0, 'createPlaylist is not supported by the folder music source'));
  assert.equal(await where(), 'station');
  await assert.rejects(playlists.createPlaylist('X', ['a'], { store: 'server' }), /not supported/, 'asked for the server, so told');
  answers.set('createPlaylist', refuse(0, 'internal error'));
  await assert.rejects(playlists.createPlaylist('X', ['a']), /internal error/, 'a fault is not a refusal');
});

test('a track no walk has seen is described by the server, and one nobody knows is left out', async () => {
  songs.set('new', { id: 'new', title: 'Fresh', artist: 'Act', album: 'Later', duration: 50 });
  const p = await playlists.createPlaylist('Early', ['new', 'nobody', 'a'], { store: 'station' });
  assert.deepEqual([...(await playlists.missingFromPlaylist(p.id, ['new', 'nobody', 'a']))!], ['nobody']);
  const [first] = await playlists.getPlaylist(p.id);
  assert.deepEqual([first.id, first.title, first.duration], ['new', 'Fresh', 50], 'airs before any walk');
  answers.set('getSong', () => new Response('down', { status: 503 }));
  const before = await ids(p.id);
  await assert.rejects(playlists.addToPlaylist(p.id, ['b', 'other']), 'an outage never drops a track');
  assert.deepEqual(await ids(p.id), before, 'and nothing of the write landed');
});

test('a track the library lost is flagged, kept through an edit, and comes back', async () => {
  const p = await playlists.createPlaylist('Kept', ['a', 'b'], { store: 'station' });
  dropRow('b');
  assert.deepEqual(await playlists.settleStationPlaylists(LATER()), { relinked: 0, missing: 1 });
  assert.deepEqual(await ids(p.id), ['a'], 'never offered to a pick');
  const { songs: shown } = await playlists.getPlaylistDetail(p.id);
  assert.deepEqual(shown.map((s) => [s.id, s.title, s.missing]), [['a', 'One', false], ['b', 'Two', true]]);

  // The editor saves back what it was shown, reordered.
  await playlists.createPlaylist('Kept', ['b', 'a'], { playlistId: p.id });
  assert.deepEqual((await playlists.getPlaylistDetail(p.id)).songs.map((s) => [s.id, s.title, s.missing]), [['b', 'Two', true], ['a', 'One', false]]);
  row('b', 'Two');
  await playlists.settleStationPlaylists(LATER());
  assert.deepEqual(await ids(p.id), ['b', 'a']);
});

test('ids that change are followed: by the adoption map, else by what the track is', async () => {
  const p = await playlists.createPlaylist('Moves', ['a', 'b', 'plex-c'], { store: 'station' });
  const { changedAt } = store.get(p.id)!;
  // The walk adopted a → a2 and journalled it.
  dropRow('a'); row('a2', 'One', { duration: 100 });
  assert.equal(await playlists.remapTrackIds(new Map([['a', 'a2']])), 1);
  // It could not place b, which came back under another id, spelled a little differently.
  dropRow('b'); row('b9', 'TWO!', { duration: 201 });
  // Same words, another recording: never guessed at.
  dropRow('plex-c'); row('c9', 'Three', { duration: 340 });
  assert.deepEqual(await playlists.settleStationPlaylists(LATER()), { relinked: 1, missing: 1 });
  assert.deepEqual(await ids(p.id), ['a2', 'b9']);
  assert.equal(store.get(p.id)!.changedAt, changedAt, 'a re-link is not an edit');
});

test('a track added while the walk ran is not called missing by it', async () => {
  const walkStartedAt = new Date(Date.now() - 1000).toISOString();
  songs.set('new', { id: 'new', title: 'Fresh', artist: 'Act', album: 'Later', duration: 50 });
  const p = await playlists.createPlaylist('Race', ['new'], { store: 'station' });
  assert.equal((await playlists.settleStationPlaylists(walkStartedAt)).missing, 0);
  assert.deepEqual(await ids(p.id), ['new']);
});

test('a row the source does not serve now is missing until it does', async () => {
  const p = await playlists.createPlaylist('Switched', ['a', 'plex-c'], { store: 'station' });
  recordHeldRows(['a']);
  assert.deepEqual(await ids(p.id), ['plex-c']);
  assert.equal((await playlists.getPlaylistDetail(p.id)).songs[0].missing, true);
  recordHeldRows([]);
  assert.deepEqual(await ids(p.id), ['a', 'plex-c'], 'a switch back brings it back');
});

// Adding a source beside the first marks a switch, but the first one's ids go on
// playing. Every track reads as missing until a walk vouches for it.
test('a never-play rule and a show exclusion hold through a pending source switch', async () => {
  const p = await playlists.createPlaylist('Never', ['a', 'b'], { store: 'station' });
  const rule = await blocklist.addRule({ field: 'playlist', values: [p.id], label: 'Never' });
  const reread = async () => { clearPlaylistCache(); await blocklist.refreshPlaylistMembers(); };
  try {
    await musicSource.markSourceSwitch('navidrome', 'navidrome+plex');
    await reread();
    assert.equal(blocklist.isBlocked({ id: 'a', title: 'One', artist: 'Act' }), true, 'the rule still blocks');
    assert.deepEqual([...(await resolveExcludedPlaylistIds({ excludedPlaylistIds: [p.id] }))!], ['a', 'b']);
    assert.deepEqual(await ids(p.id), [], 'and nothing unvouched is offered to air');
  } finally {
    clearSourceSwitch();
    await blocklist.removeRule(rule.id);
  }
});

test('a library reset leaves the playlists, still airable before the next walk', async () => {
  const p = await playlists.createPlaylist('Stays', ['a', 'b'], { store: 'station' });
  await library.reset();
  assert.deepEqual(await ids(p.id), ['a', 'b']);
  assert.equal((await playlists.getPlaylist(p.id))[0].title, 'One');
});

test('a backup brings playlists back without touching newer ones, and skips what it cannot read', async () => {
  const old = await playlists.createPlaylist('Old', ['a', 'b'], { store: 'station' });
  await playlists.updatePlaylistMeta(old.id, { comment: 'night roads' });
  const doc = JSON.parse(JSON.stringify(store.exportDocument()));
  await playlists.createPlaylist('Old', ['b'], { playlistId: old.id });
  const newer = await playlists.createPlaylist('Newer', ['plex-c'], { store: 'station' });
  doc.playlists.push({ id: 'srv-1', name: 'Not ours', items: [] }, null, { id: 'station_x', name: 'Half', items: [{ title: 'no id' }] });
  assert.deepEqual(store.restore(doc), { restored: 2, dropped: 3 });
  assert.deepEqual(await ids(old.id), ['a', 'b']);
  assert.equal(store.get(old.id)!.comment, 'night roads');
  assert.deepEqual(await ids(newer.id), ['plex-c']);
  assert.throws(() => store.restore({ entries: [] }), /playlists\.json/);
});

test('a file that is not a database is set aside, never written over', async () => {
  store.close();
  const file = join(dir, 'playlists.db');
  rmSync(file, { force: true });
  writeFileSync(file, 'not a database, but somebody might want it back '.repeat(100));
  await store.load();
  assert.deepEqual(store.list(), []);
  assert.ok(readdirSync(dir).some((f) => f.startsWith('playlists.db.corrupt-')));
  assert.ok(existsSync(file));
});
