// Issue #2441: the genre-run guard during a sonic journey.
//
// Reported: with `genreVarietyWindow` set, eight reggae tracks aired in a row,
// five of them journey picks with `guardOutcome: "none"`. The guard stood down
// for any journey (`ownsGenreDirection` counted the waypoint), and a journey
// that starts inside a large, dense genre cluster finds its nearest steps in
// that genre. Now the guard runs, its extra search reads the waypoint's
// neighbours with the run's genre dropped BEFORE the cap, and the re-pick is
// asked to keep heading the journey's way.
//
// Drives the real runTrackEvent over a real better-sqlite3 library: the run
// and its journey come from advanceRun, the tools from the real registry, the
// re-pick through the SDK. Only HTTP and the agent's own model turn are
// synthetic. Run: `npm test -- picker-genre-journey`.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-genre-journey-'));
process.env.STATE_DIR = stateRoot;
process.env.NAVIDROME_URL = 'http://journey-library.invalid';
process.env.LIQUIDSOAP_HOST = 'journey-mixer.invalid';

const settings = await import('../src/settings.js');
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { pickerAgent, runTrackEvent } = await import('../src/broadcast/dj-agent.js');
const runs = await import('../src/broadcast/dj-agent/runs.js');
const { buildPickerTools, waypointCandidatesOutside } = await import('../src/llm/tools.js');
const { getTimeContext, getClockContext, getDateContext } = await import('../src/context.js');

// Two lanes on orthogonal CLAP axes. The reggae cluster leans slightly toward
// the soul shelf, so every waypoint between them has reggae all around it:
// more of it than one journey read (60) returns.
const DIM = 512;
const axis = (i: number, w = 1) => { const v = new Array(DIM).fill(0); v[i] = w; return v; };
const unit = (v: number[]) => { const n = Math.hypot(...v); return v.map(x => x / n); };
const add = (...vs: number[][]) => vs.reduce((a, b) => a.map((x, i) => x + b[i]));
const REGGAE = 0;
const SOUL = 1;
const REGGAE_COUNT = 80;

await db.open({ embeddingDim: 8, adoptStoredDim: true });
for (let i = 0; i < REGGAE_COUNT; i++) {
  const id = `reggae${i}`;
  db.upsertTrackMeta(id, { title: `Riddim ${i}`, artist: `Sound System ${i}`, album: `Yard ${i}`, year: 1978, genres: ['Reggae'], duration: 240 });
  // Medium energy: never the journey's destination bucket.
  db.upsertTrackTags(id, { moods: ['relaxed'], energy: 'medium', source: 'llm' } as never);
  db.upsertTrackAnalysis(id, { bpm: 76, musicalKey: '8A' });
  db.upsertTrackAudioVector(id, unit(add(axis(REGGAE), axis(SOUL, 0.1), axis(10 + (i % 60), 0.05))));
}
// The destination's shelf, high and low energy alike, so the journey lands
// here whatever the daypart asks for.
for (let i = 0; i < 20; i++) {
  const id = `soul${i}`;
  db.upsertTrackMeta(id, { title: `Stomper ${i}`, artist: `Revue ${i}`, album: `Twisted Wheel ${i}`, year: 1966, genres: ['Soul'], duration: 200 });
  db.upsertTrackTags(id, { moods: ['joyful'], energy: i % 2 ? 'high' : 'low', source: 'llm' } as never);
  db.upsertTrackAnalysis(id, { bpm: 80, musicalKey: '8A' });
  db.upsertTrackAudioVector(id, unit(add(axis(SOUL), axis(10 + (i % 60), 0.05))));
}

const realFetch = globalThis.fetch;
const realRun = pickerAgent.run;
const now = Date.now();
const asTrack = (id: string) => ({ id, title: id, artist: library.get(id)?.artist ?? id, duration: 240 });
const isReggae = (id: string) => id.startsWith('reggae');
const isSoul = (id: string) => id.startsWith('soul');
let repickPrompts: string[] = [];
let repickOffers: string[][] = [];

before(async () => {
  await settings.load();
  const personas = settings.get().personas;
  await settings.update({
    personas: personas.map((p: any, i: number) => i === 0 ? { ...p, djMode: true, musicLean: '' } : p),
    shows: [],
    tts: { enabled: false },
    llm: {
      trackSelection: 'agentic', dailyTokenCap: 0, artistVarietyWindow: 0, noRepeatWindow: 0,
      provider: 'openai-compatible', model: 'journey-test',
      baseUrl: 'http://journey-model.invalid/v1', apiKey: 'test', fallback: { enabled: false },
    },
  });
  await library.load();
  // The genre guard's constrained re-pick: take the first candidate offered.
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== 'journey-model.invalid' || init?.method !== 'POST') return new Response('not found', { status: 404 });
    const raw = String(init.body);
    const body = JSON.parse(raw);
    const prompt = String(body.messages.find((m: { role: string }) => m.role === 'user')?.content ?? '');
    const payload = JSON.parse(prompt.split('\n\n')[0]);
    repickPrompts.push(raw);
    repickOffers.push(payload.candidates.map((c: { id: string }) => c.id));
    return Response.json({
      id: 'r', object: 'chat.completion', created: 1, model: 'journey-test',
      choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: {
        name: body.tools[0].function.name,
        arguments: JSON.stringify({ id: payload.candidates[0].id, reason: 'Smooth transition', transition: null }),
      } }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  pickerAgent.run = realRun;
  if (queue._persistTimer) clearTimeout(queue._persistTimer);
  if (queue._recentPlaysTimer) clearTimeout(queue._recentPlaysTimer);
  library.shutdown();
  await removeTempDir(stateRoot);
});

function context() {
  return {
    at: new Date(now).toISOString(), activeShow: null, clock: getClockContext(),
    time: getTimeContext(), date: getDateContext(), dominantMood: null,
    weather: null, festival: null, showHandover: null, listeners: { count: null }, episodeEditorial: '',
  };
}

// One pick after four reggae tracks (on air plus three aired), with a journey
// started on it toward the soul shelf. The agent does what the report shows:
// calls tracksTowardJourney and takes one of its tracks, all of them reggae.
async function pick(t: any, { window, journey = true }: { window: number; journey?: boolean }) {
  settings.get().llm.genreVarietyWindow = window;
  // The first draw starts a run; the second makes it three picks long, so the
  // journey's first waypoint sits a third of the way out, inside the reggae.
  let draws = 0;
  t.mock.method(Math, 'random', () => (!journey ? 0.99 : draws++ === 1 ? 0.99 : 0));
  await runs.advanceRun(false, null);
  queue.current = { track: asTrack('reggae0'), source: 'ai' };
  queue.history = ['reggae1', 'reggae2', 'reggae3'].map(id => ({ track: asTrack(id), source: 'ai' }));
  queue.upcoming = [];
  queue._recentPlays = [];
  queue.djLog = [];
  queue.senderBusy = true;
  const logs: string[] = [];
  const realLog = queue.log;
  queue.log = (_kind: string, line: string) => { logs.push(line); };
  session.start(context());
  repickPrompts = [];
  repickOffers = [];
  let discovered: string[] = [];
  let journeyTool = false;
  pickerAgent.run = async (args: any) => {
    const { tools, seen } = buildPickerTools(args.scope);
    const call = (name: string, input: object) => (tools as any)[name].execute(input, {
      toolCallId: name, messages: [], abortSignal: AbortSignal.timeout(10_000),
    });
    journeyTool = !!(tools as any).tracksTowardJourney;
    const results = await (journeyTool ? call('tracksTowardJourney', {}) : call('tracksThatSoundLikeThis', { songId: 'reggae0' }));
    discovered = [...seen.keys()];
    return {
      object: { id: results[0].id, reason: 'keeps the riddim rolling', say: null, transition: null },
      steps: 1, toolCalls: [], extras: { seen },
    };
  };
  try {
    await runTrackEvent(queue, context(), { wantLink: false, showAt: new Date(now) });
  } finally {
    pickerAgent.run = realRun;
    queue.log = realLog;
    queue.senderBusy = false;
  }
  return { logs, discovered, journeyTool, queued: queue.upcoming.map((item: any) => item.track.id as string) };
}

test('a journey inside a dense genre no longer extends the run past the window', async (t) => {
  const r = await pick(t, { window: 4 });
  assert.ok(r.journeyTool, 'a journey is active for this pick');
  assert.ok(r.discovered.length && r.discovered.every(isReggae), 'the journey\'s own read is all reggae: tracksTowardJourney is never filtered by genre');
  assert.equal(repickOffers.length, 1, 'one constrained re-pick');
  assert.ok(repickOffers[0].length && repickOffers[0].every(isSoul),
    `the waypoint read dropped the run's genre before its cap (offered ${repickOffers[0]})`);
  assert.match(repickPrompts[0], /sonic journey is active/, 'the re-pick is asked to keep heading the journey\'s way');
  assert.ok(isSoul(r.queued.at(-1)!), `the run is broken (queued ${r.queued.at(-1)})`);
  assert.ok(r.logs.some(line => /genre run .* avoided/.test(line) && line.includes('steer-away')), 'the log names the extra search');
});

test('with the window off, a journey pick is left alone and nothing extra is read or asked', async (t) => {
  const r = await pick(t, { window: 0 });
  assert.ok(r.journeyTool);
  assert.equal(repickOffers.length, 0, 'no re-pick call');
  assert.ok(isReggae(r.queued.at(-1)!));
  assert.ok(!r.logs.some(line => line.includes('genre run')));
});

test('the anchor steer reaches beyond eight same-genre offers and the first KNN read', async (t) => {
  const r = await pick(t, { window: 4, journey: false });
  assert.equal(r.journeyTool, false, 'no journey for this pick');
  assert.equal(r.discovered.length, 8, 'the model tool still offers eight tracks');
  assert.ok(r.discovered.every(isReggae), 'the model tool still reads the dense reggae neighbourhood');
  assert.equal(repickOffers.length, 1, 'the genre steer reached the farther soul tracks');
  assert.ok(repickOffers[0].length === 8 && repickOffers[0].every(isSoul));
  assert.doesNotMatch(repickPrompts[0], /A sonic journey is active/);
  assert.ok(isSoul(r.queued.at(-1)!));
});

// A show filter widens every read fivefold (300), so the guard's wider read asks
// for 2,400, and the recency set is added on top: past sqlite-vec's 4096 limit
// once that set passes ~1,700 (a strict full-rotation playlist of that size).
// The read is clamped, so the few outside the run are still offered. The library
// here is smaller than the first read, so the first read already holds them and
// either half of the fix passes this alone: the clamp (pinned on its own by
// knn-limit.test.ts), or keeping the first read's survivors when the wider read
// fails. With both removed it throws.
test('the widened waypoint read under a show filter survives a recency set past the KNN limit', async () => {
  const recentIds = new Set(Array.from({ length: 2000 }, (_, i) => `aired${i}`));
  const few = new Set(['soul0', 'soul1', 'soul2', 'soul3']);
  const waypoint = unit(add(axis(REGGAE), axis(SOUL, 0.3)));
  const offered = await waypointCandidatesOutside(
    { audioWaypoint: waypoint, excludeExplicit: true, recentIds } as never,
    song => few.has(String(song.id)),
  );
  const ids = [...offered.keys()];
  assert.ok(ids.length > 0 && ids.every(id => few.has(id)), `offered ${ids}`);
});
