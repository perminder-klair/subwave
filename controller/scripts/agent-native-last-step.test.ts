// #2795: the native pass's step cap is every discovery step plus one to answer,
// but nothing kept that last step for the answer. A model that searched there
// ended the run with no object, and the done-tool rescue committed from the
// same results with one more call: on a hosted Claude, 37% of agentic picks,
// at about 4 s and 16,000 input tokens each. An agent that opts in
// (answerOnLastStep) now sends its last step tool_choice 'none' with the tools
// still declared, on a leg whose SDK mapping keeps them (capabilities.ts
// noneKeepsTools). Everything an unusable answer did before, it still does.
// Closing it costs that round's search, which the rescue commits from, so the
// agents on a 2-step cap (the autonomous director, the co-hosted skill) keep
// it open: their step 1 is a real second fetch.
//
// The model is a fetch mock answering by what each request asks for, so the
// tests read the tool_choice each step was really sent.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-native-last-step-'));
process.env.STATE_DIR = stateRoot;
process.env.ADMIN_USER = 'last-step-test';
process.env.ADMIN_PASS = 'last-step-test';

const { setCache } = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { djAgent } = await import('../src/llm/internal/strategy/agent.js');
const { nativeLastStepToolChoice } = await import('../src/llm/internal/provider/capabilities.js');
const { defineAgent } = await import('../src/llm/agent.js');
const { recentCalls } = await import('../src/llm/log.js');
const { pickerAgent, requestAgent } = await import('../src/broadcast/dj-agent/agents.js');
const { directorAgent, forcedDirectorAgent } = await import('../src/skills/_agent.js');
const { runCohostedCapability } = await import('../src/skills/cohosted.js');
const { claudeModelId } = await import('../src/schemas/reasoning.js');
const { primaryLeg, fallbackLeg } = await import('../src/llm/internal/provider/legs.js');
const { resetFailoverStickyForTest } = await import('../src/llm/internal/core/failover.js');
const { tool } = await import('ai');
const { z } = await import('zod');

const schema = z.object({ id: z.string() });
const PROMPT_TOKENS = 10;

// A hosted Claude behind an OpenAI-compatible proxy, the issue's setup: three
// discovery steps, so a pick's native cap is 4. Step 0 is 'auto' there
// (nativeFirstStepToolChoice), and so is every open step.
const HOSTED = { provider: 'openai-compatible', model: 'claude-sonnet-5-5', baseUrl: 'http://proxy.invalid/v1', apiKey: 'test', compatibleMode: 'hosted' };
// A fixed-endpoint gateway with a non-Claude id: step 0 is forced ('required').
const REQUESTY = { provider: 'requesty', model: 'mistral/mistral-large', apiKey: 'test' };

async function useLeg(llm: Record<string, unknown>) {
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: { ...llm, fallback: { enabled: false } } }));
  setCache(null);
  await settings.load();
}

interface Call { body: any; names: string[]; choice: unknown; status?: number }
type Handler = (call: Call, calls: Call[]) => Response;

const json = (body: any, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function reply(body: any, message: any) {
  return json({
    id: 'x', object: 'chat.completion', created: 1, model: body.model,
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: PROMPT_TOKENS, completion_tokens: 5, total_tokens: PROMPT_TOKENS + 5 },
  });
}
let callSeq = 0;
const search = (body: any) => reply(body, { role: 'assistant', content: null, tool_calls: [{ id: `s${++callSeq}`, type: 'function', function: { name: 'searchLibrary', arguments: '{"query":"q"}' } }] });
const answer = (body: any, text = '{"id":"t1"}') => reply(body, { role: 'assistant', content: text });
const done = (body: any) => reply(body, { role: 'assistant', content: null, tool_calls: [{ id: `d${++callSeq}`, type: 'function', function: { name: 'done', arguments: '{"id":"t1"}' } }] });
const isDoneRun = (c: Call) => c.names.includes('done');

// Searches whenever it may: the issue's live signature.
const searchesUntilClosed: Handler = ({ body, choice, names }) =>
  names.includes('done') ? done(body) : choice === 'none' ? answer(body) : search(body);

const tools = () => ({
  searchLibrary: tool({ description: 'search the library', inputSchema: z.object({ query: z.string() }), execute: async () => [{ id: 't1', title: 'One' }] }),
});

async function run(t: any, llm: Record<string, unknown>, handler: Handler, opts: Record<string, unknown> = {}) {
  await useLeg(llm);
  const calls: Call[] = [];
  const lines: string[] = [];
  const fetchMock = t.mock.method(globalThis, 'fetch', (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const call: Call = { body, names: (body.tools || []).map((x: any) => x.function?.name ?? x.name), choice: body.tool_choice };
    calls.push(call);
    const res = handler(call, calls);
    call.status = res.status;
    return res;
  }) as typeof fetch);
  const logMock = t.mock.method(console, 'log', (...a: unknown[]) => { lines.push(a.join(' ')); });
  let out: any;
  let error: any;
  try {
    out = await djAgent({
      system: 'Pick.', messages: [{ role: 'user', content: 'Pick the next track.' }], schema, tools: tools(),
      maxSteps: 2, kind: 'djAgentPick', providerDiscoveryBudget: true, answerOnLastStep: true,
      validate: (o: any) => o?.id === 't1',
      ...opts,
    } as never);
  } catch (e) {
    error = e;
  } finally {
    logMock.mock.restore();
    fetchMock.mock.restore();
  }
  return { out, error, calls, lines, record: recentCalls[0], native: calls.filter((c) => !isDoneRun(c)) };
}

const toolMessages = (c: Call) => c.body.messages.filter((m: any) => m.role === 'tool').length;

test('a model that searches on every step answers on the closed last step, natively', async (t) => {
  const { out, calls, record } = await run(t, HOSTED, searchesUntilClosed);
  assert.equal(out.object.id, 't1');
  assert.deepEqual(calls.map((c) => c.choice), ['auto', 'auto', 'auto', 'none'], 'only the cap\'s last step is closed');
  assert.ok(calls.every((c) => c.names.join() === 'searchLibrary'), 'every step declares the same tools, the closed one too');
  assert.ok(!calls.some(isDoneRun), 'no done-tool rescue');
  assert.equal(record.via, 'ai-sdk:agent:native');
  assert.equal(record.usage.input, 4 * PROMPT_TOKENS, 'every native call is billed');
});

test('the closed step is the last of the real cap, and step 0 still forces discovery', async (t) => {
  // A pick: maxSteps 2 is only a floor; the cap is discovery + 1 = 4.
  const pick = await run(t, HOSTED, searchesUntilClosed);
  assert.deepEqual(pick.calls.map((c) => c.choice), ['auto', 'auto', 'auto', 'none']);
  // One discovery step (no provider budget), asked to close: step 0 searches
  // and step 1 answers.
  const oneStep = await run(t, HOSTED, searchesUntilClosed, { providerDiscoveryBudget: false });
  assert.deepEqual(oneStep.calls.map((c) => c.choice), ['auto', 'none']);
  assert.equal(oneStep.out.object.id, 't1');
  // A forced segment run passes no maxSteps: djAgent's default 8 is the cap.
  const forced = await run(t, HOSTED, searchesUntilClosed, { providerDiscoveryBudget: false, maxSteps: undefined });
  assert.deepEqual(forced.calls.map((c) => c.choice), [...Array(7).fill('auto'), 'none']);
  // A leg that forces step 0 still does, and still closes only the last.
  const forcedFirst = await run(t, REQUESTY, searchesUntilClosed);
  assert.deepEqual(forcedFirst.calls.map((c) => c.choice), ['required', 'auto', 'auto', 'none']);
  assert.equal(forcedFirst.record.via, 'ai-sdk:agent:native');
});

test('an early answer is untouched, and one made on the closed step still lands natively', async (t) => {
  // Searches twice, then answers on step 2 of 4: nothing is closed yet.
  const answersOnThirdCall: Handler = ({ body }, calls) => (calls.length >= 3 ? answer(body) : search(body));
  const early = await run(t, HOSTED, answersOnThirdCall);
  assert.deepEqual(early.calls.map((c) => c.choice), ['auto', 'auto', 'auto']);
  assert.equal(early.record.via, 'ai-sdk:agent:native');
  // The same model on a 3-step cap answers on the step that is now last.
  const onLast = await run(t, { ...HOSTED, discoverySteps: 2 }, answersOnThirdCall);
  assert.deepEqual(onLast.calls.map((c) => c.choice), ['auto', 'auto', 'none']);
  assert.equal(onLast.out.object.id, 't1');
  assert.equal(onLast.record.via, 'ai-sdk:agent:native');
});

test('a model that calls a tool through tool_choice none falls back to done-tool with the whole trail', async (t) => {
  const ignoresNone: Handler = ({ body, names }) => (names.includes('done') ? done(body) : search(body));
  const { out, calls, lines, record } = await run(t, HOSTED, ignoresNone);
  assert.equal(calls[3].choice, 'none', 'the last native step was closed');
  assert.equal(calls.length, 5);
  const rescue = calls[4];
  assert.deepEqual(rescue.names, ['done'], 'four searches spent the budget, so the rescue commits at once');
  assert.equal(toolMessages(rescue), 4, 'the search the closed step made is carried too');
  assert.equal(out.object.id, 't1');
  assert.equal(record.via, 'ai-sdk:agent');
  assert.equal(record.usage.input, 5 * PROMPT_TOKENS);
  assert.ok(lines.some((l) => l.includes('hit the 4-step cap still calling tools (its last step was sent tool_choice none)')), lines.join('\n'));
});

test('prose or an empty reply on the closed step reaches the done-tool rescue with the trail, as before', async (t) => {
  for (const text of ['Here is my pick: the first one.', '']) {
    const talks: Handler = ({ body, choice, names }) =>
      names.includes('done') ? done(body) : choice === 'none' ? answer(body, text) : search(body);
    const { out, calls, lines, record } = await run(t, HOSTED, talks);
    assert.equal(calls[3].choice, 'none');
    assert.equal(calls.length, 5, `${JSON.stringify(text)}: one rescue call`);
    const rescue = calls[4];
    assert.deepEqual(rescue.names, ['done']);
    assert.equal(toolMessages(rescue), 3, 'the three discovery exchanges are carried');
    if (text) assert.ok(!JSON.stringify(rescue.body.messages).includes(text), 'the unusable answer stays out');
    assert.equal(out.object.id, 't1');
    assert.equal(record.via, 'ai-sdk:agent');
    assert.ok(lines.some((l) => l.includes('native output failed') && l.includes('could not parse')), lines.join('\n'));
  }
});

test('a provider that refuses tool_choice none costs the same rescue, and is not asked again', async (t) => {
  const refusesNone: Handler = ({ body, choice, names }) => {
    if (names.includes('done')) return done(body);
    if (choice === 'none') return json({ error: { message: "Invalid value for 'tool_choice': 'none' is not supported", type: 'invalid_request_error' } }, 400);
    return search(body);
  };
  const { out, calls, record } = await run(t, HOSTED, refusesNone);
  assert.deepEqual(calls.map((c) => c.status), [200, 200, 200, 400, 200], 'one refusal, never retried');
  assert.equal(calls.filter((c) => c.choice === 'none').length, 1);
  assert.equal(toolMessages(calls[4]), 3);
  assert.equal(out.object.id, 't1');
  assert.equal(record.via, 'ai-sdk:agent');
});

test('which legs close the last step: only where tool_choice none keeps the tools', () => {
  const table: Array<[Record<string, unknown>, 'none' | undefined]> = [
    [{ provider: 'openai', model: 'gpt-5.1' }, 'none'],
    [{ provider: 'google', model: 'gemini-2.5-flash' }, 'none'],
    [{ provider: 'deepseek', model: 'deepseek-chat' }, 'none'],
    [HOSTED, 'none'],
    [{ ...HOSTED, model: 'mistral-large-latest' }, 'none'],
    [{ provider: 'openrouter', model: 'google/gemma-4-31b-it' }, 'none'],
    [{ provider: 'gateway', model: 'openai/gpt-5' }, 'none'],
    [REQUESTY, 'none'],
    [{ provider: 'cheaperinference', model: 'deepseek-v4.1-flash' }, 'none'],
    // @ai-sdk/anthropic sends 'none' as no tools at all.
    [{ provider: 'anthropic', model: 'claude-sonnet-4-6' }, undefined],
    // A Claude id behind a server we cannot read keeps the open step.
    [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-4.5' }, undefined],
    [{ provider: 'gateway', model: 'anthropic/claude-sonnet-4.5' }, undefined],
    [{ provider: 'requesty', model: 'anthropic/claude-sonnet-4-5' }, undefined],
    [{ provider: 'cheaperinference', model: 'claude-sonnet-5-5' }, undefined],
    // Bedrock's spelling of a Claude id, with and without a region prefix.
    [{ provider: 'requesty', model: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0' }, undefined],
    [{ provider: 'gateway', model: 'anthropic.claude-3-5-haiku-20241022-v1:0' }, undefined],
    [{ provider: 'gateway', model: 'bedrock/eu.anthropic.claude-opus-4-1-20250805-v1:0' }, undefined],
    [{ provider: 'openrouter', model: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0' }, undefined],
    [{ provider: 'cheaperinference', model: 'anthropic.claude-sonnet-4-5-20250929-v1:0' }, undefined],
    [{ provider: 'gateway', model: 'amazon.nova-pro-v1:0' }, 'none'],
    // The done-tool providers never run a native pass.
    [{ provider: 'ollama', model: 'qwen3:8b' }, undefined],
    [{ provider: 'openai-compatible', compatibleMode: 'local', model: 'qwen3' }, undefined],
    [{ provider: 'locca', model: 'qwen3' }, undefined],
    [{ provider: 'no-such-provider', model: 'x' }, undefined],
  ];
  for (const [cfg, want] of table) assert.equal(nativeLastStepToolChoice(cfg), want, JSON.stringify(cfg));
  // The Bedrock spelling is this rule's alone: claudeModelId, which picks
  // reasoning levels elsewhere, means what it meant.
  assert.equal(claudeModelId('us.anthropic.claude-sonnet-4-5-20250929-v1:0'), false);
  assert.equal(claudeModelId('anthropic/claude-sonnet-4.5'), true);
});

test('a native Anthropic leg keeps its last step open, with its tools', async (t) => {
  // Guard, not a regression test: this leg behaves as it did before #2795.
  await useLeg({ provider: 'anthropic', model: 'claude-sonnet-4-6' });
  const keyBefore = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test';
  t.after(() => { if (keyBefore === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = keyBefore; });
  const bodies: any[] = [];
  const message = (content: any[]) => json({
    id: 'msg', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content,
    stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: PROMPT_TOKENS, output_tokens: 5 },
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    const names = (body.tools || []).map((x: any) => x.name);
    return names.includes('done')
      ? message([{ type: 'tool_use', id: `d${++callSeq}`, name: 'done', input: { id: 't1' } }])
      : message([{ type: 'tool_use', id: `s${++callSeq}`, name: 'searchLibrary', input: { query: 'q' } }]);
  }) as typeof fetch);
  const logMock = t.mock.method(console, 'log', () => {});
  try {
    const out: any = await djAgent({
      system: 'Pick.', messages: [{ role: 'user', content: 'Pick the next track.' }], schema, tools: tools(),
      maxSteps: 2, kind: 'djAgentPick', providerDiscoveryBudget: true, answerOnLastStep: true,
    } as never);
    assert.equal(out.object.id, 't1');
  } finally {
    logMock.mock.restore();
    fetchMock.mock.restore();
  }
  const native = bodies.filter((b) => !(b.tools || []).some((x: any) => x.name === 'done'));
  assert.equal(native.length, 4);
  assert.ok(native.every((b) => b.tools?.some((x: any) => x.name === 'searchLibrary')), 'tools sent on every native step');
  assert.ok(native.every((b) => b.tool_choice?.type !== 'none'));
});

test('the picker and the forced director close their last step; the request agent and the 2-step agents keep theirs', async (t) => {
  assert.equal(pickerAgent.answerOnLastStep, true);
  assert.equal(forcedDirectorAgent.answerOnLastStep, true, 'cap 8: seven tool rounds stay open');
  assert.equal(requestAgent.answerOnLastStep, false, 'a last search may be the one that finds a named song');
  assert.equal(directorAgent.answerOnLastStep, false, 'cap 2: step 1 is its only second fetch');
  // The flag travels from the definition to djAgent: an agent defined like the
  // request agent leaves the step open and pays the rescue, as before.
  const asRequest = defineAgent({ kind: 'djAgentRequest', schema, maxSteps: 2, providerDiscoveryBudget: true, answerOnLastStep: requestAgent.answerOnLastStep, buildSystem: () => 'Resolve.', buildTools: () => ({ tools: tools() }) });
  const asPick = defineAgent({ kind: 'djAgentPick', schema, maxSteps: 2, providerDiscoveryBudget: true, answerOnLastStep: pickerAgent.answerOnLastStep, buildSystem: () => 'Pick.', buildTools: () => ({ tools: tools() }) });
  for (const [agent, want] of [[asRequest, ['auto', 'auto', 'auto', 'auto']], [asPick, ['auto', 'auto', 'auto', 'none']]] as const) {
    await useLeg(HOSTED);
    const calls: Call[] = [];
    const fetchMock = t.mock.method(globalThis, 'fetch', (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const call: Call = { body, names: (body.tools || []).map((x: any) => x.function?.name), choice: body.tool_choice };
      calls.push(call);
      return searchesUntilClosed(call, calls);
    }) as typeof fetch);
    const logMock = t.mock.method(console, 'log', () => {});
    try {
      const out = await agent.run({ messages: [{ role: 'user', content: 'Go.' }] } as never);
      assert.equal(out.object.id, 't1');
    } finally {
      logMock.mock.restore();
      fetchMock.mock.restore();
    }
    assert.deepEqual(calls.filter((c) => !isDoneRun(c)).map((c) => c.choice), want, agent.kind);
  }
  // The co-hosted skill calls djAgent itself and keeps the step open there.
  let seen: Record<string, unknown> = {};
  await useLeg(HOSTED);
  await runCohostedCapability({
    capability: { kind: 'news', skill: 'news', toolName: 'getNews', toolDesc: 'news', toolFn: async () => ({ items: [] }), config: {} },
    host: { id: 'h', name: 'Host' } as never, guests: [{ id: 'g', name: 'Guest' } as never],
    context: {}, situation: 'Talk.', segmentState: {},
    runAgent: async (args) => { seen = args; return { object: { air: false, reason: 'test' } }; },
  }).catch(() => {});
  assert.equal(seen.answerOnLastStep, false);
});

// --- The 2-step agents: step 1 is a real second fetch -------------------------

// A chat endpoint for the skill agents: `answer` reads the request it answers,
// `openStep` says what an open step calls.
function skillModel(t: any, answer: (body: any) => unknown, openStep: (body: any) => Response) {
  const calls: Call[] = [];
  t.mock.method(globalThis, 'fetch', (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const call: Call = { body, names: (body.tools || []).map((x: any) => x.function?.name), choice: body.tool_choice };
    calls.push(call);
    if (call.names.includes('done')) return reply(body, { role: 'assistant', content: null, tool_calls: [{ id: `d${++callSeq}`, type: 'function', function: { name: 'done', arguments: JSON.stringify(answer(body)) } }] });
    if (call.choice === 'none') return reply(body, { role: 'assistant', content: JSON.stringify(answer(body)) });
    return openStep(body);
  }) as typeof fetch);
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  return calls;
}
const callTool = (body: any, name: string, args: unknown) => reply(body, { role: 'assistant', content: null, tool_calls: [{ id: `c${++callSeq}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const sawHeadline = (body: any) => JSON.stringify(body.messages).includes('HEADLINE');
const toolTurns = (body: any) => body.messages.filter((m: any) => m.role === 'tool').length;

for (const [legName, leg] of [['hosted Claude proxy', HOSTED], ['Requesty', REQUESTY]] as const) {
  test(`a co-hosted news run whose first fetch is unavailable retries on step 1 and airs (${legName})`, async (t) => {
    await useLeg(leg);
    let fetches = 0;
    const calls = skillModel(t,
      (body) => (sawHeadline(body)
        ? { reason: 'fresh', air: true, lines: [{ speaker: 'h', text: 'HEADLINE, take one.' }, { speaker: 'g', text: 'HEADLINE, take two.' }] }
        : { reason: 'nothing usable', air: false, lines: [] }),
      // Step 0 asks for one topic; an open step 1 asks again for another.
      (body) => callTool(body, 'getNews', { topic: toolTurns(body) ? 'music' : 'world' }));
    const result: any = await runCohostedCapability({
      capability: {
        kind: 'news', skill: 'news', toolName: 'getNews', toolDesc: 'news headlines', toolInputs: { topic: 'topic' }, config: {},
        toolFn: async () => (++fetches === 1 ? { available: false, reason: 'no fresh headlines for that topic' } : { headlines: ['HEADLINE: a real story'] }),
      },
      host: { id: 'h', name: 'Host' } as never, guests: [{ id: 'g', name: 'Guest' } as never],
      context: {}, situation: 'Talk about the news.', segmentState: {},
    } as never);
    assert.equal(fetches, 2, 'the second fetch ran');
    assert.ok(!calls.some((c) => c.choice === 'none'), 'step 1 stayed open');
    assert.equal(result.aired, true, result.reason);
    assert.equal(result.lines.length, 2);
  });

  test(`an autonomous director that reads the weather, then fetches news on step 1, commits the news (${legName})`, async (t) => {
    await useLeg(leg);
    const calls = skillModel(t,
      (body) => (sawHeadline(body)
        ? { reason: 'news is fresh', air: true, segment: { kind: 'news', text: 'HEADLINE, in a line.', sfx: null } }
        : { reason: 'weather unchanged', air: false, segment: { kind: '', text: '', sfx: null } }),
      (body) => callTool(body, toolTurns(body) ? 'getNews' : 'getWeather', {}));
    const caps = [
      { kind: 'weather', skill: 'weather', desc: 'the weather', toolName: 'getWeather', toolDesc: 'weather now', config: {}, toolFn: async () => ({ available: false, reason: 'unchanged since the last report' }) },
      { kind: 'news', skill: 'news', desc: 'the news', toolName: 'getNews', toolDesc: 'news headlines', config: {}, toolFn: async () => ({ headlines: ['HEADLINE: a real story'] }) },
    ];
    const out: any = await directorAgent.run({
      messages: [{ role: 'user', content: 'Tick.' }],
      persona: { id: 'h', name: 'Host' }, caps, freq: 'normal', sfxCatalog: [], ctx: {}, segmentState: {}, onData: () => {},
    } as never);
    assert.ok(!calls.some((c) => c.choice === 'none'), 'step 1 stayed open');
    assert.ok(calls.some((c) => JSON.stringify(c.body.messages).includes('HEADLINE')), 'the news fetch ran');
    assert.equal(out.object.air, true, out.object.reason);
    assert.equal(out.object.segment.kind, 'news');
  });
}

// --- Failover: each leg decides from its own settings --------------------------

test('after a failover the backup decides for itself whether its last step is closed', async (t) => {
  const retired = () => Object.assign(new Error('model last-step-primary has been retired'), { statusCode: 503, data: { error: { code: 'model_terminated' } } });
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const toolCall = (toolName: string, input: string) => ({ content: [{ type: 'tool-call', toolCallId: `f${++callSeq}`, toolName, input }], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] });
  const text = (value: string) => ({ content: [{ type: 'text', text: value }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] });
  // OpenAI keeps its tools for 'none'; native Anthropic drops them, so it never gets one.
  const OPENAI = { provider: 'openai', model: 'gpt-5.1' };
  const ANTHROPIC = { provider: 'anthropic', model: 'claude-sonnet-4-6' };
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.after(() => resetFailoverStickyForTest());
  for (const [primary, backup, want] of [
    [OPENAI, ANTHROPIC, { primary: 'none', backup: 'auto' }],
    [ANTHROPIC, OPENAI, { primary: 'auto', backup: 'none' }],
  ] as const) {
    const defaults = settings.getDefaults();
    setCache({ ...defaults, llm: { ...defaults.llm, ...primary, fallback: { ...defaults.llm.fallback, enabled: true, ...backup } } });
    resetFailoverStickyForTest();
    const legs = { primary: primaryLeg(), backup: fallbackLeg()! };
    const native: Record<'primary' | 'backup', string[]> = { primary: [], backup: [] };
    const mocks: Array<{ mock: { restore(): void } }> = [];
    for (const side of ['primary', 'backup'] as const) {
      for (const model of new Set([legs[side].model, legs[side].noThinkModel].filter(Boolean))) {
        mocks.push(t.mock.method(model as any, 'doGenerate', async (options: any) => {
          const names = (options.tools || []).map((x: any) => x.name);
          if (names.includes('done')) return toolCall('done', '{"id":"t1"}');
          const choice = options.toolChoice?.type ?? 'auto';
          native[side].push(choice);
          // The primary reaches its last native step, then its model is retired.
          if (side === 'primary' && native.primary.length === 4) throw retired();
          return choice === 'none' ? text('{"id":"t1"}') : toolCall('searchLibrary', '{"query":"q"}');
        }));
      }
    }
    try {
      const out: any = await djAgent({
        system: 'Pick.', messages: [{ role: 'user', content: 'Pick the next track.' }], schema, tools: tools(),
        maxSteps: 2, kind: 'djAgentPick', providerDiscoveryBudget: true, answerOnLastStep: true,
        validate: (o: any) => o?.id === 't1',
      } as never);
      assert.equal(out.object.id, 't1');
    } finally {
      for (const m of mocks) m.mock.restore();
    }
    const label = `${primary.provider} → ${backup.provider}`;
    assert.equal(native.primary.length, 4, label);
    assert.equal(native.primary[3], want.primary, `${label}: the primary's own last step`);
    assert.equal(native.backup[3], want.backup, `${label}: the backup's own last step`);
  }
});
