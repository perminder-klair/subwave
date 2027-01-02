// A Hot Mix show's phrase-ready preference through the real pick paths, with
// only HTTP stubbed: the Agentic discovery tools, the Track Shortlist built
// through them, the stateless pool, and the enqueue that stamps the chosen
// tier. The bars are real library rows read through the reader
// (music/phrase-ready.ts).
//
// The rules pinned here: with the preference on, as a Hot Mix show has it, the
// tracks a phrase mix can place come first on every path and carry
// `phrase_ready`, nothing is dropped; with it or the phrase mix off, no flag,
// no clause, the order the paths gave before. And whatever the persona, a Hot
// Mix pick is asked for no transition effect: the mixer owns every seam.
// Run: npm test -- hot-mix-phrase-ready-picks

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { barsOf, storeBarsOf, storeSteadyTrack } from './test-utils/hot-mix-track.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-phrase-ready-picks-'));
process.env.STATE_DIR = stateRoot;
process.env.NAVIDROME_URL = 'http://phrase-ready-picks.invalid';
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const settings = await import('../src/settings.js');
const { updateWithHotMix } = await import('./test-utils/hot-mix-show.js');
const library = await import('../src/music/library.js');
const blocklist = await import('../src/music/blocklist.js');
const { queue } = await import('../src/broadcast/queue.js');
const { pickViaPool, clearPoolCache } = await import('../src/music/picker.js');
const { clearPlaylistCache } = await import('../src/music/show-playlist.js');
const { effectEventClause, livePickerScope } = await import('../src/broadcast/dj-agent.js');
const { PICK_SCHEMA, PICK_SCHEMA_HOT_MIX, pickSchemaBase } = await import('../src/broadcast/dj-agent/schemas.js');
const { effectsGuidance } = await import('../src/llm/internal/prompts/picker.js');
const { buildPickerTools } = await import('../src/llm/internal/tools/picker/index.js');
const { buildShortlist } = await import('../src/music/shortlist.js');
const { shortlistCandidateForPick } = await import('../src/broadcast/dj-agent/shortlist-pick.js');
const { enqueuePick } = await import('../src/broadcast/dj-agent/enqueue.js');
const { phraseReadyTiers, clearPhraseReadyCache } = await import('../src/music/phrase-ready.js');
const { showMusicLean } = await import('../src/llm/dj.js');
const { forgetNextTracks, nextTracks } = await import('../src/broadcast/next-tracks.js');
const db = await import('../src/music/library-db.js');
const { PHRASE_READY_CLAUSE } = await import('../src/music/phrase-ready-policy.js');

type Song = { id: string; title: string; artist: string; duration: number; genre: string; genres: Array<{ name: string }> };
let seq = 0;
const song = (id: string): Song => ({ id, title: id, artist: `Act ${++seq}`, duration: 300, genre: 'House', genres: [{ name: 'House' }] });

// Four candidates inside a ±6 % window around 124, the nearest tempo first:
// none has no bars, short has a 4-bar intro, older's bars were measured on a
// grid measured again since, ready has a 32-bar intro.
const NONE = song('none-124');
const SHORT = song('short-125');
const OLDER = song('older-126');
const READY = song('ready-127');
const ALL = [NONE, SHORT, OLDER, READY];

let random: Song[] = [];
let offered: Array<Array<Record<string, unknown>>> = [];
let systems: string[] = [];
let bodies: string[] = [];

const realFetch = globalThis.fetch;
before(async () => {
  await settings.load();
  await settings.update({
    tts: { enabled: false },
    llm: { provider: 'openai-compatible', model: 'phrase-ready-test', baseUrl: 'http://phrase-ready-model.invalid/v1', apiKey: 'test' },
  } as never);
  await blocklist.load();
  await library.load();
  await settings.update({ audio: { wholeTrackBeatGrids: true } } as never);
  for (const [id, bpm] of [['on-air-124', 124], ['none-124', 124], ['short-125', 125], ['older-126', 126], ['ready-127', 127]] as const) await storeSteadyTrack(id, bpm);
  await storeBarsOf('short-125', 125, barsOf(125, 140, 5, 130));
  await storeBarsOf('older-126', 126, barsOf(126, 140, 33, 130));
  await storeSteadyTrack('older-126', 126);
  await storeBarsOf('ready-127', 127, barsOf(127, 140, 33, 130));
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'phrase-ready-model.invalid') {
      const body = JSON.parse(String(init?.body));
      let payload: any = null;
      try { payload = JSON.parse(body.messages.find((m: any) => m.role === 'user').content.split('\n\n')[0]); } catch { /* not a pool pick */ }
      if (!Array.isArray(payload?.candidates)) return new Response('offline', { status: 503 });
      offered.push(payload.candidates);
      systems.push(String(body.messages.find((m: any) => m.role === 'system')?.content ?? ''));
      bodies.push(String(init?.body));
      return chatCompletionResponse({
        id: 'c', created: 0, model: 'phrase-ready-test',
        message: {
          role: 'assistant', content: null, tool_calls: [{
            id: 't', type: 'function',
            function: { name: body.tools[0].function.name, arguments: JSON.stringify({ id: payload.candidates[0].id, reason: 'Fixture' }) },
          }],
        },
      });
    }
    if (url.hostname !== 'phrase-ready-picks.invalid') return new Response('offline', { status: 503 });
    const endpoint = url.pathname.split('/').at(-1);
    const data = endpoint === 'getRandomSongs' ? { randomSongs: { song: random } }
      : endpoint === 'getSongsByGenre' ? { songsByGenre: { song: random } }
        : endpoint === 'getGenres' ? { genres: { genre: [{ value: 'House', songCount: 10 }] } }
          : {};
    return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } });
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  library.shutdown();
  await removeTempDir(stateRoot);
});

beforeEach(() => {
  random = [];
  offered = [];
  systems = [];
  bodies = [];
  clearPoolCache();
  clearPlaylistCache();
  clearPhraseReadyCache();
});

async function onAir(hotMix: Record<string, unknown>) {
  const now = Date.now();
  await updateWithHotMix({
    shows: [{ id: 's_mix', name: 'Night Mix', personaId: settings.get().personas[0].id, hotMix: { enabled: true, maxStepPct: 6, ...hotMix } }],
    scheduleOverride: { showId: 's_mix', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  } as never);
  return settings.resolveActiveShow();
}

const ON = {};
const OFF = { preferPhraseReady: false };
const NO_PHRASE = { phraseMix: false };

function stubQueue() {
  const q = Object.create(queue);
  q.current = { track: { id: 'on-air-124', title: 'On Air', artist: 'On Air Act', bpm: 124 } };
  q.upcoming = [];
  q.history = [];
  q._recentPlays = [];
  const logs: Array<{ kind: string; line: string; meta?: unknown }> = [];
  q.log = (kind: string, line: string, meta?: unknown) => { logs.push({ kind, line, meta }); };
  return { q, logs };
}

// The freshness shuffle in front of the tools draws on Math.random: a fixed
// draw makes the order before the preference the same on every run.
async function withFixedRandom<T>(fn: () => Promise<T>): Promise<T> {
  const real = Math.random;
  let n = 0;
  Math.random = () => ((n++ * 0.37) % 1);
  try { return await fn(); } finally { Math.random = real; }
}

const ids = (xs: Array<{ id?: unknown }>) => xs.map((x) => x.id);
const flagged = (xs: Array<Record<string, unknown>>) => xs.filter((x) => 'phrase_ready' in x).map((x) => [x.id, x.phrase_ready]);

// ─── The reader ─────────────────────────────────────────────────────────────

test('reader: each candidate\'s tier from its library rows, in one batch', () => {
  const tiers = phraseReadyTiers([...ALL, { id: 'not-in-library' }, { title: 'no id' }], 8);
  assert.deepEqual(Object.fromEntries(tiers), { 'none-124': 2, 'short-125': 1, 'older-126': 2, 'ready-127': 0, 'not-in-library': 2 });
  // A remembered verdict answers the same (the cache is keyed on the rows).
  assert.deepEqual(Object.fromEntries(phraseReadyTiers(ALL, 8)), { 'none-124': 2, 'short-125': 1, 'older-126': 2, 'ready-127': 0 });
  // 32 bars before ready's kick: a 32-bar show still enters it.
  assert.equal(phraseReadyTiers([READY], 32).get('ready-127'), 0);
});

// ─── Agentic discovery tools ────────────────────────────────────────────────

async function agenticSeen(hotMix: Record<string, unknown>) {
  await onAir(hotMix);
  random = ALL;
  const { q } = stubQueue();
  const { scope } = await livePickerScope(q);
  const { tools, seen } = buildPickerTools(scope) as any;
  const answer: any = await withFixedRandom(() => tools.randomSongs.execute({}, {}));
  return { scope, seen: [...seen.values()] as Array<Record<string, unknown>>, answer: (answer.tracks ?? answer) as Array<Record<string, unknown>> };
}

test('agentic: the tools offer phrase-ready first, flag it, and drop nothing', async () => {
  const off = await agenticSeen(OFF);
  const on = await agenticSeen(ON);
  assert.equal(on.scope.phraseReadyBars, 16);
  assert.deepEqual(ids(on.answer), ['ready-127', 'short-125', ...ids(off.answer).filter((id) => id !== 'ready-127' && id !== 'short-125')]);
  assert.deepEqual([...ids(on.answer)].sort(), [...ids(off.answer)].sort(), 'the same tracks, only reordered');
  assert.deepEqual(flagged(on.answer), [['ready-127', true]]);
});

test('agentic: switched off, or with the phrase mix off, the scope carries nothing and the order is the same', async () => {
  const absent = await agenticSeen(OFF);
  const off = await agenticSeen(NO_PHRASE);
  assert.equal(absent.scope.phraseReadyBars, null);
  assert.equal(off.scope.phraseReadyBars, null);
  assert.deepEqual(flagged(absent.answer), []);
  assert.equal(JSON.stringify(off.answer), JSON.stringify(absent.answer));
});

// ─── The Track Shortlist ────────────────────────────────────────────────────

async function shortlistOf(hotMix: Record<string, unknown>) {
  await onAir(hotMix);
  random = ALL;
  const { q } = stubQueue();
  const { scope } = await livePickerScope(q);
  return withFixedRandom(() => buildShortlist({ scope, currentTrackId: 'on-air-124', discoveryPasses: 3, transitionTarget: { bpm: 124, key: '8A' } } as never));
}

test('shortlist: the fit order, then phrase-ready first, and the model reads the flag', async () => {
  const off = await shortlistOf(OFF);
  const on = await shortlistOf(ON);
  assert.equal(ids(on.candidates)[0], 'ready-127');
  assert.equal(ids(on.candidates)[1], 'short-125');
  assert.deepEqual([...ids(on.candidates)].sort(), [...ids(off.candidates)].sort());
  const shown = on.candidates.map((c: any) => shortlistCandidateForPick(c));
  assert.deepEqual(flagged(shown), [['ready-127', true]]);
  assert.deepEqual(flagged(off.candidates.map((c: any) => shortlistCandidateForPick(c))), []);
});

// ─── The stateless pool ─────────────────────────────────────────────────────

async function poolRun(hotMix: Record<string, unknown>) {
  const show = await onAir(hotMix);
  random = ALL;
  clearPoolCache();
  const { q, logs } = stubQueue();
  const picked = await withFixedRandom(() => pickViaPool(q, { dominantMood: null, activeShow: show, time: { period: 'night' } }, null, null, {}));
  return { picked, logs };
}

test('pool: phrase-ready first after the soft re-rank, flagged, and the guidance names the flag', async () => {
  await poolRun(OFF);
  const [offOffered] = offered;
  const [offSystem] = systems;
  offered = []; systems = [];
  await poolRun(ON);
  const [onOffered] = offered;
  assert.equal(onOffered[0].id, 'ready-127');
  assert.equal(onOffered[1].id, 'short-125');
  assert.deepEqual(ids(onOffered).sort(), ids(offOffered).sort());
  assert.deepEqual(flagged(onOffered), [['ready-127', true]]);
  assert.ok(systems[0].includes(PHRASE_READY_CLAUSE.trim()), systems[0]);
  assert.equal(systems[0].replace(PHRASE_READY_CLAUSE, ''), offSystem, 'the clause is the only change to the system prompt');
});

test('pool: switched off, the request bytes are the same as with the phrase mix off', async () => {
  await poolRun(OFF);
  await poolRun(NO_PHRASE);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1], bodies[0]);
  assert.ok(!bodies[0].includes('phrase_ready'));
  assert.ok(!bodies[0].includes('phrase-mix'));
});

test('prompt: the shared show line gains the clause only while the preference stands', () => {
  const base = { name: 'Night Mix', topic: '', genres: ['House'] };
  const before = showMusicLean(base);
  for (const hotMix of [{ enabled: false }, { enabled: true, ...OFF }, { enabled: true, ...NO_PHRASE }]) {
    assert.equal(showMusicLean({ ...base, hotMix }), before);
  }
  assert.equal(showMusicLean({ ...base, hotMix: { enabled: true } }), before + PHRASE_READY_CLAUSE);
});

// ─── No transition choice on a Hot Mix pick ─────────────────────────────────

test('a DJ-mode persona is asked for a transition on any show but a Hot Mix one: prompt, schema and nudge', async () => {
  await settings.update({ personas: settings.get().personas.map((p: any, i: number) => (i ? p : { ...p, djMode: true })) } as never);
  try {
    const mix = await onAir(ON);
    const plain = { ...mix, hotMix: undefined };
    assert.equal(settings.pickEffectsActive(mix), false);
    assert.equal(settings.pickEffectsActive(plain), true, 'the persona is in DJ mode');
    assert.equal(effectsGuidance(mix), '');
    assert.notEqual(effectsGuidance(plain), '');
    assert.equal(pickSchemaBase(mix), PICK_SCHEMA_HOT_MIX);
    assert.equal(pickSchemaBase(plain), PICK_SCHEMA);
    assert.equal(effectEventClause('', mix), '');
    assert.notEqual(effectEventClause('', plain), '');
    await poolRun(ON);
    assert.ok(!bodies[0].includes('"transition"'), 'the pool asks for no transition');
  } finally {
    await settings.update({ personas: settings.get().personas.map((p: any, i: number) => (i ? p : { ...p, djMode: false })) } as never);
  }
});

// ─── The queued pick's telemetry ────────────────────────────────────────────

async function enqueue(hotMix: Record<string, unknown>, chosen: Song) {
  await onAir(hotMix);
  const { q, logs } = stubQueue();
  const pushed: any[] = [];
  q.stationHoldsPicks = () => false;
  q.push = async (args: any) => { pushed.push(args); return 1; };
  const pos = await enqueuePick(q, chosen, 'Fixture', 'pool', null, null, {}, { showAt: new Date() });
  return { pos, pushed, logs };
}

test('enqueue: a pick on a show with the switch on carries its tier to the queue and the booth', async () => {
  const ready = await enqueue(ON, READY);
  assert.equal(ready.pos, 1);
  assert.equal(ready.pushed[0].phraseReadyTier, 0);
  assert.ok(ready.logs.some((l) => l.kind === 'picker' && /phrase-ready preference: picked a tier 0 track/.test(l.line)), JSON.stringify(ready.logs));
  assert.deepEqual((ready.logs.find((l) => l.kind === 'ai-pick')?.meta as any)?.phraseReadyTier, 0);
  assert.equal((await enqueue(ON, SHORT)).pushed[0].phraseReadyTier, 1);
  assert.equal((await enqueue(ON, NONE)).pushed[0].phraseReadyTier, 2);
});

test('enqueue: switched off, the push and the log are what they were', async () => {
  const off = await enqueue(OFF, READY);
  assert.equal('phraseReadyTier' in off.pushed[0], false);
  assert.deepEqual(off.logs.find((l) => l.kind === 'ai-pick')?.meta, { reason: 'Fixture', source: 'pool' });
  assert.ok(!off.logs.some((l) => /phrase-ready/.test(l.line)));
});

// ─── Unsure bars: the last resort ───────────────────────────────────────────

test('pool and Shortlist: a track whose bars cannot be matched is offered only when nothing else is', async () => {
  const unsure = song('unsure-124');
  await storeSteadyTrack(unsure.id, 124, { unsureBars: true });
  // With the phrase-ready order off too: the rule is Hot Mix's own.
  for (const hotMix of [ON, OFF]) {
    const show = await onAir(hotMix);
    const pool = async (songs: Song[]) => {
      random = songs;
      offered = [];
      clearPoolCache();
      const { q } = stubQueue();
      await pickViaPool(q, { dominantMood: null, activeShow: show, time: { period: 'night' } } as never, null, null, {} as never);
      return ids(offered[0] as Array<{ id: string }>).sort();
    };
    assert.deepEqual(await pool([unsure, READY, SHORT]), ['ready-127', 'short-125']);
    assert.deepEqual(await pool([unsure]), ['unsure-124'], 'never starved');

    random = [unsure, READY];
    const { q } = stubQueue();
    const { scope } = await livePickerScope(q);
    const list = await buildShortlist({ scope, discoveryPasses: 1 } as never);
    const got = ids(list.candidates);
    assert.ok(got.includes('ready-127') && !got.includes('unsure-124'), String(got));
  }
});

// ─── The operator's next tracks (broadcast/next-tracks.ts) ──────────────────

test('next tracks: ranked and scored on the grid\'s tempo in a Hot Mix show, with no booth line', async () => {
  await storeSteadyTrack('far-130', 130);
  random = [song('far-130'), song('no-grid-here'), ...ALL];
  const set = (bpm: number, id = 'on-air-124') => db.requireDb().prepare('UPDATE tracks SET bpm = ? WHERE id = ?').run(bpm, id);
  // The library's own readings are off: only the grids say 124 and 130.
  set(131);
  set(124, 'far-130');
  try {
    await onAir(NO_PHRASE);
    const { q, logs } = stubQueue();
    q.current.track.bpm = 131;
    forgetNextTracks();
    const { rows } = await nextTracks(q, 12);
    assert.deepEqual([...ids(rows)].sort(), ['far-130', ...ids(ALL)].sort(), 'inside the window, with a grid');
    assert.equal(rows.at(-1)!.id, 'far-130', 'near 131, the wrong reading, is not near 124');
    const fit = Object.fromEntries(rows.map((r) => [r.id, r.fit]));
    assert.equal(fit['none-124'], 5);
    assert.ok(fit['far-130']! < 5, 'the fit it shows is judged on the grid too');
    assert.deepEqual(logs, []);
  } finally {
    set(124);
    forgetNextTracks();
  }
});
