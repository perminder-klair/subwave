// Issue #2701: a mood, energy or vocal filter stands down when too few of the
// tracks THIS show could play carry the data, not when the library as a whole
// carries none. Driven through the real readers with only HTTP stubbed: the show
// editor's count, the Agentic discovery tools, the stateless pool picker and the
// journey destination, which must all reach one decision for one show.
//
// Issue #2709: the readers that build their own pool reach it too. The
// auto.m3u coast (through the real writer and a fake mixer), the in-order walk
// and a prepared artist episode, which is judged on its own tracks, and whose
// decision both pick paths take while it steers.
//
// The library is the reporter's shape: 427 Jazz tracks inside the show's era,
// 106 Jazz tracks outside it, and the rest Rock, where the only tags sit.
// Run: `npm test -- filter-coverage`.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-filter-coverage-'));
process.env.STATE_DIR = stateRoot;
process.env.NAVIDROME_URL = 'http://filter-coverage.invalid';
// The coast reloads auto.m3u over the mixer's telnet; a fake one answers.
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
const mixer = createServer(socket => socket.once('data', () => socket.end('OK\nEND\n')));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
process.env.LIQUIDSOAP_PORT = String((mixer.address() as { port: number }).port);

const settings = await import('../src/settings.js');
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const blocklist = await import('../src/music/blocklist.js');
const { queue } = await import('../src/broadcast/queue.js');
const { pickViaPool, clearPoolCache } = await import('../src/music/picker.js');
const { livePickerScope } = await import('../src/broadcast/dj-agent.js');
const { buildPickerTools } = await import('../src/llm/internal/tools/picker/index.js');
const { diagnoseShowCandidates } = await import('../src/music/show-candidates.js');
const { clearPlaylistCache } = await import('../src/music/show-playlist.js');
const { journeyDestinationIds } = await import('../src/music/journey-destination.js');
const { refreshAutoPlaylist } = await import('../src/broadcast/scheduler.js');
const { resolveInOrderNext } = await import('../src/music/playlist-order-next.js');
const { resolveArtistEpisodeSource } = await import('../src/music/episode-source.js');
const { showPreparation } = await import('../src/broadcast/show-preparation.js');

const IN_SHOW = 427;
const child = (i: number) => ({
  id: `jazz-${i}`, title: `Jazz ${i}`, artist: `Act ${i}`, year: 1994, duration: 240,
  genre: 'Jazz', genres: [{ name: 'Jazz' }],
});
// A prepared artist's one album: the first EPISODE tracks, credited to them.
const EPISODE = 30;
const episodeSong = (i: number) => ({ ...child(i), artistId: 'artist-1', albumId: 'album-1', album: 'Album' });

// What the stubbed Navidrome answers for the pinned playlist: raw children, which
// carry the file's own (empty) `moods` and nothing the station measured.
let pinned: number[] = [];
let offered: Array<Array<{ id: string }>> = [];
const realFetch = globalThis.fetch;

before(async () => {
  await settings.load();
  await settings.update({
    tts: { enabled: false },
    llm: {
      provider: 'openai-compatible', model: 'coverage-test', baseUrl: 'http://coverage-model.invalid/v1',
      apiKey: 'test', fallback: { enabled: false }, noRepeatWindow: 0, artistVarietyWindow: 0,
    },
  } as never);
  await blocklist.load();
  await library.load();
  const insert = db.requireDb().prepare(
    'INSERT INTO tracks (id, title, artist, genres, year, duration_sec) VALUES (?, ?, ?, ?, ?, 240)',
  );
  db.requireDb().transaction(() => {
    for (let i = 0; i < 533; i++) insert.run(`jazz-${i}`, `Jazz ${i}`, `Act ${i}`, '["Jazz"]', i < IN_SHOW ? 1994 : 2015);
    for (let i = 0; i < 467; i++) insert.run(`rock-${i}`, `Rock ${i}`, `Band ${i}`, '["Rock"]', 1994);
  })();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.open-meteo.com') return Response.json({ current: { temperature_2m: 15, weather_code: 0, is_day: 1 } });
    if (url.hostname === 'filter-coverage.invalid') {
      const endpoint = url.pathname.split('/').at(-1);
      const songs = Array.from({ length: 60 }, (_, i) => child(i));
      const data = endpoint === 'getRandomSongs' ? { randomSongs: { song: songs } }
        : endpoint === 'getSongsByGenre' ? { songsByGenre: { song: songs } }
          : endpoint === 'getPlaylists' ? { playlists: { playlist: [{ id: 'pin', name: 'Pinned' }] } }
          : endpoint === 'getPlaylist' ? { playlist: { entry: pinned.map(i => ({ ...child(i), moods: [] })) } }
          : endpoint === 'getGenres' ? { genres: { genre: ['Jazz', 'Rock'].map(value => ({ value, songCount: 500 })) } }
          : endpoint === 'getArtist' ? { artist: { id: 'artist-1', name: 'Act', album: [{ id: 'album-1', songCount: EPISODE, artistId: 'artist-1' }] } }
          : endpoint === 'getAlbum' ? { album: { id: 'album-1', song: Array.from({ length: EPISODE }, (_, i) => episodeSong(i)) } }
            : {};
      return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } });
    }
    assert.equal(url.hostname, 'coverage-model.invalid', 'unexpected network request');
    const body = JSON.parse(String(init?.body));
    const payload = JSON.parse(body.messages.find((m: any) => m.role === 'user').content.split('\n\n')[0]);
    offered.push(payload.candidates);
    return chatCompletionResponse({
      id: 'c', created: 0, model: 'coverage-test',
      message: {
        role: 'assistant', content: null, tool_calls: [{
          id: 't', type: 'function', function: {
            name: body.tools[0].function.name,
            arguments: JSON.stringify({ id: payload.candidates[0].id, reason: 'Fixture' }),
          },
        }],
      },
    });
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  library.shutdown();
  await new Promise<void>(resolve => mixer.close(() => resolve()));
  await removeTempDir(stateRoot);
});

beforeEach(() => {
  offered = [];
  pinned = [];
  clearPlaylistCache();
  clearPoolCache();
  db.requireDb().prepare('UPDATE tracks SET moods = NULL, audio_moods = NULL, energy = NULL, vocal_ranges_json = NULL').run();
  db.invalidateStats();
});

type Facet = 'mood' | 'energy' | 'vocal';
const FACETS: Record<Facet, { filter: Record<string, unknown>; match: string; miss: string; noun: RegExp }> = {
  mood: { filter: { moods: ['calm'] }, match: `moods = '["calm"]'`, miss: `moods = '["energetic"]'`, noun: /mood tags/ },
  energy: { filter: { energies: ['low'] }, match: `energy = 'low'`, miss: `energy = 'high'`, noun: /energy/ },
  vocal: {
    filter: { vocals: 'instrumental' }, match: `vocal_ranges_json = '[]'`,
    miss: `vocal_ranges_json = '[{"startMs":0,"endMs":60000}]'`, noun: /vocal analysis/,
  },
};
const mark = (set: string, prefix: string, n: number, from = 0) => {
  const stmt = db.requireDb().prepare(`UPDATE tracks SET ${set} WHERE id = ?`);
  for (let i = from; i < from + n; i++) stmt.run(`${prefix}-${i}`);
  db.invalidateStats();
};
const showWith = (filter: Record<string, unknown>) => ({
  genres: ['Jazz'], eras: [{ fromYear: 1990, toYear: 1999 }], filtersStrict: true, ...filter,
});

async function onAir(show: Record<string, unknown>) {
  const now = Date.now();
  await settings.update({
    shows: [{ id: 's_cov', name: 'Coverage Hour', personaId: settings.get().personas[0].id, ...show }],
    scheduleOverride: { showId: 's_cov', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  } as never);
}
function stubQueue() {
  const q = Object.create(queue);
  Object.assign(q, { current: { track: { id: 'on-air', title: 'On Air', artist: 'On Air Act' } }, upcoming: [], history: [], _recentPlays: [], log: () => {} });
  return q;
}

// What each reader makes of one show.
async function readers(filter: Record<string, unknown>) {
  const show = showWith(filter);
  await onAir(show);
  const q = stubQueue();

  const report = await diagnoseShowCandidates(show);
  const { scope } = await livePickerScope(q);
  const { tools, seen } = buildPickerTools(scope) as any;
  await tools.randomSongs.execute({}, {});
  await tools.songsByGenre.execute({ genre: 'jazz' }, {});
  const journey = await journeyDestinationIds(show, 'low');
  await pickViaPool(q, { dominantMood: null, activeShow: settings.resolveActiveShow(), time: { period: 'day' } }, null, null);
  return {
    report, count: report.library.matchingFilters, scope, toolTracks: seen.size,
    journey: journey?.length ?? 0, poolOffered: offered[0]?.length ?? 0,
    toolIds: [...seen.keys()] as string[], journeyIds: journey ?? [], poolIds: (offered[0] ?? []).map(c => c.id),
  };
}

for (const facet of ['mood', 'energy', 'vocal'] as const) {
  const { filter, match, miss, noun } = FACETS[facet];
  const lockOf = (scope: any) => ({ mood: scope.moodLock, energy: scope.energyLock, vocal: scope.vocalLock })[facet];

  test(`${facet}: data only outside the show's genres stands the filter down everywhere`, async () => {
    mark(match, 'rock', 3);
    const r = await readers(filter);
    assert.equal(r.count, IN_SHOW, 'the editor counts every genre and era match');
    assert.equal(lockOf(r.scope), null);
    assert.ok(r.toolTracks > 0, 'the discovery tools still return tracks');
    assert.equal(r.scope.showPool?.length, IN_SHOW);
    assert.equal(r.journey, IN_SHOW);
    assert.ok(r.poolOffered > 1);
    assert.ok(r.report.warnings.some(w => noun.test(w) && w.includes('0 of 427')), r.report.warnings.join(' | '));
  });

  test(`${facet}: one covered track in the show does not cut it to that track`, async () => {
    mark(match, 'jazz', 1);
    const r = await readers(filter);
    assert.equal(r.count, IN_SHOW);
    assert.equal(lockOf(r.scope), null);
    assert.equal(r.scope.showPool?.length, IN_SHOW, 'the small-pool tool and the hard window are sized from the same decision');
    assert.ok(r.toolTracks > 1);
    assert.ok(r.poolOffered > 1, 'the pool picker does not narrow to it either');
    assert.equal(r.journey, IN_SHOW);
    assert.ok(r.report.warnings.some(w => w.includes('1 of 427')));
  });

  test(`${facet}: well covered but matching nothing still filters to 0`, async () => {
    mark(miss, 'jazz', IN_SHOW);
    const r = await readers(filter);
    assert.equal(r.count, 0);
    assert.ok(lockOf(r.scope));
    assert.equal(r.toolTracks, 0);
    assert.equal(r.journey, 0);
    assert.ok(!r.report.warnings.some(w => noun.test(w)), 'an active filter raises no warning');
  });

  test(`${facet}: well covered, the filter narrows to its matches`, async () => {
    mark(miss, 'jazz', IN_SHOW);
    mark(match, 'jazz', 30);
    const r = await readers(filter);
    assert.equal(r.count, 30);
    assert.equal(r.scope.showPool?.length, 30);
    assert.equal(r.journey, 30);
    assert.ok(r.toolTracks > 0 && r.poolOffered > 0);
  });

  // A strict playlist is all the show can play, so it is what coverage is judged
  // on. 30 tagged of 427 is 7% of the library's matches but all of the playlist.
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  const pin = { playlistIds: ['pin'] };

  test(`${facet}: a fully covered strict playlist keeps its filter in a barely covered library`, async () => {
    pinned = range(30);
    mark(miss, 'jazz', 30);
    mark(match, 'jazz', 12);
    const r = await readers({ ...filter, ...pin, playlistStrict: true });
    const matches = new Set(range(12).map(i => `jazz-${i}`));
    assert.ok(lockOf(r.scope), 'the DJ keeps the lock');
    assert.equal(r.report.playlist?.matchingFilters, 12);
    assert.equal(r.report.library.effective, 12);
    assert.ok(r.toolIds.length > 0 && r.toolIds.every(id => matches.has(id)));
    assert.ok(r.poolIds.length > 0 && r.poolIds.every(id => matches.has(id)));
    assert.deepEqual([...r.journeyIds].sort(), [...matches].sort());
    assert.ok(!r.report.warnings.some(w => noun.test(w)));
  });

  test(`${facet}: an uncovered strict playlist stands the filter down in a covered library`, async () => {
    pinned = range(30);
    mark(match, 'jazz', IN_SHOW);
    const clear = { mood: 'moods = NULL', energy: 'energy = NULL', vocal: 'vocal_ranges_json = NULL' }[facet];
    mark(clear, 'jazz', 29); // one covered track is left in the playlist
    const r = await readers({ ...filter, ...pin, playlistStrict: true });
    assert.equal(lockOf(r.scope), null);
    assert.equal(r.report.playlist?.matchingFilters, 30);
    assert.ok(r.toolTracks > 1 && r.poolOffered > 1);
    assert.equal(r.journey, 30);
    assert.ok(r.report.warnings.some(w => noun.test(w) && w.includes('1 of 30 tracks in')), r.report.warnings.join(' | '));
  });

  test(`${facet}: a playlist that is not strict leaves the library to decide`, async () => {
    pinned = range(30);
    mark(match, 'jazz', 30);
    const r = await readers({ ...filter, ...pin, playlistStrict: false });
    assert.equal(lockOf(r.scope), null, 'the DJ can leave the playlist, and 30 of 427 is too few');
    assert.equal(r.count, IN_SHOW);
    assert.equal(r.report.playlist?.matchingFilters, 30, 'the playlist line follows the same decision');
    assert.ok(r.report.warnings.some(w => noun.test(w) && w.includes('30 of 427')));
  });
}

// ── #2709: the coast, the in-order walk and a prepared artist episode ─────────

// What the coast wrote: auto.m3u's track ids, once each.
const coastIds = () => [...new Set(readFileSync(join(stateRoot, 'auto.m3u'), 'utf8').split('\n')
  .filter(line => line.includes('subsonic_id='))
  .map(line => line.match(/subsonic_id="([^"]+)"/)![1]))];
// The settings save behind onAir starts a refresh of its own; let it land, so the
// file read is this build's.
async function coast(during?: () => () => void): Promise<string[]> {
  await refreshAutoPlaylist();
  writeFileSync(join(stateRoot, 'auto.m3u'), '#EXTM3U');
  queue.djLog = [];
  const restore = during?.();
  try {
    await refreshAutoPlaylist();
  } finally {
    restore?.();
  }
  return coastIds();
}
const boothLines = () => queue.djLog.map((e: any) => String(e.message));
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const ids = (n: number, from = 0) => new Set(range(n).map(i => `jazz-${from + i}`));
const inOrderShow = (filter: Record<string, unknown>) => showWith({ ...filter, playlistIds: ['pin'], playlistStrict: true, playlistInOrder: true });

// A prepared episode for the show on air, steering every pick: the real source,
// handed to the pick paths as the show preparation would hand it.
async function steeringEpisode(t: { mock: { method: (...args: any[]) => unknown } }) {
  const source = await resolveArtistEpisodeSource('artist-1', settings.resolveActiveShow()!, 'episode');
  t.mock.method(showPreparation, 'read', () => ({
    music: source,
    status: { kind: 'ready', occurrence: { id: 'o' } },
    editorial: '',
  }) as never);
  return source;
}

for (const facet of ['mood', 'energy', 'vocal'] as const) {
  const { filter, match, miss } = FACETS[facet];
  const lockOf = (scope: any) => ({ mood: scope.moodLock, energy: scope.energyLock, vocal: scope.vocalLock })[facet];
  const enforcedOf = (enforced: any) => ({ mood: enforced?.moods.length, energy: enforced?.energies.length, vocal: enforced?.vocals })[facet];
  const djScope = async (opts: Record<string, unknown> = {}) => (await livePickerScope(stubQueue(), opts)).scope;

  test(`${facet}: one covered track does not cut the fallback playlist to it, as the DJ's picks agree`, async () => {
    mark(match, 'jazz', 1);
    await onAir(showWith(filter));
    assert.equal(lockOf(await djScope()), null);
    const written = await coast();
    assert.ok(written.length > 1, `the coast kept the show's other tracks: ${written.join(',')}`);
    assert.ok(written.some(id => id !== 'jazz-0'));
  });

  test(`${facet}: one track under the minimum, the fallback playlist still stands the filter down`, async () => {
    mark(miss, 'jazz', 42);
    mark(match, 'jazz', 10);
    await onAir(showWith(filter));
    assert.equal(lockOf(await djScope()), null, '42 of 427 is one short of the 43 needed');
    const matches = ids(10);
    assert.ok((await coast()).some(id => !matches.has(id)));
  });

  test(`${facet}: at the minimum the fallback playlist filters, as the DJ's picks do`, async () => {
    mark(miss, 'jazz', 43);
    mark(match, 'jazz', 10);
    await onAir(showWith(filter));
    assert.ok(lockOf(await djScope()), '43 of 427 is enough');
    const matches = ids(10);
    const written = await coast();
    assert.ok(written.length > 0 && written.every(id => matches.has(id)), written.join(','));
  });

  test(`${facet}: a covered show matching nothing still leaves the fallback playlist something to play`, async () => {
    mark(miss, 'jazz', IN_SHOW);
    await onAir(showWith(filter));
    assert.ok(lockOf(await djScope()));
    assert.ok((await coast()).length > 0, 'the coast is the dead-air guard');
  });

  test(`${facet}: an under-covered anchor leaves the in-order walk and its coast whole, as the DJ's picks agree`, async () => {
    pinned = range(30);
    mark(miss, 'jazz', 2);
    mark(match, 'jazz', 1); // 2 of 30 covered, one short of the 3 needed
    await onAir(inOrderShow(filter));
    assert.equal(lockOf(await djScope()), null);
    const show = settings.resolveActiveShow();
    const next = await resolveInOrderNext(show, { busyIds: new Set(['jazz-0']) });
    assert.ok(next.ok, JSON.stringify(next));
    assert.equal(next.track.id, 'jazz-1', 'the walk steps past the busy track to the next in order');
    assert.ok((await coast()).length > 1);
  });

  test(`${facet}: at the minimum the in-order walk filters, as the DJ's picks do`, async () => {
    pinned = range(30);
    mark(miss, 'jazz', 3);
    mark(match, 'jazz', 1);
    await onAir(inOrderShow(filter));
    assert.ok(lockOf(await djScope()));
    const show = settings.resolveActiveShow();
    const first = await resolveInOrderNext(show);
    assert.ok(first.ok && first.track.id === 'jazz-0', JSON.stringify(first));
    const busy = await resolveInOrderNext(show, { busyIds: new Set(['jazz-0']) });
    assert.equal(busy.ok, false, 'jazz-0 is the only match');
  });

  test(`${facet}: an artist episode is judged on its own tracks`, async () => {
    mark(miss, 'jazz', 2);
    mark(match, 'jazz', 1);
    await onAir(showWith(filter));
    const under = await resolveArtistEpisodeSource('artist-1', settings.resolveActiveShow()!, 'episode');
    assert.equal(under.tracks.length, EPISODE, '2 of 30 covered: the filter stands down');
    assert.ok(!enforcedOf(under.enforced));

    mark(miss, 'jazz', 1, 2); // 3 of 30
    const covered = await resolveArtistEpisodeSource('artist-1', settings.resolveActiveShow()!, 'episode');
    assert.deepEqual(covered.tracks.map(t => t.id), ['jazz-0']);
    assert.ok(enforcedOf(covered.enforced));
  });

  test(`${facet}: while an episode steers, the DJ's searches take its decision over a covered library`, async (t) => {
    mark(match, 'jazz', 100, 100); // the library's 427 are covered, the episode's 30 are not
    await onAir(showWith(filter));
    assert.ok(lockOf(await djScope()), 'with no episode the library decides');
    const source = await steeringEpisode(t);
    assert.equal(source.tracks.length, EPISODE);
    const scope = await djScope({ context: { at: new Date().toISOString() } });
    assert.equal(scope.episodeSource, source);
    assert.equal(lockOf(scope), null, 'the episode stood the filter down');
    const { tools, seen } = buildPickerTools(scope) as any;
    await tools.randomSongs.execute({}, {});
    assert.ok(seen.size > 0, "the DJ's searches find the episode's tracks");
    assert.ok([...seen.keys()].every((id: string) => source.ids.has(id)));
  });

  test(`${facet}: while an episode steers, the DJ's searches take its decision over a bare library`, async (t) => {
    mark(miss, 'jazz', 3);
    mark(match, 'jazz', 1); // 3 of the library's 427, all of the episode's 3 needed
    await onAir(showWith(filter));
    assert.equal(lockOf(await djScope()), null, 'with no episode the library decides');
    const source = await steeringEpisode(t);
    assert.deepEqual([...source.ids], ['jazz-0']);
    const scope = await djScope({ context: { at: new Date().toISOString() } });
    assert.ok(lockOf(scope), 'the episode keeps its filter');
    const { tools, seen } = buildPickerTools(scope) as any;
    await tools.randomSongs.execute({}, {});
    assert.deepEqual([...seen.keys()], ['jazz-0']);
  });
}

test('the fallback playlist keeps the filters as set when the library read fails, and says so', async () => {
  mark(FACETS.mood.match, 'jazz', 1);
  await onAir(showWith(FACETS.mood.filter));
  // The strict-show scan and its whole-library fallback both fail; every other
  // read the coast makes still works.
  const handle = db.requireDb() as any;
  const written = await coast(() => {
    const prepare = handle.prepare;
    handle.prepare = function (sql: string) {
      if (sql.includes('AS tail_vocal_ranges_json, explicit_status')) throw new Error('disk I/O error');
      return prepare.call(this, sql);
    };
    return () => { delete handle.prepare; };
  });
  assert.deepEqual(written, ['jazz-0'], 'the never-starve locks as before #2709, never empty');
  assert.ok(boothLines().some(l => /could not read the library to judge show "Coverage Hour"'s filter coverage \(disk I\/O error\)/.test(l)), boothLines().join(' | '));
});
