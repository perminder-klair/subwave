// Genre-run guard under a strict playlist lock (#2426): the guard stays active
// when the show pins a playlist without setting a genre list, and both direct
// candidates and steer-away discovery stay strictly inside playlistLock.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-genre-pl-lock-'));
process.env.NAVIDROME_URL = 'http://navidrome-pl.invalid';

const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const store = await import('../src/settings/store.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { pickerAgent, runTrackEvent } = await import('../src/broadcast/dj-agent.js');
const { slim } = await import('../src/llm/internal/tools/picker/slim.js');
const { getClockContext, getTimeContext, getDateContext } = await import('../src/context.js');

const realFetch = globalThis.fetch;
const realRun = pickerAgent.run;

const track = (id: string, genres: string | string[]) => ({
  id,
  title: id,
  artist: `${id} artist`,
  genres: typeof genres === 'string' ? [genres] : genres,
  genre: typeof genres === 'string' ? genres : genres[0],
  duration: 240,
});

const anchor = track('pl-on-air', 'Reggae');
const plReggae = track('pl-reggae', 'Reggae');
const plSoul = track('pl-soul', 'Soul');
// A second off-genre track in the playlist, so the guard has a choice and asks
// the model: one candidate is taken without a model call (sole-candidate.ts).
const plJazz = track('pl-jazz', 'Jazz');
// Close to anchor in audio-vector space, but NOT in the locked playlist.
const outsideSoul = track('outside-soul', 'Soul');
const playlistEntries = [anchor, plReggae, plSoul, plJazz];
// In the locked playlist but absent from the audio index, so no sound-alike
// lookup can return it: only the playlist sample can.
const plFunkUnvectored = track('pl-funk-unvectored', 'Funk');
const plBluesUnvectored = track('pl-blues-unvectored', 'Blues');

before(async () => {
  const cfg = structuredClone(settings.getDefaults());
  cfg.tts.enabled = false;
  Object.assign(cfg.llm, {
    provider: 'openai-compatible',
    model: 'genre-pl-test',
    baseUrl: 'http://genre-pl-model.invalid/v1',
    apiKey: 'test',
    artistVarietyWindow: 0,
    dailyTokenCap: 0,
    trackSelection: 'agentic',
    genreVarietyWindow: 4,
  });
  cfg.llm.fallback.enabled = false;
  store.setCache(cfg);
  await library.load();
  for (const song of [...playlistEntries, outsideSoul, plFunkUnvectored, plBluesUnvectored]) library.set(song.id, song);
  // Put outsideSoul closest to anchor in audio-vector space so any unfiltered
  // steer call would surface it ahead of in-playlist tracks.
  const unit = (hot: number, near = -1) =>
    Array.from({ length: 512 }, (_, i) => (i === hot ? 1 : i === near ? 0.25 : 0));
  db.upsertTrackAudioVector(anchor.id, unit(0));
  db.upsertTrackAudioVector(outsideSoul.id, unit(0, 1));
  db.upsertTrackAudioVector(plReggae.id, unit(5));
  db.upsertTrackAudioVector(plSoul.id, unit(9));
  db.upsertTrackAudioVector(plJazz.id, unit(13));
});

after(() => {
  globalThis.fetch = realFetch;
  pickerAgent.run = realRun;
  if (queue._persistTimer) clearTimeout(queue._persistTimer);
  if (queue._recentPlaysTimer) clearTimeout(queue._recentPlaysTimer);
  library.shutdown();
});

function setupShow({ genres = [] as string[], playlistId }: { genres?: string[]; playlistId: string }) {
  settings.get().llm.genreVarietyWindow = 4;
  settings.get().shows = [{
    id: `show-${playlistId}`,
    name: `Strict Playlist ${playlistId}`,
    playlistIds: [playlistId],
    playlistStrict: true,
    ...(genres.length ? { genres } : {}),
  } as never];
  settings.get().scheduleOverride = {
    showId: `show-${playlistId}`,
    startedAt: 0,
    expiresAt: Date.now() + 3_600_000,
  } as never;
  queue.current = { track: anchor, source: 'ai' };
  queue.history = Array.from({ length: 3 }, (_, i) => ({
    track: track(`hist-${i}`, 'Reggae'),
    source: 'ai',
  }));
  queue.upcoming = [];
  queue._recentPlays = [];
  queue.senderBusy = true;
}

function makeContext() {
  const ctx = {
    at: new Date().toISOString(),
    activeShow: null,
    clock: getClockContext(),
    time: getTimeContext(),
    date: getDateContext(),
    dominantMood: null,
    weather: null,
    festival: null,
    showHandover: null,
    listeners: { count: null },
    episodeEditorial: '',
  };
  session.start(ctx);
  return ctx;
}

function subsonicPlaylistMock(playlistId: string, entries: readonly object[] = playlistEntries): Response {
  return Response.json({
    'subsonic-response': {
      status: 'ok',
      playlist: { id: playlistId, name: 'Favourites', entry: entries },
    },
  });
}

test('strict playlist lock runs the genre guard and repicks inside the playlist', async () => {
  const playlistId = 'pl-direct';
  setupShow({ playlistId });
  const ctx = makeContext();
  const offeredIds: string[][] = [];

  pickerAgent.run = async () => ({
    object: { id: plReggae.id, reason: 'Synthetic choice', say: null, transition: null },
    steps: 1,
    toolCalls: [],
    extras: { seen: new Map([[plReggae.id, slim(plReggae)], [plSoul.id, slim(plSoul)], [plJazz.id, slim(plJazz)]]) },
  });

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'navidrome-pl.invalid') {
      if (url.pathname.includes('getPlaylists')) {
        return Response.json({ 'subsonic-response': { status: 'ok', playlists: { playlist: [{ id: playlistId, name: 'Favourites' }] } } });
      }
      if (url.pathname.includes('getPlaylist')) return subsonicPlaylistMock(playlistId);
      return new Response('', { status: 404 });
    }
    if (url.hostname !== 'genre-pl-model.invalid') return new Response('', { status: 404 });
    const body = JSON.parse(String(init?.body));
    const prompt = body.messages.find((m: { role: string }) => m.role === 'user').content;
    const payload = JSON.parse(prompt.split('\n\n')[0]);
    offeredIds.push(payload.candidates.map((s: { id: string }) => s.id));
    return Response.json({
      id: 'completion',
      object: 'chat.completion',
      created: 0,
      model: 'genre-pl-test',
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'emit',
            type: 'function',
            function: {
              name: body.tools[0].function.name,
              arguments: JSON.stringify({ id: plSoul.id, reason: 'Break the reggae run', transition: null }),
            },
          }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
  };

  await runTrackEvent(queue, ctx, { wantLink: false });
  assert.deepEqual(offeredIds, [[plSoul.id, plJazz.id]]);
  assert.equal(queue.upcoming.at(-1)?.track.id, plSoul.id);
});

test('strict playlist steer-away stays strictly inside playlistLock and never leaks outside tracks', async () => {
  const playlistId = 'pl-steer';
  setupShow({ playlistId });
  const ctx = makeContext();
  const offeredIds: string[][] = [];

  // Every candidate initially seen is in the Reggae run, forcing steerAwayCandidates.
  pickerAgent.run = async () => ({
    object: { id: plReggae.id, reason: 'Synthetic choice', say: null, transition: null },
    steps: 1,
    toolCalls: [],
    extras: { seen: new Map([[plReggae.id, slim(plReggae)]]) },
  });

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'navidrome-pl.invalid') {
      if (url.pathname.includes('getPlaylists')) {
        return Response.json({ 'subsonic-response': { status: 'ok', playlists: { playlist: [{ id: playlistId, name: 'Favourites' }] } } });
      }
      if (url.pathname.includes('getPlaylist')) return subsonicPlaylistMock(playlistId);
      return new Response('', { status: 404 });
    }
    if (url.hostname !== 'genre-pl-model.invalid') return new Response('', { status: 404 });
    const body = JSON.parse(String(init?.body));
    const prompt = body.messages.find((m: { role: string }) => m.role === 'user').content;
    const payload = JSON.parse(prompt.split('\n\n')[0]);
    offeredIds.push(payload.candidates.map((s: { id: string }) => s.id));
    return Response.json({
      id: 'completion',
      object: 'chat.completion',
      created: 0,
      model: 'genre-pl-test',
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'emit',
            type: 'function',
            function: {
              name: body.tools[0].function.name,
              arguments: JSON.stringify({ id: plSoul.id, reason: 'In-playlist soul alternative', transition: null }),
            },
          }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
  };

  await runTrackEvent(queue, ctx, { wantLink: false });
  // Must offer the off-genre tracks inside the locked playlist, never outsideSoul.
  assert.deepEqual(offeredIds.map(ids => [...ids].sort()), [[plJazz.id, plSoul.id]]);
  assert.equal(queue.upcoming.at(-1)?.track.id, plSoul.id);
});

test('strict playlist steer-away samples the playlist when no sound-alike can break the run', async () => {
  // The playlist's only off-genre track has no audio vector, and the one
  // vectored Soul neighbour (plSoul) is outside this playlist, so the
  // sound-alike lookup brings only Reggae or out-of-lock tracks.
  const playlistId = 'pl-sample';
  const entries = [anchor, plReggae, plFunkUnvectored, plBluesUnvectored];
  setupShow({ playlistId });
  const ctx = makeContext();
  const offeredIds: string[][] = [];

  pickerAgent.run = async () => ({
    object: { id: plReggae.id, reason: 'Synthetic choice', say: null, transition: null },
    steps: 1,
    toolCalls: [],
    extras: { seen: new Map([[plReggae.id, slim(plReggae)]]) },
  });

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'navidrome-pl.invalid') {
      if (url.pathname.includes('getPlaylists')) {
        return Response.json({ 'subsonic-response': { status: 'ok', playlists: { playlist: [{ id: playlistId, name: 'Favourites' }] } } });
      }
      if (url.pathname.includes('getPlaylist')) return subsonicPlaylistMock(playlistId, entries);
      return new Response('', { status: 404 });
    }
    if (url.hostname !== 'genre-pl-model.invalid') return new Response('', { status: 404 });
    const body = JSON.parse(String(init?.body));
    const prompt = body.messages.find((m: { role: string }) => m.role === 'user').content;
    const payload = JSON.parse(prompt.split('\n\n')[0]);
    offeredIds.push(payload.candidates.map((s: { id: string }) => s.id));
    return Response.json({
      id: 'completion',
      object: 'chat.completion',
      created: 0,
      model: 'genre-pl-test',
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'emit',
            type: 'function',
            function: {
              name: body.tools[0].function.name,
              arguments: JSON.stringify({ id: plFunkUnvectored.id, reason: 'Funk from the playlist', transition: null }),
            },
          }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
  };

  await runTrackEvent(queue, ctx, { wantLink: false });
  assert.deepEqual(offeredIds.map(ids => [...ids].sort()), [[plBluesUnvectored.id, plFunkUnvectored.id]]);
  assert.equal(queue.upcoming.at(-1)?.track.id, plFunkUnvectored.id);
});

test('strict playlist with explicit show genres keeps the genre guard exempt', async () => {
  const playlistId = 'pl-genre-show';
  setupShow({ playlistId, genres: ['Reggae'] });
  const ctx = makeContext();
  let repickCalls = 0;

  pickerAgent.run = async () => ({
    object: { id: plReggae.id, reason: 'Synthetic choice', say: null, transition: null },
    steps: 1,
    toolCalls: [],
    extras: { seen: new Map([[plReggae.id, slim(plReggae)], [plSoul.id, slim(plSoul)]]) },
  });

  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'navidrome-pl.invalid') {
      if (url.pathname.includes('getPlaylists')) {
        return Response.json({ 'subsonic-response': { status: 'ok', playlists: { playlist: [{ id: playlistId, name: 'Favourites' }] } } });
      }
      if (url.pathname.includes('getPlaylist')) return subsonicPlaylistMock(playlistId);
      return new Response('', { status: 404 });
    }
    if (url.hostname === 'genre-pl-model.invalid') repickCalls += 1;
    return new Response('', { status: 404 });
  };

  await runTrackEvent(queue, ctx, { wantLink: false });
  assert.equal(repickCalls, 0);
  assert.equal(queue.upcoming.at(-1)?.track.id, plReggae.id);
});

test('strict playlist steer-away with one in-playlist candidate takes it without a model call', async () => {
  // The playlist holds one off-genre track; outsideSoul is closer to the
  // anchor but outside the lock, so the one candidate is plSoul.
  const playlistId = 'pl-sole';
  setupShow({ playlistId });
  const ctx = makeContext();
  let modelCalls = 0;

  pickerAgent.run = async () => ({
    object: { id: plReggae.id, reason: 'Synthetic choice', say: null, transition: null },
    steps: 1,
    toolCalls: [],
    extras: { seen: new Map([[plReggae.id, slim(plReggae)]]) },
  });

  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'navidrome-pl.invalid') {
      if (url.pathname.includes('getPlaylists')) {
        return Response.json({ 'subsonic-response': { status: 'ok', playlists: { playlist: [{ id: playlistId, name: 'Favourites' }] } } });
      }
      if (url.pathname.includes('getPlaylist')) return subsonicPlaylistMock(playlistId, [anchor, plReggae, plSoul]);
      return new Response('', { status: 404 });
    }
    if (url.hostname === 'genre-pl-model.invalid') modelCalls += 1;
    return new Response('', { status: 404 });
  };

  await runTrackEvent(queue, ctx, { wantLink: false });
  assert.equal(modelCalls, 0);
  const queued = queue.upcoming.at(-1);
  assert.equal(queued?.track.id, plSoul.id);
  assert.match(String(queued?.intent), /the only candidate that breaks the genre run/);
});
