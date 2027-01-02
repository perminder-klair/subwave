// A listener request naming a song or an artist the library does not hold ends
// the same way in both lanes: `no-match`, nothing queued (#2552, #2614). The
// agent lane used to queue a stand-in and record it as `matched`: "Hotel
// California by Eagles" aired a Punjabi track, and "play PJ Harvey please"
// aired Van Morrison's "Whatever Happened to P.J. Proby" at confidence 1,
// because the unknown-id salvage overruled the agent's own "no id" with a
// forced re-pick among searchLibrary's neighbours by feel. An ask for a kind
// of music keeps its stand-in, recorded as `substituted`.
//
// Run: npm test -- request-named-miss

import assert from 'node:assert/strict';
import test, { after, beforeEach, type TestContext } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { weekFor } from './test-utils/fixtures.js';

const root = createTempDir(join(tmpdir(), 'subwave-request-named-miss-'));
process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = 'http://named-miss-library.invalid';

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { router: requestRouter } = await import('../src/routes/request.js');
const { queue } = await import('../src/broadcast/queue.js');
const { primaryLeg } = await import('../src/llm/internal/provider/legs.js');
const { requestAgent } = await import('../src/broadcast/dj-agent/agents.js');
const { admitsNamedMiss, standInForNamedAsk } = await import('../src/broadcast/dj-agent/named-miss-policy.js');
const { requestLookups, requestStandIn } = await import('../src/util/request-claim.js');

const app = express();
app.use(express.json());
app.use(requestRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const realFetch = globalThis.fetch;
const realRun = requestAgent.run;

const HOST = { ...settings.get().personas[0], id: 'p_host', name: 'Manolo X', language: '' };
const SHOW = 's_named_miss';
const mera = { id: 'mera', title: 'Mera Ke Haal', artist: 'Amrinder Gill', album: 'Judaa', duration: 280, genre: 'Punjabi' };
const proby = { id: 'proby', title: 'Whatever Happened to P.J. Proby', artist: 'Van Morrison', album: 'Down the Road', duration: 190, genre: 'Rock' };
const hotel = { id: 'hotel', title: 'Hotel California', artist: 'Eagles', album: 'Hotel California', duration: 390, genre: 'Rock' };
const ctx = () => ({
  at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' },
  weather: null, festival: null, dominantMood: 'calm',
  activeShow: { id: SHOW, name: 'Named miss', topic: 'tests' },
}) as never;

// searchLibrary's answer when nothing matches word for word: neighbours by
// feel, labelled so.
const vibe = (query: string, tracks: unknown[]) => ({
  name: 'searchLibrary', args: { query }, result: { tracks, note: 'only neighbours by feel', via: 'vibe' },
});
const agentAnswers = (object: unknown, toolCalls: unknown[], seen: Array<{ id: string }>) => {
  requestAgent.run = (async () => ({
    object, steps: 1, toolCalls, extras: { seen: new Map(seen.map(track => [track.id, track])) },
  })) as never;
};

let ip = 0;
let repickCalls = 0;
// What the corrective re-pick answers, when a test lets it run.
let repick: { id: string; ack: string; intro: string } = { id: 'mera', ack: 'Here is one.', intro: 'Here is one.' };
// The direct lane's reading of the request.
let reading: Record<string, unknown> = {};
const named = (title: string | null, artist: string | null) => ({
  kind: 'track', title, artist, album: null, search_terms: [title, artist].filter(Boolean),
  genre: null, language: null, mood: null, sort: null, scope: 'song', unsupported: [], intent: 'A named ask.', ack: 'Coming right up.',
});

beforeEach(async context => {
  const t = context as TestContext;
  await settings.load();
  await settings.update({
    personas: [HOST], activePersonaId: HOST.id,
    shows: [{ id: SHOW, name: 'Named miss', topic: 'tests', personaId: HOST.id, energies: ['medium'] }],
    schedule: weekFor(SHOW), scheduleOverride: null, tts: { enabled: true },
    llm: {
      requestMatching: 'agentic', provider: 'openai-compatible', compatibleMode: 'local',
      baseUrl: 'http://named-miss-model.invalid/v1', model: 'stub', fallback: { enabled: false }, dailyTokenCap: 0,
    },
    requests: { enabled: true, onePendingPerIp: false, maxPending: 50, globalHourlyCap: 1000, repeatCooldownMin: 120 },
  } as never);
  session.start(ctx());
  Object.assign(queue, { upcoming: [], current: null, history: [], djLog: [], senderBusy: true, _recentPlays: [] });
  requestAgent.run = realRun;
  repickCalls = 0;
  repick = { id: 'mera', ack: 'Here is one.', intro: 'Here is one.' };
  reading = named('Hotel California', 'Eagles');
  const leg = primaryLeg();
  for (const model of new Set([leg.model, leg.noThinkModel])) {
    t.mock.method(model as never, 'doGenerate', (async (options: any) => {
      const prompt = JSON.stringify(options.prompt);
      const isRepick = prompt.includes('matches none of the candidates');
      const writingIntro = prompt.includes('Write an intro for this track');
      if (isRepick) repickCalls++;
      const body = isRepick ? repick : reading;
      return {
        content: options.tools?.length && !writingIntro
          ? [{ type: 'tool-call', toolCallId: 'emit', toolName: 'emit', input: JSON.stringify(body) }]
          : [{ type: 'text', text: writingIntro ? 'Here it comes.' : JSON.stringify(body) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
        warnings: [],
      };
    }) as never);
  }
  // The library holds none of what is asked for: every literal search is empty.
  t.mock.method(globalThis, 'fetch', (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin === base) return realFetch(input, init);
    if (url.hostname !== 'named-miss-library.invalid') throw new Error('offline');
    return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', searchResult3: {} } });
  }) as never);
});

after(async () => {
  server.close();
  requestAgent.run = realRun;
  queue.senderBusy = false;
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

async function submit(text: string) {
  const res = await realFetch(`${base}/request`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${++ip}` },
    body: JSON.stringify({ text, name: 'Listener' }),
  });
  const accepted: any = await res.json();
  assert.equal(res.status, 202, JSON.stringify(accepted));
  for (let n = 0; n < 500; n++) {
    const state: any = await (await realFetch(`${base}/request/${accepted.requestId}`)).json();
    if (state.status !== 'pending') return state;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('request did not settle');
}

test('a stand-in the agent owns for a named song is not queued: no-match, as on the direct lane', async () => {
  agentAnswers({
    kind: 'track', id: 'mera', ack: 'No Eagles on these shelves, but here is one for you.',
    intro: 'No Eagles on these shelves, so here is Mera Ke Haal by Amrinder Gill instead.',
  }, [vibe('Hotel California', [mera])], [mera]);
  const state = await submit('Hotel California by Eagles');
  assert.equal(state.outcome, 'no-match');
  assert.equal(queue.upcoming.length, 0);
  assert.equal(repickCalls, 0);
});

test('a stand-in announced with no decline, or declined in another language, is not queued either', async () => {
  for (const lines of [
    { ack: 'Here is a gem for you.', intro: 'Here is Mera Ke Haal by Amrinder Gill.' },
    { ack: 'ईगल्स हमारे पास नहीं है, पर यह सुनिए।', intro: 'यह रहा Mera Ke Haal, Amrinder Gill की आवाज़ में।' },
  ]) {
    agentAnswers({ kind: 'track', id: 'mera', ...lines }, [vibe('Hotel California', [mera])], [mera]);
    const state = await submit('Hotel California by Eagles');
    assert.equal(state.outcome, 'no-match', lines.ack);
    assert.equal(queue.upcoming.length, 0);
  }
});

test('an honest "no id" for a named song is not overruled by the re-pick', async () => {
  agentAnswers({ kind: 'track', id: null, ack: 'Not in the library.', intro: '' }, [vibe('Hotel California', [mera])], [mera]);
  const state = await submit('Hotel California by Eagles');
  assert.equal(state.outcome, 'no-match');
  assert.equal(queue.upcoming.length, 0);
  assert.equal(repickCalls, 0);
});

test('#2614: an artist the library lacks is not answered with a neighbour by feel', async () => {
  reading = named(null, 'PJ Harvey');
  repick = {
    id: 'proby', ack: "you asked for PJ Harvey, but we're spinning Van Morrison's tribute to P.J. Proby instead.",
    intro: 'Here is Van Morrison.',
  };
  agentAnswers({ kind: 'track', id: null, ack: '', intro: '' }, [
    vibe('PJ Harvey', [proby, mera]),
    { name: 'topSongsByArtist', args: { artist: 'PJ Harvey' }, result: [] },
  ], [proby, mera]);
  const state = await submit('play PJ Harvey please');
  assert.equal(state.outcome, 'no-match');
  assert.equal(queue.upcoming.length, 0);
  assert.equal(repickCalls, 0);
});

test('an ask for a kind of music keeps its stand-in, recorded as substituted with the artist it missed', async () => {
  agentAnswers({
    kind: 'track', id: 'mera', ack: 'No Eagles on these shelves, but here is one for you.',
    intro: 'No Eagles on these shelves, so here is Mera Ke Haal by Amrinder Gill instead.',
  }, [vibe('Eagles', [mera]), { name: 'topSongsByArtist', args: { artist: 'Eagles' }, result: [] }], [mera]);
  const state = await submit('play something by Eagles');
  assert.equal(state.outcome, 'substituted');
  assert.equal(queue.upcoming[0]?.track.id, 'mera');
});

test('a forgotten id is still salvaged when a candidate is what the listener named', async () => {
  repick = { id: 'hotel', ack: 'Coming up.', intro: 'Here is Hotel California by Eagles.' };
  agentAnswers({ kind: 'track', id: null, ack: '', intro: '' },
    [{ name: 'searchLibrary', args: { query: 'Hotel California' }, result: [hotel] }], [hotel, mera]);
  const state = await submit('Hotel California by Eagles');
  assert.equal(state.outcome, 'matched');
  assert.equal(queue.upcoming[0]?.track.id, 'hotel');
  assert.equal(repickCalls, 1);
});

test('a track the listener named is matched', async () => {
  agentAnswers({ kind: 'track', id: 'hotel', ack: 'Coming up.', intro: 'Here is Hotel California by Eagles.' },
    [{ name: 'searchLibrary', args: { query: 'Hotel California' }, result: [hotel] }], [hotel]);
  const state = await submit('Hotel California by Eagles');
  assert.equal(state.outcome, 'matched');
  assert.equal(queue.upcoming[0]?.track.id, 'hotel');
});

test('the direct lane queues a song under a joint credit, and refuses it by name when it is already queued', async context => {
  const joint = { id: 'joint', title: 'Misunderstood', artist: 'Tegi Pannu & SOE', album: 'Single', duration: 200 };
  const namesake = { id: 'namesake', title: 'Misunderstood', artist: 'Kenny K-Shot', album: 'Single', duration: 200 };
  let library = [namesake, joint];
  (context as TestContext).mock.method(globalThis, 'fetch', (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin === base) return realFetch(input, init);
    if (url.hostname !== 'named-miss-library.invalid') throw new Error('offline');
    const hit = url.pathname.includes('search3') && /misunderstood/i.test(url.searchParams.get('query') || '') && url.searchParams.get('songOffset') !== '25';
    return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', searchResult3: hit ? { song: library } : {} } });
  }) as never);
  await settings.update({ llm: { requestMatching: 'direct' } } as never);
  // A reading of search terms alone looks the title up without the artist, so
  // only the label is at stake: the song they named is no alternative.
  const termsOnly = { ...named(null, null), search_terms: ['Misunderstood', 'Tegi Pannu'] };
  for (const [read, songs] of [[named('Misunderstood', 'Tegi Pannu'), [namesake, joint]], [termsOnly, [joint]]] as const) {
    reading = read;
    library = [...songs];
    queue.upcoming = [];
    const state = await submit('Misunderstood by Tegi Pannu');
    assert.equal(state.outcome, 'matched');
    assert.equal(queue.upcoming[0]?.track.id, 'joint');
  }
  const again = await submit('Misunderstood by Tegi Pannu');
  assert.equal(again.outcome, 'already-queued');
  assert.equal(queue.upcoming.length, 1);
});

test('admitsNamedMiss: only a null id, after a lookup in the listener\'s words, with nothing they named', () => {
  const text = 'play PJ Harvey please';
  const calls = [vibe('PJ Harvey', [proby])];
  const base = { toolCalls: calls, requestText: text, lookups: requestLookups(calls, text), candidates: [proby] };
  assert.equal(admitsNamedMiss({ ...base, id: null }), true);
  assert.equal(admitsNamedMiss({ ...base, id: 'made-up' }), false, 'a fabricated id is the salvage\'s');
  // The run searched in its own words, so it read no name of the listener's.
  const own = [vibe('moody alternative rock', [proby])];
  assert.equal(admitsNamedMiss({ ...base, id: null, toolCalls: own, lookups: requestLookups(own, text) }), false);
  // A nickname the run resolved: the lookup names the candidate.
  const king = [{ name: 'topSongsByArtist', args: { artist: 'Elvis Presley' }, result: [] }, vibe('the King', [])];
  const elvis = { id: 'e', title: 'Suspicious Minds', artist: 'Elvis Presley' };
  assert.equal(admitsNamedMiss({
    id: null, toolCalls: king, requestText: 'play the King', lookups: requestLookups(king, 'play the King'), candidates: [elvis],
  }), false);
});

test('standInForNamedAsk: by the run\'s lines, or by its lookups when no line declines', () => {
  const calls = [vibe('Hotel California', [mera])];
  const ask = (requestText: string, track: typeof mera, toolCalls: unknown[] = calls) => ({
    track, toolCalls: toolCalls as never, requestText, lookups: requestLookups(toolCalls as never, requestText),
  });
  assert.equal(standInForNamedAsk({ ...ask('Hotel California by Eagles', mera), standIn: true }), true);
  // No line declines, but the run looked the name up and chose something else.
  assert.equal(standInForNamedAsk({ ...ask('Hotel California by Eagles', mera), standIn: false }), true);
  // The track they named is no stand-in.
  const found = [{ name: 'searchLibrary', args: { query: 'Hotel California' }, result: [hotel] }];
  assert.equal(standInForNamedAsk({ ...ask('Hotel California by Eagles', hotel, found), standIn: false }), false);
  // A run that looked nothing up in the listener's words read no name.
  assert.equal(standInForNamedAsk({ ...ask('Hotel California by Eagles', mera, [vibe('soft rock', [mera])]), standIn: false }), false);
  // An open ask keeps its stand-in either way.
  assert.equal(standInForNamedAsk({ ...ask('play some PJ Harvey', mera, [vibe('PJ Harvey', [mera])]), standIn: true }), false);
  assert.equal(standInForNamedAsk({ ...ask('more like this please', mera, [vibe('more like this', [mera])]), standIn: false }), false);
});

test('admitsNamedMiss: a title and artist are met only by that recording, never by a name that looks like theirs', () => {
  const text = 'Standard by Sahib';
  const neighbour = { id: 'n', title: 'Sahibaan', artist: 'Kanishk Seth & Devashri Manohar' };
  const calls = [{ name: 'searchLibrary', args: { query: 'Sahib' }, result: { tracks: [neighbour], note: 'held' } }];
  const base = { id: null, toolCalls: calls, requestText: text, lookups: requestLookups(calls, text) };
  assert.equal(admitsNamedMiss({ ...base, candidates: [neighbour] }), true);
  assert.equal(admitsNamedMiss({ ...base, candidates: [neighbour, { id: 'o', title: 'Picha Ni Chad De', artist: 'Sahib' }] }), true);
  assert.equal(admitsNamedMiss({ ...base, candidates: [neighbour, { id: 's', title: 'Standard', artist: 'Sahib' }] }), false, 'a forgotten id');
});

test('admitsNamedMiss: an open ask with a forgotten id keeps the re-pick', () => {
  const text = 'play something chill';
  const calls = [vibe('chill', [mera])];
  assert.equal(admitsNamedMiss({ id: null, toolCalls: calls, requestText: text, lookups: requestLookups(calls, text), candidates: [mera] }), false);
});

test('"you asked for X, but" declines the name, so the track reads as a stand-in', () => {
  const line = "Platter Pete, you asked for PJ Harvey, but we're spinning Van Morrison's tribute to P.J. Proby instead.";
  assert.equal(requestStandIn([line], { track: proby, requestText: 'play PJ Harvey please', requester: 'Platter Pete' }), true);
});
