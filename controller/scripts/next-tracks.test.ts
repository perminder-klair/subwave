// GET /dj/next-tracks (broadcast/next-tracks.ts): what could follow the end of
// the queue, from the DJ's own shortlist. The queue, scope, sources and guards
// are real; only the network is faked. Pins that the read spends no model call
// and leaves nothing behind for the next pick to trip over, what it leaves
// out, and that one answer is kept per tail track.
//
// Run: npm test -- next-tracks

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import express from 'express';
import { removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-next-tracks-'));
process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = 'http://next-library.invalid';
process.env.LIQUIDSOAP_HOST = 'next-mixer.invalid';
process.env.ADMIN_USER = 'next-admin';
process.env.ADMIN_PASS = 'next-pass';

const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const blocklist = await import('../src/music/blocklist.js');
const session = await import('../src/broadcast/session.js');
const { showPreparation } = await import('../src/broadcast/show-preparation.js');
const { clearServerCaches } = await import('../src/music/subsonic.js');
const { buildShortlist } = await import('../src/music/shortlist.js');
const { pickerScope } = await import('../src/llm/tools.js');
const { queue } = await import('../src/broadcast/queue.js');
const { shortlistOffers } = await import('../src/music/shortlist-offers.js');
const { genreResolutionWarningOnce } = await import('../src/music/show-filter.js');
const { routeNeed } = await import('../src/access/scope-policy.js');
const { airingReason, nextTrackReasons, whyLine } = await import('../src/music/next-track-reasons.js');
const { forgetNextTracks, nextTracks, oneArtistEachFirst } = await import('../src/broadcast/next-tracks.js');
const { router } = await import('../src/routes/next-tracks.js');

const HOUR = 3_600_000;
const q = queue as any;
const realFetch = globalThis.fetch;
let modelCalls = 0;
let libraryCalls = 0;
let libraryDown = false;
let libraryHangs = false;

interface Song { id: string; title: string; artist: string; album: string; duration: number }
let songs: Song[] = [];
const song = (id: string, o: Partial<Song> = {}): Song => ({ id, title: `Title ${id}`, artist: `Artist ${id}`, album: `Album ${id}`, duration: 240, ...o });

/** The library and what the music server answers, as one list. */
function stock(list: Array<Partial<Song> & { id: string; bpm?: number | null; key?: string | null }>) {
  const d = db.requireDb();
  d.prepare('DELETE FROM tracks').run();
  songs = list.map(({ bpm: _b, key: _k, ...o }) => song(o.id, o));
  const insert = d.prepare('INSERT INTO tracks (id, title, artist, album, duration_sec, bpm, musical_key, genres) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  list.forEach((o, i) => {
    const s = songs[i];
    insert.run(s.id, s.title, s.artist, s.album, s.duration, o.bpm === undefined ? 122 : o.bpm, o.key === undefined ? '8A' : o.key, '["Rock"]');
  });
  db.invalidateStats();
}
const onAir = (track: Partial<Song> & { id: string }) => ({ track: song(track.id, track), startedAt: new Date().toISOString() });
const ids = (answer: { rows: Array<{ id: string }> }) => answer.rows.map(r => r.id);

before(async () => {
  await settings.load();
  await settings.update({
    tts: { enabled: false },
    llm: {
      provider: 'openai-compatible', model: 'next-test', baseUrl: 'http://next-model.invalid/v1', apiKey: 'test',
      fallback: { enabled: false }, noRepeatWindow: 0, artistVarietyWindow: 0,
      trackSelection: 'shortlist', shortlistPasses: 3, shortlistSearchPreparation: true,
    },
  } as never);
  await blocklist.load();
  await library.load();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname === 'api.open-meteo.com') return Response.json({ current: { temperature_2m: 15, weather_code: 0, is_day: 1 } });
    if (url.hostname !== 'next-library.invalid') { modelCalls++; throw new Error(`unexpected request to ${url.hostname}`); }
    libraryCalls++;
    if (libraryHangs) return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    if (libraryDown) throw new Error('music server down');
    const endpoint = url.pathname.split('/').at(-1);
    const data = endpoint === 'getRandomSongs' ? { randomSongs: { song: songs } }
      : endpoint === 'getStarred2' ? { starred2: { song: songs } }
        : endpoint === 'getSimilarSongs2' ? { similarSongs2: { song: songs } }
          : endpoint === 'getSongsByGenre' ? { songsByGenre: { song: songs } }
            : endpoint === 'getGenres' ? { genres: { genre: [{ value: 'Rock', songCount: 50 }] } } : {};
    return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } });
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (q._persistTimer) clearTimeout(q._persistTimer);
  library.shutdown();
  await removeTempDir(root);
});

beforeEach(async () => {
  forgetNextTracks();
  shortlistOffers.clear();
  modelCalls = 0;
  libraryCalls = 0;
  libraryDown = false;
  libraryHangs = false;
  q.current = onAir({ id: 'air' });
  q.upcoming = [];
  q.history = [];
  q._recentPlays = [];
  await settings.update({ shows: [], scheduleOverride: null, picker: { albumHours: 0 } } as never);
  stock([{ id: 'air' }, ...Array.from({ length: 8 }, (_, i) => ({ id: `t${i}` }))]);
});

/** A takeover, so a show is on air whatever the clock says. */
async function putOnAir(show: Record<string, unknown>) {
  const now = Date.now();
  await settings.update({
    shows: [{ id: 's_next', name: 'Next hour', topic: 'Explore Portishead tracks', personaId: settings.get().personas[0].id, ...show }],
    scheduleOverride: { showId: 's_next', startedAt: now - 60_000, expiresAt: now + 6 * HOUR },
  } as never);
}

// ── The words ───────────────────────────────────────────────────────────────

test('when it last aired, in words, and silence when the station cannot say', () => {
  const nowMs = Date.UTC(2026, 11, 30, 12);
  const at = (msAgo: number) => airingReason({ lastPlayedAtMs: nowMs - msAgo, neverAired: false, nowMs });
  assert.equal(at(10 * 60_000), 'Played in the last hour');
  assert.equal(at(HOUR), 'Last played 1 hour ago');
  assert.equal(at(23.9 * HOUR), 'Last played 23 hours ago');
  assert.equal(at(24 * HOUR), 'Last played 1 day ago');
  assert.equal(at(40.5 * 24 * HOUR), 'Last played 40 days ago');
  assert.equal(at(-5000), 'Played in the last hour', 'a clock a little ahead');
  assert.equal(airingReason({ lastPlayedAtMs: null, neverAired: true, nowMs }), 'Never played here');
  assert.equal(airingReason({ lastPlayedAtMs: null, neverAired: false, nowMs }), null, 'no history is not "never"');
});

test('reasons come in one order, a missing fact is left out, and the line is the first two', () => {
  const nowMs = Date.now();
  const all = nextTrackReasons({ mix: '+2 BPM · same key', source: 'tracksThatSoundLikeThis', lastPlayedAtMs: null, neverAired: true, nowMs });
  assert.deepEqual(all.map(r => r.kind), ['mix', 'source', 'airing']);
  assert.equal(whyLine(all), '+2 BPM · same key · Sounds like the last track');
  const some = nextTrackReasons({ mix: null, source: 'aSourceAddedLater', lastPlayedAtMs: null, neverAired: true, nowMs });
  assert.deepEqual(some, [{ kind: 'airing', text: 'Never played here' }]);
  assert.equal(whyLine([]), '');
});

test('one track of each artist first, in rank order, then the seconds', () => {
  const t = (id: string, artist: string) => ({ id, artist });
  const ranked = [t('a1', 'Air'), t('a2', 'Air'), t('b1', 'Beak'), t('x', ''), t('y', ''), t('a3', 'Air'), t('c1', 'Can')];
  assert.deepEqual(oneArtistEachFirst(ranked).map(r => r.id), ['a1', 'b1', 'x', 'y', 'c1', 'a2', 'a3']);
});

// ── The answer ──────────────────────────────────────────────────────────────

test('follows the last queued track, else the one on air, else nothing', async () => {
  const live = await nextTracks(queue);
  assert.equal(live.status, 'ready');
  assert.deepEqual(live.after, { id: 'air', title: 'Title air', artist: 'Artist air', from: 'on-air' });
  assert.equal(live.rows.length, 3, 'three by default');

  q.upcoming = [onAir({ id: 't0' })];
  const queued = await nextTracks(queue, 12);
  assert.equal(queued.after?.id, 't0');
  assert.equal(queued.after?.from, 'queue');
  assert.ok(!ids(queued).includes('t0') && !ids(queued).includes('air'), 'never what is on air or waiting');
  assert.ok(queued.airsAt && Date.parse(queued.airsAt) > Date.now(), 'when a track queued now would start');

  q.current = null;
  q.upcoming = [];
  assert.deepEqual(await nextTracks(queue), { status: 'empty', after: null, airsAt: null, show: null, rows: [] });
});

test('best fit first, with the reasons, and unanalysed tracks last with no fit', async () => {
  stock([{ id: 'air' }, { id: 'near', bpm: 124, key: '9A' }, { id: 'same' }, { id: 'none', bpm: null, key: null }]);
  const { rows } = await nextTracks(queue);
  assert.deepEqual(rows.map(r => [r.id, r.fit]), [['same', 5], ['near', 4], ['none', null]]);
  assert.deepEqual(rows[1].reasons[0], { kind: 'mix', text: '+2 BPM · 8A to 9A' });
  assert.ok(rows[1].why.startsWith('+2 BPM · 8A to 9A'));
  assert.ok(!rows[2].reasons.some(r => r.kind === 'mix'));
  assert.equal(rows[0].duration, 240, 'a Library row');
});

test('a track with a key but no tempo goes below every track with a fit', async () => {
  stock([{ id: 'air' }, { id: 'keyonly', bpm: null, key: '8A' }, { id: 'loose', bpm: 133, key: '2B' }]);
  const { rows } = await nextTracks(queue, 12);
  assert.deepEqual(rows.map(r => [r.id, r.fit]), [['loose', 1], ['keyonly', null]]);
});

test('leaves out never-play, another copy of a waiting song, and a second copy of a row', async () => {
  stock([
    { id: 'air' }, { id: 'waiting', title: 'Same Song', artist: 'Twice' }, { id: 'copy', title: 'Same Song', artist: 'Twice' },
    { id: 'blocked' }, { id: 'one', title: 'Pair', artist: 'Duo' }, { id: 'two', title: 'Pair', artist: 'Duo' }, { id: 'ok' },
  ]);
  q.upcoming = [onAir({ id: 'waiting', title: 'Same Song', artist: 'Twice' }), onAir({ id: 'tail' })];
  await blocklist.add({ type: 'track', id: 'blocked', name: 'Title blocked', artist: 'Artist blocked' });
  try {
    const got = ids(await nextTracks(queue, 12));
    assert.ok(got.includes('ok'));
    assert.ok(!got.includes('blocked') && !got.includes('waiting') && !got.includes('copy'), got.join());
    assert.equal(got.filter(id => id === 'one' || id === 'two').length, 1);
  } finally {
    await blocklist.remove('track', 'blocked');
  }
});

test('the album cooldown applies, and yields when every track is off a recent album', async () => {
  await settings.update({ picker: { albumHours: 4 } } as never);
  stock([{ id: 'air', album: 'Dummy', artist: 'P' }, { id: 'recent', album: 'Dummy', artist: 'P' }, { id: 'other' }]);
  q._recentPlays = [{ id: 'gone', title: 'Gone', artist: 'P', album: 'Dummy', endedAt: new Date(Date.now() - HOUR).toISOString() }];
  q.current = onAir({ id: 'tail' });
  assert.deepEqual(ids(await nextTracks(queue, 12)), ['other']);

  forgetNextTracks();
  stock([{ id: 'recent', album: 'Dummy', artist: 'P' }]);
  assert.deepEqual(ids(await nextTracks(queue, 12)), ['recent']);
});

test('works out the show on air when the track would start, and says its name', async () => {
  await putOnAir({});
  assert.deepEqual((await nextTracks(queue)).show, { id: 's_next', name: 'Next hour' });
  // The takeover ends before a tail an hour away: no show is on by then.
  const now = Date.now();
  await settings.update({ scheduleOverride: { showId: 's_next', startedAt: now - 60_000, expiresAt: now + 20 * 60_000 } } as never);
  q.upcoming = [onAir({ id: 't0', duration: 3600 }), onAir({ id: 't1', duration: 3600 })];
  assert.equal((await nextTracks(queue)).show, null);
});

// ── It changes nothing ──────────────────────────────────────────────────────

test('no model call, with search preparation on and a show whose topic would ask for it', async () => {
  await putOnAir({ genres: ['Rock'] });
  assert.equal((await nextTracks(queue)).status, 'ready');
  assert.equal(modelCalls, 0);
});

test('the queue, booth log, session, offers and a once-only warning are as they were', async () => {
  await putOnAir({ genres: ['No Such Genre'], filtersStrict: true, playlistIds: ['gone'], preparationSkill: '' });
  const at = { activeShow: settings.resolveActiveShow(), dominantMood: null, time: { period: 'day' } };
  session.start(at as never);
  shortlistOffers.record(['t1']);
  const state = () => JSON.stringify([q.current, q.upcoming, q.history, q.djLog, q.tracksUntilLink, session.getSession(),
    ['t0', 't1', 't2'].map(id => shortlistOffers.penalty(id))]);
  const was = state();
  await nextTracks(queue, 12);
  assert.equal(state(), was);
  assert.ok(genreResolutionWarningOnce('No Such Genre', null), 'the next pick can still print the warning');
});

test('an episode is read as far as it is prepared, never prepared here', async () => {
  await putOnAir({ preparationSkill: 'artist-of-the-day' });
  const ensure = showPreparation.ensure;
  let prepared = 0;
  showPreparation.ensure = (args) => { prepared++; return ensure(args); };
  try {
    assert.equal((await nextTracks(queue)).status, 'ready');
    assert.equal(prepared, 0);
  } finally {
    showPreparation.ensure = ensure;
  }
});

test('a run given a time limit ends there with what it has, however slow the music server', async () => {
  libraryHangs = true;
  const started = performance.now();
  const run = await buildShortlist(
    { scope: pickerScope({}), currentTrackId: 'air', discoveryPasses: 5 },
    undefined, { sourceTimeoutMs: 60, signal: AbortSignal.timeout(150) },
  );
  assert.ok(performance.now() - started < 1500, 'nowhere near a live pick\'s 10 s a source');
  assert.ok(run.sourceRuns.length >= 1);
});

test('the limit covers the show\'s own lookups, and a list it can\'t hold to the show is not given', async () => {
  await putOnAir({ genres: ['Rock'], filtersStrict: true, playlistIds: ['hung-a', 'hung-b'], playlistStrict: true });
  clearServerCaches();
  libraryHangs = true;
  const started = performance.now();
  const answer = await nextTracks(queue, 12, { timeoutMs: 150 });
  assert.ok(performance.now() - started < 1500, 'not the music server\'s own timeout for each lookup');
  assert.deepEqual([answer.status, answer.rows.length, answer.show?.id], ['nothing', 0, 's_next']);
});

// ── The kept answer ─────────────────────────────────────────────────────────

test('one answer per tail track, shared by callers who ask together', async () => {
  const [a, b] = await Promise.all([nextTracks(queue, 12), nextTracks(queue, 12)]);
  assert.deepEqual(ids(a), ids(b));
  const asked = libraryCalls;
  assert.deepEqual(ids(await nextTracks(queue, 12)), ids(a), 'the same rows again');
  assert.equal(libraryCalls, asked, 'without asking the music server');

  q.upcoming = [onAir({ id: 't0' })];
  await nextTracks(queue);
  q.upcoming = [];
  await putOnAir({});
  assert.equal((await nextTracks(queue)).show?.id, 's_next', 'a new show asks again');
});

test('a kept answer still drops a track blocked, queued or played since', async () => {
  const [first, second, third] = ids(await nextTracks(queue, 12));
  // Queued ahead of the tail: the tail, and so the kept answer, is unchanged.
  // An id is enough: this row has no length, so it is not matched as a copy.
  q.upcoming = [{ track: { id: first, title: 'Untimed' } }, onAir({ id: 'air' })];
  assert.ok(!ids(await nextTracks(queue, 12)).includes(first));
  q.upcoming = [];
  q._recentPlays = [{ id: third, title: 'Aired since', artist: 'x', endedAt: new Date().toISOString() }];
  assert.ok(!ids(await nextTracks(queue, 12)).includes(third));
  await blocklist.add({ type: 'track', id: second, name: `Title ${second}`, artist: `Artist ${second}` });
  try {
    assert.ok(!ids(await nextTracks(queue, 12)).includes(second));
  } finally {
    await blocklist.remove('track', second);
  }
});

test('a music server that is down answers "nothing", and is asked again', async (t) => {
  db.requireDb().prepare('DELETE FROM tracks').run();
  db.invalidateStats();
  libraryDown = true;
  const down = await nextTracks(queue);
  assert.equal(down.status, 'nothing');
  assert.equal(down.after?.id, 'air');
  stock([{ id: 'air' }, { id: 'back' }]);
  libraryDown = false;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31_000 });
  const back = await nextTracks(queue).finally(() => t.mock.timers.reset());
  assert.deepEqual(ids(back), ['back']);
});

// ── The route ───────────────────────────────────────────────────────────────

test('the route needs the operator, a paired computer needs only `read`, and limit is held to 12', async () => {
  assert.equal(routeNeed({ method: 'GET', path: '/dj/next-tracks', onAir: false }), 'read');
  stock([{ id: 'air' }, ...Array.from({ length: 20 }, (_, i) => ({ id: `m${i}` }))]);
  const app = express();
  app.use(router);
  const { url, close } = await listen(app);
  try {
    assert.equal((await fetch(`${url}/dj/next-tracks`)).status, 401);
    const headers = { Authorization: `Basic ${Buffer.from('next-admin:next-pass').toString('base64')}` };
    const get = async (query: string) => (await fetch(`${url}/dj/next-tracks${query}`, { headers })).json() as Promise<any>;
    const { rows } = await get('');
    assert.equal(rows.length, 3);
    assert.deepEqual([rows[0].likeCount, rows[0].likedByOperator], [0, false]);
    assert.ok((await get('?limit=500')).rows.length <= 12);
    assert.equal((await get('?limit=0')).rows.length, 1);
    assert.equal((await get('?limit=nope')).rows.length, 3);
  } finally {
    await close();
  }
});
