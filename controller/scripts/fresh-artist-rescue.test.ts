// #2688 on air: a run holding only acts inside the spacing window played one of
// them again, on a show with thousands of other artists. The real pick route,
// guard, pool and queue insertion; only HTTP and the agent's run are synthetic.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-fresh-rescue-'));
process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = 'http://rescue-library.invalid';
const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { pickerAgent, runTrackEvent } = await import('../src/broadcast/dj-agent.js');
const { clearPoolCache } = await import('../src/music/picker.js');
const { getClockContext, getTimeContext, getDateContext } = await import('../src/context.js');

const song = (id: string, artist: string) => ({ id, title: id, artist, duration: 240 });
const onAir = song('Sonora', 'Hermanos Gutiérrez');
const picked = song('Tupi', 'Fabiano do Nascimento');
const anchorAct = song('El Bueno', 'Hermanos Gutiérrez');
const older = song('Older act again', 'Filler B');
const fresh = song('Fresh record', 'Kate Bush');
const realFetch = globalThis.fetch;
const realRun = pickerAgent.run;
let catalogue: ReturnType<typeof song>[] = [];
let modelCalls = 0;

before(async () => {
  await settings.load();
  await settings.update({ tts: { enabled: false }, llm: {
    provider: 'openai-compatible', model: 'rescue-test', baseUrl: 'http://rescue-model.invalid/v1', apiKey: 'test',
    fallback: { enabled: false }, noRepeatWindow: 0, artistVarietyWindow: 20,
  } });
  await library.load();
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'rescue-library.invalid') {
      const data = url.pathname.endsWith('/getRandomSongs') ? { randomSongs: { song: catalogue } } : {};
      return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } });
    }
    if (url.hostname !== 'rescue-model.invalid') return new Response('', { status: 404 });
    modelCalls++;
    const body = JSON.parse(String(init?.body));
    const payload = JSON.parse(body.messages.find((m: { role: string }) => m.role === 'user').content.split('\n\n')[0]);
    return chatCompletionResponse({ id: 'rescue', created: 0, model: 'rescue-test', message: {
      role: 'assistant', content: null, tool_calls: [{ id: 'emit', type: 'function', function: {
        name: body.tools[0].function.name,
        arguments: JSON.stringify({ id: payload.candidates[0].id, reason: 'Synthetic choice' }),
      } }],
    } });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  pickerAgent.run = realRun;
  library.shutdown();
  await removeTempDir(root);
});

async function run(pool: ReturnType<typeof song>[], seen: ReturnType<typeof song>[], elapsedSec = 10) {
  catalogue = pool;
  modelCalls = 0;
  clearPoolCache();
  const q = Object.create(queue);
  q.current = { track: onAir, source: 'ai', startedAt: new Date(Date.now() - elapsedSec * 1000).toISOString() };
  q.upcoming = []; q.history = []; q.senderBusy = true;
  // Newest first: Fabiano two slots back, Filler B four.
  q._recentPlays = [song('Se Ela Preguntar', picked.artist), song('a', 'Filler A'), song('b', 'Filler B')]
    .map(s => ({ ...s, endedAt: new Date().toISOString() }));
  const logs: string[] = [];
  q.log = (_kind: string, line: string) => logs.push(line);
  pickerAgent.run = async () => ({
    object: { id: picked.id, reason: 'Synthetic choice', say: null, transition: null },
    steps: 1, toolCalls: [], extras: { seen: new Map(seen.map(s => [s.id, s])) },
  });
  const ctx = {
    at: new Date().toISOString(), activeShow: null, clock: getClockContext(), time: getTimeContext(),
    date: getDateContext(), dominantMood: null, weather: null, festival: null, showHandover: null,
    listeners: { count: null }, episodeEditorial: '',
  };
  session.start(ctx);
  try { await runTrackEvent(q, ctx, { wantLink: false }); }
  finally { if (q._persistTimer) clearTimeout(q._persistTimer); }
  return { ids: q.upcoming.map((i: { track: { id: string } }) => i.track.id), logs };
}

test('a run of recent acts gives its slot to a fresh artist from the pool', async () => {
  const { ids, logs } = await run([older, fresh], [picked, anchorAct]);
  assert.deepEqual(ids, [fresh.id]);
  assert.equal(modelCalls, 1);
  assert.ok(logs.some(l => /"Fabiano do Nascimento" avoided — no fresher artist/.test(l)), logs.join(' | '));
});

test('a pool with no fresh act costs no model call, and the least-recent swap plays as before', async () => {
  const { ids } = await run([song('Filler A again', 'Filler A')], [picked, anchorAct, older]);
  assert.deepEqual(ids, [older.id], 'the run\'s own older act, never the pool\'s nearer one');
  assert.equal(modelCalls, 0);
});

test('a pool with no fresh act and nothing older in the run keeps the pick', async () => {
  const { ids } = await run([older], [picked, anchorAct]);
  assert.deepEqual(ids, [picked.id]);
  assert.equal(modelCalls, 0);
});

test('with the track on air past the hard deadline the rescue stands down', async () => {
  const { ids } = await run([fresh], [picked, anchorAct], 210);
  assert.deepEqual(ids, [picked.id]);
  assert.equal(modelCalls, 0);
});
