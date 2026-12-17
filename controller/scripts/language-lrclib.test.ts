import assert from 'node:assert/strict';
import test from 'node:test';
import * as db from '../src/music/library-db.js';
import * as settings from '../src/settings.js';
import { lrclibEvidence } from '../src/music/tag-library/lrclib-evidence.js';
import { phaseLanguage } from '../src/music/tag-library/language.js';
import { createLrclibClient, type LrclibClient } from '../src/music/lrclib.js';
import { addDailyUsage } from '../src/llm/internal/telemetry/budget.js';
import { chatCompletionResponse } from './test-utils/llm.js';
import { coldLoadSettings } from './test-utils/settings.js';

await db.open({ embeddingDim: 4 });
test.after(() => db.close());

const lyrics = 'These lines give the classifier enough words to read the language of the song. '.repeat(5).trim();
const seed = (id: string, extra: Partial<db.TrackMeta> = {}) => {
  db.upsertTrackMeta(id, { title: id, artist: 'Fixture Artist', album: 'Fixture Album', duration: 220, ...extra });
  return db.getTrack(id)!;
};

test('legacy player lyrics are reverified, and player writes cannot replace a verified sample', async () => {
  const track = seed('cache');
  const playerAnswer = { source: 'lrclib', syncedLrc: null, plainText: 'player lyrics', instrumental: false, externalId: '1' };
  db.setExternalLyrics(track.id, playerAnswer);
  let calls = 0;
  const client: LrclibClient = { async find(_track, opts) {
    assert.equal(opts?.verifyRecording, true);
    calls += 1;
    return { syncedLyrics: `[ar:Do not classify this]\n[00:00.00][Instrumental]\n[00:12.34]<00:12.34>${lyrics}` };
  } };
  assert.equal((await lrclibEvidence(track, { allowLookup: false, client })).status, 'disabled');
  assert.deepEqual(await lrclibEvidence(track, { allowLookup: true, client }), { status: 'hit', sample: lyrics, instrumental: false });
  db.setExternalLyrics(track.id, { ...playerAnswer, plainText: 'new player lyrics' });
  assert.deepEqual(await lrclibEvidence(track, { allowLookup: true, client }), { status: 'cached-hit', sample: lyrics, instrumental: false });
  assert.equal(calls, 1);
  assert.equal(db.getExternalLyrics(track.id)?.plainText, 'new player lyrics');
  assert.equal((await lrclibEvidence({ ...track, title: 'Changed recording' }, { allowLookup: false, client })).status, 'disabled');
});

test('genuine misses expire, while a provider failure remains retryable', async () => {
  const track = seed('retry');
  let calls = 0;
  const client: LrclibClient = { async find() {
    calls += 1;
    if (calls === 1) throw new Error('offline');
    return null;
  } };
  assert.equal((await lrclibEvidence(track, { allowLookup: true, client, now: 100 })).status, 'error');
  assert.equal((await lrclibEvidence(track, { allowLookup: true, client, now: 200 })).status, 'miss');
  assert.equal((await lrclibEvidence(track, { allowLookup: true, client, now: 300 })).status, 'cached-miss');
  assert.equal((await lrclibEvidence(track, { allowLookup: true, client, now: 200 + 30 * 86_400_000 })).status, 'miss');
  assert.equal(calls, 3);
  assert.equal(db.getExternalLyrics(track.id), null, 'a strict miss is not a player miss');
});

test('language tagging uses verified lyrics before web and keeps explicit metadata, manual edits, and the budget', async (t) => {
  process.env.LRCLIB_URL = 'https://lyrics.example.test';
  await coldLoadSettings({
    llm: { provider: 'openrouter', model: 'language-fixture', reasoning: false, keys: { openrouter: 'sk-or-test' } },
    embedding: { enrichment: { lrclibLanguage: true } },
  });
  const calls: Array<{ provider: string; title?: string }> = [];
  const externalClient = createLrclibClient({ baseUrl: 'https://lyrics.example.test', minGapMs: 0 });
  const seedCache = async (track: db.TrackRecord) => lrclibEvidence(track, { allowLookup: true, client: externalClient });
  let confidence = 'high';
  t.mock.method(globalThis, 'fetch', async (input: URL | string | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'lyrics.example.test') {
      const title = url.searchParams.get('track_name') ?? '';
      calls.push({ provider: 'lrclib', title });
      return Response.json({ trackName: title, artistName: 'Fixture Artist', albumName: 'Fixture Album', duration: 220, plainLyrics: lyrics });
    }
    if (url.hostname === 'openrouter.ai') {
      calls.push({ provider: 'llm' });
      assert.match(String(init?.body), /These lines give the classifier/);
      return chatCompletionResponse({ model: 'language-fixture', message: {
        role: 'assistant', content: JSON.stringify({ results: [{ primaryLanguage: 'eng', languages: ['eng'], mode: 'single', confidence }] }),
      } });
    }
    if (url.hostname === 'musicbrainz.org') {
      calls.push({ provider: 'musicbrainz' });
      return Response.json(url.pathname.includes('/recording/')
        ? { relations: [{ type: 'performance', work: { id: 'work-id' } }] } : { language: 'tam' });
    }
    if (url.hostname === 'api.duckduckgo.com') {
      const query = url.searchParams.get('q') ?? '';
      if (query.includes('second-opinion')) return Response.json({ AbstractText: 'Second-Opinion by Fixture Artist. Language: French.' });
      if (query.includes('budget-with-web')) return Response.json({ AbstractText: 'Budget-With-Web by Fixture Artist. Language: Spanish.' });
      return Response.json({});
    }
    if (url.pathname.includes('getLyricsBySongId')) return Response.json({ 'subsonic-response': { status: 'ok' } });
    calls.push({ provider: url.hostname });
    throw new Error('unexpected provider');
  });

  const classified = seed('classified');
  seed('manual');
  db.upsertTrackLanguage('manual', { primaryLanguage: 'fra', languages: ['fra'], mode: 'single', source: 'manual', confidence: 'high', contractVersion: 1 });
  seed('exact-tag');
  db.upsertTrackEnrichment('exact-tag', { lyricLanguage: 'jpn', lastfmTags: null, lyricExcerpt: null });
  seed('exact-work', { musicBrainzId: 'recording-id' });
  await phaseLanguage(['manual', 'exact-tag', 'exact-work', classified.id], false);
  assert.equal(db.getTrack('manual')?.language?.primaryLanguage, 'fra');
  assert.equal(db.getTrack('exact-tag')?.language?.source, 'lyrics-tag');
  assert.equal(db.getTrack('exact-work')?.language?.primaryLanguage, 'tam');
  assert.equal(db.getTrack(classified.id)?.language?.primaryLanguage, 'eng');
  assert.equal(db.getTrack(classified.id)?.language?.source, 'llm');
  assert.deepEqual(calls.map(call => call.provider), ['musicbrainz', 'musicbrainz', 'lrclib', 'llm']);

  const local = seed('has-local-lyrics');
  db.upsertTrackEnrichment(local.id, { lastfmTags: null, lyricExcerpt: lyrics });
  await phaseLanguage([local.id], false);
  assert.equal(calls.filter(call => call.provider === 'lrclib').length, 1);
  assert.equal(db.getTrack(local.id)?.language?.primaryLanguage, 'eng');

  const uncertain = seed('uncertain');
  await seedCache(uncertain);
  confidence = 'review';
  await phaseLanguage([uncertain.id], false);
  assert.equal(db.getTrack(uncertain.id)?.language?.mode, 'unknown');

  const secondOpinion = seed('second-opinion');
  await seedCache(secondOpinion);
  await phaseLanguage([secondOpinion.id], false);
  assert.equal(db.getTrack(secondOpinion.id)?.language?.primaryLanguage, 'fra');
  assert.equal(db.getTrack(secondOpinion.id)?.language?.source, 'consensus');

  const budget = seed('budget');
  await seedCache(budget);
  const budgetWithWeb = seed('budget-with-web');
  await seedCache(budgetWithWeb);
  await settings.update({ llm: { dailyTokenCap: 100 } } as never);
  addDailyUsage(100);
  const modelCallsBefore = calls.filter(call => call.provider === 'llm').length;
  await phaseLanguage([budget.id, budgetWithWeb.id], false);
  assert.equal(calls.filter(call => call.provider === 'llm').length, modelCallsBefore);
  assert.ok(db.languagePendingIds(false).includes(budget.id));
  assert.equal(db.getTrack(budgetWithWeb.id)?.language?.primaryLanguage, 'spa');
});

test('when a recording has no verified lyrics the web fallback still runs', async (t) => {
  await coldLoadSettings({ embedding: { enrichment: { lrclibLanguage: true } } });
  const missed = seed('Missing Lyrics');
  const endpoints: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: URL | string | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.includes('getLyricsBySongId')) return Response.json({ 'subsonic-response': { status: 'ok' } });
    if (url.hostname === 'lyrics.example.test') {
      endpoints.push(url.pathname);
      return url.pathname === '/api/get' ? new Response(null, { status: 404 }) : Response.json([]);
    }
    if (url.hostname === 'api.duckduckgo.com') {
      endpoints.push('search');
      return Response.json({ AbstractText: 'Missing Lyrics by Fixture Artist. Language: Spanish.' });
    }
    throw new Error('unexpected provider');
  });
  await phaseLanguage([missed.id], false);
  assert.deepEqual(endpoints, ['/api/get', '/api/search', 'search', 'search']);
  assert.equal(db.getTrack(missed.id)?.language?.primaryLanguage, 'spa');
  assert.equal(db.getTrack(missed.id)?.language?.source, 'consensus');
});

test('an instrumental answer needs a verified match and no conflicting sung lyrics', async (t) => {
  await coldLoadSettings({ embedding: { enrichment: { lrclibLanguage: true } } });
  const instrumental = seed('Instrumental Fixture');
  const vocal = seed('Vocal Fixture');
  db.upsertTrackEnrichment(vocal.id, { lastfmTags: null, lyricExcerpt: 'I am still singing' });
  t.mock.method(globalThis, 'fetch', async (input: URL | string | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.includes('getLyricsBySongId')) return Response.json({ 'subsonic-response': { status: 'ok' } });
    if (url.hostname === 'lyrics.example.test') return Response.json({
      trackName: url.searchParams.get('track_name'), artistName: instrumental.artist,
      albumName: instrumental.album, duration: instrumental.durationSec, instrumental: true,
    });
    if (url.hostname === 'api.duckduckgo.com') return Response.json({});
    throw new Error('unexpected provider');
  });
  await phaseLanguage([instrumental.id, vocal.id], false);
  assert.equal(db.getTrack(instrumental.id)?.language?.mode, 'instrumental');
  assert.equal(db.getTrack(instrumental.id)?.language?.source, 'lrclib');
  assert.equal(db.getTrack(vocal.id)?.language?.mode, 'unknown');
});

test('fresh lookups are opt-in and the setting survives a cold load', async () => {
  const initial = await coldLoadSettings({});
  assert.equal(initial.embedding.enrichment.lrclibLanguage, false);
  const { setCache } = await import('../src/settings/store.js');
  await settings.update({ embedding: { enrichment: { lrclibLanguage: true } } } as never);
  setCache(null);
  await settings.load();
  assert.equal(settings.get().embedding.enrichment.lrclibLanguage, true);
  await assert.rejects(settings.update({ embedding: { enrichment: { lrclibLanguage: 'yes' } } } as never), /must be true or false/);
});

test('after repeated LRCLIB errors the run continues with web evidence', async (t) => {
  await coldLoadSettings({ embedding: { enrichment: { lrclibLanguage: true } } });
  const ids = Array.from({ length: 4 }, (_, i) => seed(`Provider Outage ${i}`).id);
  let lyricCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input: URL | string | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.includes('getLyricsBySongId')) return Response.json({ 'subsonic-response': { status: 'ok' } });
    if (url.hostname === 'lyrics.example.test') {
      lyricCalls += 1;
      return new Response(null, { status: 500 });
    }
    if (url.hostname === 'api.duckduckgo.com') {
      return Response.json({ AbstractText: 'Provider Outage 3 by Fixture Artist. Language: English.' });
    }
    throw new Error('unexpected provider');
  });
  await phaseLanguage(ids, false);
  assert.equal(lyricCalls, 3);
  assert.equal(db.getTrack(ids[3])?.language?.primaryLanguage, 'eng');
  assert.equal(db.getTrack(ids[0])?.language?.mode, 'unknown');
});
