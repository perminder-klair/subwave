// The request agent, the default request path, is told an unsigned listener
// gave no name and must never be given one (#2644). It was told only "an
// unnamed listener asks", beside a system prompt that says to greet a
// requester by name and a window holding other listeners' named requests.
// Pinned on the prompts each line-writing call sends:
//  - the run's own per-request line, after every named request in the window;
//  - the corrective re-pick and the exact recording's speech call;
//  - never the shared request system prompt;
//  - and a named request's prompt is unchanged.
// The scripted intro's half is in requester-grounding.test.ts.
// Run: npm test -- request-agent-unnamed
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-request-agent-unnamed-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { requestAgent } = await import('../src/broadcast/dj-agent/agents.js');
const { runRequest } = await import('../src/broadcast/dj-agent.js');
const { requestSystem } = await import('../src/broadcast/dj-agent/schemas.js');
const { UNNAMED_REQUESTER_CLAUSE } = await import('../src/llm/dj.js');

// Another listener's request, earlier in the window, with a name to borrow.
const NAMED_EVENT = 'Listener "Elena" requests: "more of the slow ones"';
const TEXT = 'something to dance to';
const NAMED = 'Platter Pete';
const SONG = { id: 'song-1', title: 'Harbour Lights', artist: 'The Invented Band', duration: 200 };
const ON_AIR = { id: 'song-0', title: 'Low Tide', artist: 'Another Band' };

const realRequestRun = requestAgent.run;
const realFetch = globalThis.fetch;
type Message = { role: string; content: string };
type Body = { messages?: Message[]; tools?: { function: { name: string } }[] };
// The bodies of every model call the request path makes, in order.
const bodies: Body[] = [];
let answer: Record<string, unknown> = {};

before(async () => {
  await settings.load();
  await settings.update({
    llm: {
      pickerAgent: true, requestMatching: 'agentic',
      provider: 'openai-compatible', model: 'fixture-model',
      // An `auto` connection would send its detection probes here first.
      compatibleMode: 'local',
      baseUrl: 'http://127.0.0.1:9/v1', fallback: { enabled: false },
    },
    tts: { enabled: true },
  } as never);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    // The music server (lyrics, song lookups): nothing, and nothing leaves the process.
    if (!url.startsWith('http://127.0.0.1:9/')) return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1' } });
    const body = JSON.parse(String(init?.body ?? '{}')) as Body;
    bodies.push(body);
    const tools = Array.isArray(body.tools) ? body.tools : [];
    return chatCompletionResponse({
      message: tools.length
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: tools[0].function.name, arguments: JSON.stringify(answer) } }] }
        : { role: 'assistant', content: JSON.stringify(answer) },
    });
  }) as typeof fetch;
});

beforeEach(() => {
  requestAgent.run = realRequestRun;
  bodies.length = 0;
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.current = null;
  queue.history = [];
  queue.djLog = [];
  session.start({
    at: new Date().toISOString(), time: { period: 'evening', vibe: 'steady', mood: 'calm' },
    weather: null, festival: null, dominantMood: 'calm',
    activeShow: { id: 's_request', name: 'Request Radio', topic: 'listener requests' },
  } as never);
  session.appendTurn({ role: 'event', kind: 'request', text: NAMED_EVENT });
});

after(async () => {
  requestAgent.run = realRequestRun;
  globalThis.fetch = realFetch;
  queue.senderBusy = false;
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  await removeTempDir(stateRoot);
});

const textOf = (messages: Message[], role: string) => messages
  .filter((m) => m.role === role).map((m) => String(m.content)).join('\n');

// The window and per-request line the agent run is handed. It answers as chat,
// which ends the request there: only the prompt is under test.
async function agentMessages(requester: string) {
  let messages: Message[] = [];
  requestAgent.run = (async (args: { messages: Message[] }) => {
    messages = args.messages;
    return { object: { kind: 'chat', id: null, ack: 'Good to have you here.', intro: '' }, steps: 1, toolCalls: [], extras: { seen: new Map() } };
  }) as unknown as typeof requestAgent.run;
  await runRequest(queue, { requester, text: TEXT });
  return messages;
}

// The one model call whose prompt contains `marker`.
async function promptFor(requester: string, run: unknown, marker: string) {
  bodies.length = 0;
  queue.upcoming = [];
  requestAgent.run = (async () => run) as unknown as typeof requestAgent.run;
  answer = { kind: 'track', id: SONG.id, ack: 'Here you go.', intro: 'Harbour Lights, for you.' };
  await runRequest(queue, { requester, text: TEXT });
  const calls = bodies.filter((b) => textOf(b.messages ?? [], 'user').includes(marker));
  assert.equal(calls.length, 1, `one call carries ${JSON.stringify(marker)}`);
  const messages = calls[0].messages ?? [];
  return { user: textOf(messages, 'user'), system: textOf(messages, 'system') };
}

// The agent answered an id it never saw, so the run re-picks from its own candidates.
const REPICK_RUN = { object: { kind: 'track', id: 'nowhere', ack: 'Got it.', intro: '' }, steps: 1, toolCalls: [], extras: { seen: new Map([[SONG.id, SONG]]) } };
const REPICK_MARKER = 'Choose the best candidate id from the list for this request';
// searchLibrary found the exact recording asked for, and the run wrote no lines for it.
const EXACT_RUN = {
  object: { kind: 'track', id: SONG.id, ack: '', intro: '' }, steps: 1,
  toolCalls: [{ name: 'searchLibrary', result: { tracks: [SONG], exactRequest: { id: SONG.id } } }],
  extras: { seen: new Map([[SONG.id, SONG]]) },
};
const EXACT_MARKER = 'already chosen and will play';

test('an unsigned request line says not to invent a name, after the named requests in the window', async () => {
  for (const requester of ['anon', '']) {
    const messages = await agentMessages(requester);
    const all = messages.map((m) => String(m.content)).join('\n');
    const line = String(messages[messages.length - 1].content).split('\n').pop()!;
    assert.ok(all.includes(NAMED_EVENT), 'the window carries another listener\'s named request');
    assert.equal(line, `The request to resolve now — an unnamed listener asks: "${TEXT}". ${UNNAMED_REQUESTER_CLAUSE}`, JSON.stringify(requester));
    assert.ok(all.lastIndexOf(NAMED_EVENT) < all.indexOf(UNNAMED_REQUESTER_CLAUSE), 'the rule comes after it');
  }
});

test('with a track on air, the rule closes the per-request line', async () => {
  queue.current = { track: ON_AIR } as never;
  const line = String((await agentMessages('anon')).at(-1)?.content).split('\n').pop();
  assert.equal(line, `The request to resolve now — an unnamed listener asks: "${TEXT}"`
    + ` (currently playing "${ON_AIR.title}" by ${ON_AIR.artist} [id: ${ON_AIR.id}]). ${UNNAMED_REQUESTER_CLAUSE}`);
});

test('a named request line is unchanged', async () => {
  const line = String((await agentMessages(NAMED)).at(-1)?.content).split('\n').pop();
  assert.equal(line, `The request to resolve now — listener "${NAMED}" asks: "${TEXT}"`);
  queue.current = { track: ON_AIR } as never;
  const playing = String((await agentMessages(NAMED)).at(-1)?.content).split('\n').pop();
  assert.equal(playing, `The request to resolve now — listener "${NAMED}" asks: "${TEXT}"`
    + ` (currently playing "${ON_AIR.title}" by ${ON_AIR.artist} [id: ${ON_AIR.id}])`);
});

test('the corrective re-pick of an unsigned request says not to invent a name', async () => {
  const { user, system } = await promptFor('anon', REPICK_RUN, REPICK_MARKER);
  assert.ok(user.includes(`An unnamed listener asked: "${TEXT}". ${UNNAMED_REQUESTER_CLAUSE} The id you returned (nowhere)`));
  assert.equal(system.includes(UNNAMED_REQUESTER_CLAUSE), false, 'never in the system prompt');
});

test('the exact recording\'s speech call for an unsigned request says not to invent a name', async () => {
  const { user, system } = await promptFor('anon', EXACT_RUN, EXACT_MARKER);
  assert.ok(user.includes(`An unnamed listener asked: "${TEXT}". ${UNNAMED_REQUESTER_CLAUSE}`));
  assert.equal(system.includes(UNNAMED_REQUESTER_CLAUSE), false, 'never in the system prompt');
});

test('a named request\'s re-pick and exact-recording prompts are unchanged', async () => {
  const repick = await promptFor(NAMED, REPICK_RUN, REPICK_MARKER);
  assert.ok(repick.user.includes(`Listener "${NAMED}" asked: "${TEXT}". The id you returned (nowhere)`));
  assert.equal(repick.user.includes(UNNAMED_REQUESTER_CLAUSE), false);
  const unsigned = await promptFor('anon', REPICK_RUN, REPICK_MARKER);
  assert.equal(
    unsigned.user.replace(`An unnamed listener asked: "${TEXT}". ${UNNAMED_REQUESTER_CLAUSE}`, `Listener "${NAMED}" asked: "${TEXT}".`),
    repick.user,
    'the re-pick differs only in who asked',
  );

  const exact = await promptFor(NAMED, EXACT_RUN, EXACT_MARKER);
  assert.ok(exact.user.includes(`Listener "${NAMED}" asked: "${TEXT}".`));
  assert.equal(exact.user.includes(UNNAMED_REQUESTER_CLAUSE), false);
  const exactUnsigned = await promptFor('anon', EXACT_RUN, EXACT_MARKER);
  assert.equal(
    exactUnsigned.user.replace(`An unnamed listener asked: "${TEXT}". ${UNNAMED_REQUESTER_CLAUSE}`, `Listener "${NAMED}" asked: "${TEXT}".`),
    exact.user,
    'the speech call differs only in who asked',
  );
});

test('the shared request system prompt carries no unnamed rule', () => {
  assert.equal(requestSystem().includes(UNNAMED_REQUESTER_CLAUSE), false);
});
