// A styled POST /dj/say may name another presenter when the operator's own
// instruction does: the off-air-presenter guard (util/host-name-policy.ts)
// takes the instruction as the line's credits, in the writer's one retry
// (generateAdLib → djText `suppliedNames`) and at the speech gate
// (queue.announce `credits`). Before that, "plug Wren's show tomorrow at
// nine" was regenerated with a note forbidding the name and then answered 502.
// A name the instruction did not supply is still caught, so the model cannot
// put an off-air presenter on the mic through an unrelated instruction.
//
// Run: npm test -- host-name-dj-routes

import assert from 'node:assert/strict';
import { after, beforeEach, test, type TestContext } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { weekFor as fullScheduleWeek } from './test-utils/fixtures.js';
import { listen } from './test-utils/http.js';

const root = createTempDir(join(tmpdir(), 'subwave-host-name-routes-'));
process.env.STATE_DIR = root;
// requireAdmin is a no-op with these unset, so the dj router mounts bare.
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { primaryLeg } = await import('../src/llm/internal/provider/legs.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');

const app = express();
app.use(express.json());
app.use(djRouter);
const http = await listen(app);

type Seams = { _speak: (text: string) => Promise<string>; _airVoice: () => Promise<unknown> };
const seams = queue as unknown as Seams;
const real = { speak: seams._speak, airVoice: seams._airVoice };

const template = settings.get().personas[0];
const HOST = { ...template, id: 'p_host', name: 'Manolo Vega', language: '' };
const OFF_AIR = { ...template, id: 'p_off', name: 'Wren Calloway', language: '' };
const SHOW = 's_host_name_routes';
const ctx = () => ({
  at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' },
  clock: {}, weather: null, festival: null, dominantMood: 'calm',
  activeShow: { id: SHOW, name: 'Day Shift', topic: 'tests' },
}) as never;

const wav = join(root, 'test.wav');
await writeSilentWav(wav, 100);

let spoken: string[] = [];
let replies: string[] = [];
let calls = 0;

function stubModel(t: TestContext) {
  const leg = primaryLeg();
  for (const model of new Set([leg.model, leg.noThinkModel])) t.mock.method(model as never, 'doGenerate', (async () => {
    calls++;
    const text = replies.shift() ?? 'A plain line from the desk.';
    return {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
      warnings: [],
    };
  }) as never);
}

async function post(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${http.url}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

beforeEach(async () => {
  spoken = [];
  replies = [];
  calls = 0;
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.current = null;
  queue.history = [];
  queue.djLog = [];
  seams._speak = async (text: string) => { spoken.push(text); return wav; };
  seams._airVoice = async () => ({ voiceId: 'v', clipMs: 1_000, aired: Promise.resolve(null) });
  await settings.update({
    personas: [HOST, OFF_AIR], activePersonaId: HOST.id,
    shows: [{ id: SHOW, name: 'Day Shift', topic: 'tests', personaId: HOST.id, guestPersonaIds: [], energies: ['medium'] }],
    schedule: fullScheduleWeek(SHOW), scheduleOverride: null,
    tts: { enabled: true },
    llm: { provider: 'openai-compatible', compatibleMode: 'local', baseUrl: 'http://host-name-model.invalid/v1',
      model: 'stub', fallback: { enabled: false }, dailyTokenCap: 0 },
  } as never);
  session.start(ctx());
});

after(async () => {
  seams._speak = real.speak;
  seams._airVoice = real.airVoice;
  queue.senderBusy = false;
  await http.close();
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

test('a styled say plugging the presenter its instruction names airs, on one model call', async t => {
  stubModel(t);
  const line = 'Tomorrow at nine, Wren Calloway takes the desk. Set an alarm.';
  replies = [line];
  const res = await post('/dj/say', { text: "Plug Wren Calloway's show tomorrow at nine", mode: 'styled' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.spoken, line);
  assert.deepEqual(spoken, [line]);
  assert.equal(calls, 1, 'the writer did not spend its retry on a name the operator asked for');
  assert.equal(queue.djLog.filter((e: { message?: unknown }) => /naming another presenter/.test(String(e.message))).length, 0);
});

test('the instruction exempts only the words it holds: the surname alone is enough to plug', async t => {
  stubModel(t);
  const line = 'Tomorrow, the Calloway hour is back at nine.';
  replies = [line];
  const res = await post('/dj/say', { text: 'Remind everyone Calloway is on tomorrow at nine', mode: 'styled' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(spoken, [line]);
});

test('a styled say naming an off-air presenter its instruction never named is still a 502', async t => {
  stubModel(t);
  const wrong = 'This is the Day Shift with Wren Calloway, stay close.';
  replies = [wrong, wrong];
  const res = await post('/dj/say', { text: 'Say hello to everyone driving home', mode: 'styled' });
  assert.equal(res.status, 502);
  assert.match(String(res.body.error), /another presenter/);
  assert.deepEqual(spoken, []);
  assert.equal(calls, 2, 'the writer had its one retry');
});
