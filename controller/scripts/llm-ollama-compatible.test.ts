// An openai-compatible leg pointed at Ollama's /v1 endpoint (#2575).
//
// Ollama's OpenAI layer reads one thinking switch, `reasoning_effort` (or
// `reasoning.effort`), and reads `reasoning` first. The local no-think set
// (`chat_template_kwargs`, `reasoning_format`, `thinking`, `reasoning:
// {enabled:false}`) is llama.cpp's and OpenRouter's dialect: Ollama ignores the
// first three, and parses the last as an empty effort, "the model's default".
// So Chain-of-thought Off never stopped a thinking model there, and an
// operator's own `reasoning_effort: "none"` was cancelled by our `reasoning`.
// The rules pinned here:
//   1. on any local leg, an operator's `reasoning_effort` keeps our `thinking`
//      and `reasoning` blocks out of the body (the llama.cpp fields stay);
//   2. a leg on Auto-detect that detected Ollama gets `reasoning_effort:
//      'none'` when thinking is off, and none of the local set;
//   3. only Auto: an explicit Local choice keeps the historical body, and an
//      undetected Auto leg is driven exactly as before;
//   4. resolveCompatibleMode carries the detected server, and it keys the
//      client cache, so a detection landing after the first call is followed;
//   5. a re-check that reaches nothing, or only a proxy's 5xx, keeps the server
//      already detected and is tried again in two minutes; one the server
//      answers replaces it;
//   6. a `done` or `emit` the model wrote as text in Gemma 4's own syntax is the
//      agent's answer, and a discovery call written that way is not;
//   7. a usable `done` in the done-only recovery's reply answers there, with no
//      single-turn call after it, so a deadline that call would have hit
//      never throws it away.
//
// No credentials and no external host.

import assert from 'node:assert/strict';
import { chatCompletionResponse } from './test-utils/llm.js';
import { coldLoadSettings } from './test-utils/settings.js';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-llm-ollama-compatible-'));
process.env.STATE_DIR = stateRoot;

const { openAICompatibleFetch, languageModel, llmCfg } = await import('../src/llm/internal/provider/registry.js');
const { ollamaBehindCompatible } = await import('../src/llm/internal/provider/capabilities.js');
const { detectCompatibleMode, resolveCompatibleMode, clearCompatDetectionCache } = await import('../src/llm/internal/provider/compat-detect.js');
const { djAgent } = await import('../src/llm/internal/strategy/agent.js');
const { recentCalls } = await import('../src/llm/log.js');
const { generateText, tool } = await import('ai');
const { z } = await import('zod');
after(() => clearCompatDetectionCache());

const BASE = 'http://127.0.0.1:9/v1';
const LOCAL_SET = ['chat_template_kwargs', 'reasoning_format', 'thinking', 'reasoning'];

async function bodyVia(cfg: Record<string, unknown>, sent: Record<string, unknown>, forceNoThink = false) {
  let out: any = null;
  const impl = openAICompatibleFetch(cfg, async (_u: any, init: any) => { out = JSON.parse(init.body); return {} as any; }, forceNoThink);
  await impl(`${BASE}/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'gemma4:latest', messages: [], ...sent }) });
  return out;
}

const OLLAMA_AUTO = { provider: 'openai-compatible', compatibleMode: 'local', compatibleModeSetting: 'auto', compatServer: 'ollama', reasoning: false };

test('an operator reasoning_effort keeps our thinking and reasoning blocks out (any local leg)', async () => {
  const cfg = { provider: 'openai-compatible', compatibleMode: 'local', reasoning: false };
  const b = await bodyVia(cfg, { reasoning_effort: 'none' });
  assert.equal(b.reasoning_effort, 'none');
  assert.equal(b.reasoning, undefined, 'reasoning:{enabled:false} would cancel it on Ollama /v1');
  assert.equal(b.thinking, undefined);
  assert.equal(b.chat_template_kwargs.enable_thinking, false, 'the llama.cpp switch is still sent');
  assert.equal(b.reasoning_format, 'deepseek');

  const forced = await bodyVia({ ...cfg, reasoning: true }, { reasoning_effort: 'low' }, true);
  assert.deepEqual([forced.reasoning_effort, forced.reasoning, forced.thinking], ['low', undefined, undefined], 'forced legs too');

  const without = await bodyVia(cfg, {});
  assert.deepEqual(without.reasoning, { enabled: false }, 'no operator effort: the historical set');
  assert.deepEqual(without.thinking, { type: 'disabled' });
});

test('Auto-detected Ollama gets reasoning_effort none in place of the local set', async () => {
  assert.equal(ollamaBehindCompatible(OLLAMA_AUTO), true);
  const off = await bodyVia(OLLAMA_AUTO, {});
  assert.equal(off.reasoning_effort, 'none');
  for (const k of LOCAL_SET) assert.equal(off[k], undefined, k);

  const onFree = await bodyVia({ ...OLLAMA_AUTO, reasoning: true }, {});
  assert.equal(onFree.reasoning_effort, undefined, 'reasoning on: the model default stands');
  for (const k of LOCAL_SET) assert.equal(onFree[k], undefined, k);

  const onForced = await bodyVia({ ...OLLAMA_AUTO, reasoning: true }, {}, true);
  assert.equal(onForced.reasoning_effort, 'none', 'a forced leg is no-think, as on every local server');

  const operator = await bodyVia(OLLAMA_AUTO, { reasoning_effort: 'low' });
  assert.equal(operator.reasoning_effort, 'low', 'the operator\'s own effort is never overwritten');
  const block = await bodyVia(OLLAMA_AUTO, { reasoning: { effort: 'high' } });
  assert.deepEqual([block.reasoning, block.reasoning_effort], [{ effort: 'high' }, undefined], 'nor is an operator reasoning block');
});

test('only Auto: an explicit Local leg and an undetected Auto leg keep the historical body', async () => {
  const explicit = { ...OLLAMA_AUTO, compatibleModeSetting: undefined };
  assert.equal(ollamaBehindCompatible(explicit), false);
  const b = await bodyVia(explicit, {});
  assert.equal(b.reasoning_effort, undefined);
  assert.deepEqual(b.reasoning, { enabled: false });

  for (const server of [undefined, 'llama.cpp', 'lm-studio', 'vllm']) {
    const cfg = { ...OLLAMA_AUTO, compatServer: server };
    assert.equal(ollamaBehindCompatible(cfg), false, String(server));
    assert.deepEqual((await bodyVia(cfg, {})).reasoning, { enabled: false }, String(server));
  }
  assert.equal(ollamaBehindCompatible({ ...OLLAMA_AUTO, provider: 'locca' }), false);
});

function ollamaProbe(url: string) {
  const root = 'http://127.0.0.1:9';
  const routes: Record<string, unknown> = {
    [`${BASE}/models`]: { object: 'list', data: [{ id: 'gemma4:latest', owned_by: 'library' }] },
    [`${root}/api/version`]: { version: '0.40.22' },
  };
  return Promise.resolve(url in routes
    ? new Response(JSON.stringify(routes[url]), { status: 200 })
    : new Response('not found', { status: 404 }));
}

async function captureBody(fn: () => Promise<unknown>) {
  const real = globalThis.fetch;
  let body: any = null;
  globalThis.fetch = (async (_url: unknown, init: { body?: unknown }) => {
    body = JSON.parse(String(init?.body));
    return chatCompletionResponse({ model: body.model, message: { role: 'assistant', content: '7' }, finishReason: 'stop',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }) as typeof fetch;
  try { await fn(); } finally { globalThis.fetch = real; }
  return body;
}

test('end to end: the detected server rides llmCfg and keys the client cache', async () => {
  clearCompatDetectionCache();
  await coldLoadSettings({ llm: { provider: 'openai-compatible', model: 'gemma4:latest', baseUrl: BASE, compatibleMode: 'auto', reasoning: false } });
  const stored = { provider: 'openai-compatible', model: 'gemma4:latest', baseUrl: BASE, compatibleMode: 'auto' };

  // Before any detection: Auto runs as Local with no server named.
  const before = resolveCompatibleMode({ ...stored }) as any;
  assert.equal(before.compatServer, undefined);
  clearCompatDetectionCache(); // drop the background probe the read above started

  const detection = await detectCompatibleMode(stored, { fetcher: ollamaProbe as any });
  assert.deepEqual([detection.mode, detection.server], ['local', 'ollama']);

  const cfg = llmCfg() as any;
  assert.deepEqual([cfg.compatibleMode, cfg.compatibleModeSetting, cfg.compatServer], ['local', 'auto', 'ollama']);
  const undetected = { ...cfg, compatServer: undefined };
  assert.notEqual(languageModel(cfg), languageModel(undetected), 'the detected server keys the client cache');

  const body = await captureBody(() => generateText({ model: languageModel(cfg), prompt: 'Pick a number', maxRetries: 0 }));
  assert.equal(body.reasoning_effort, 'none');
  for (const k of LOCAL_SET) assert.equal(body[k], undefined, k);

  const old = await captureBody(() => generateText({ model: languageModel(undetected), prompt: 'Pick a number', maxRetries: 0 }));
  assert.equal(old.reasoning_effort, undefined, 'undetected: byte-identical to before');
  assert.deepEqual(old.reasoning, { enabled: false });
});

const MINUTE = 60 * 1000;

test('an outage at the re-check keeps the detected server, and it is tried again in two minutes', async (t) => {
  const refused = () => { throw new TypeError('fetch failed'); };
  const badGateway = () => new Response('Bad Gateway', { status: 502 });
  for (const [baseUrl, down] of [
    [BASE, refused], ['https://ollama.example.com/v1', refused],
    [BASE, badGateway], ['https://ollama.example.com/v1', badGateway],
  ] as const) {
    clearCompatDetectionCache();
    let clock = Date.parse('2026-12-23T12:00:00Z');
    let server: 'up' | 'down' | 'other' = 'up';
    let probes = 0;
    t.mock.method(Date, 'now', () => clock);
    t.mock.method(globalThis, 'fetch', (async (url: string) => {
      if (url.endsWith('/api/version')) probes += 1;
      if (server === 'down') return down();
      if (server === 'up' && url.endsWith('/api/version')) return Response.json({ version: '0.40.22' });
      return new Response('not found', { status: 404 });
    }) as typeof fetch);
    const leg = { provider: 'openai-compatible', model: 'gemma4:latest', baseUrl, compatibleMode: 'auto', reasoning: false };
    const settle = () => new Promise(resolve => setTimeout(resolve, 20));
    // One model call's view of the leg, then any probe it started.
    const call = async () => {
      const cfg = resolveCompatibleMode({ ...leg }) as any;
      await settle();
      return [cfg.compatibleMode, cfg.compatServer];
    };

    const first = await detectCompatibleMode(leg);
    assert.equal(first.server, 'ollama', baseUrl);

    clock += 61 * MINUTE;
    server = 'down';
    await call();
    assert.equal(probes, 2, 'the hourly re-check ran');
    assert.deepEqual(await call(), ['local', 'ollama'], `${baseUrl}: the outage did not change what the server is`);
    assert.equal((await bodyVia(resolveCompatibleMode({ ...leg }) as any, {})).reasoning_effort, 'none');

    // A doctor run or a save probes at once, however fresh the answer.
    const forced = await detectCompatibleMode(leg);
    const again = await detectCompatibleMode(leg);
    assert.deepEqual([forced.mode, forced.server, forced.unreachable], ['local', 'ollama', true]);
    assert.match(forced.evidence, /^answers Ollama \/api\/version earlier; not reachable/);
    assert.equal(again.evidence, forced.evidence, 'the note is not repeated');

    const before = probes;
    clock += MINUTE;
    await call();
    assert.equal(probes, before, 'not on every call');
    clock += 2 * MINUTE;
    server = 'up';
    await call();
    assert.equal(probes, before + 1, 'tried again after two minutes');
    const back = await detectCompatibleMode(leg);
    assert.deepEqual([back.server, back.unreachable, back.evidence], ['ollama', undefined, first.evidence]);

    server = 'other';
    assert.notEqual((await detectCompatibleMode(leg)).server, 'ollama', 'a server that answers as something else replaces it');
    t.mock.restoreAll();
  }
  clearCompatDetectionCache();
});

test('a server down at the first look is looked at again in two minutes, whatever its address suggests', async (t) => {
  clearCompatDetectionCache();
  let clock = Date.parse('2026-12-23T12:00:00Z');
  let up = false;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(globalThis, 'fetch', (async (url: string) => {
    if (!up) throw new TypeError('fetch failed');
    return url.endsWith('/api/version') ? Response.json({ version: '0.40.22' }) : new Response('not found', { status: 404 });
  }) as typeof fetch);
  const leg = { provider: 'openai-compatible', model: 'gemma4:latest', baseUrl: 'https://ollama.example.com/v1', compatibleMode: 'auto' };
  assert.equal((await detectCompatibleMode(leg)).mode, 'hosted', 'the address is all there is to go on');
  up = true;
  clock += 3 * MINUTE;
  resolveCompatibleMode({ ...leg });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((resolveCompatibleMode({ ...leg }) as any).compatServer, 'ollama');
  t.mock.restoreAll();
  clearCompatDetectionCache();
});

// gemma4 behind Ollama's /v1 that writes every tool call as text. `calls`
// collects the tools each request offered, in order; `hangEmit` holds the
// single-turn `emit` call open until the agent's deadline aborts it.
interface LeakOpts { calls?: string[]; hangEmit?: boolean; timeoutMs?: number }
async function runLeakingAgent(t: any, doneText: string, emitText = doneText, { calls = [], hangEmit = false, timeoutMs }: LeakOpts = {}) {
  await coldLoadSettings({ llm: { provider: 'openai-compatible', model: 'gemma4:latest', baseUrl: BASE, compatibleMode: 'local', reasoning: false, fallback: { enabled: false } } });
  t.mock.method(globalThis, 'fetch', (async (_url: unknown, init: { body?: unknown; signal?: AbortSignal }) => {
    const names = (JSON.parse(String(init?.body)).tools || []).map((d: any) => d.function?.name);
    calls.push(names.join('+'));
    if (hangEmit && names.includes('emit')) {
      await new Promise((_resolve, reject) => {
        if (init.signal?.aborted) reject(init.signal.reason);
        init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      });
    }
    const content = names.includes('randomSongs') ? 'call:randomSongs{}<tool_call|><|tool_response>'
      : names.includes('emit') ? emitText : doneText;
    return chatCompletionResponse({ model: 'gemma4:latest', message: { role: 'assistant', content }, finishReason: 'stop' });
  }) as typeof fetch);
  try {
    return await djAgent({
      system: 'You are a DJ.',
      messages: [{ role: 'user', content: 'pick a track' }],
      schema: z.object({ id: z.string(), reason: z.string() }),
      tools: { randomSongs: tool({ description: 'random songs', inputSchema: z.object({}), execute: async () => ({ ids: ['tr-123'] }) }) },
      ...(timeoutMs ? { timeoutMs } : {}),
    } as never) as any;
  } finally {
    t.mock.restoreAll();
  }
}

const LEAKED_DONE = 'call:done{id:<|"|>tr-123<|"|>,reason:<|"|>keeps it up<|"|>}<tool_call|>';

test('a done call written as text is the agent\'s answer, read from the recovery reply', async (t) => {
  const calls: string[] = [];
  recentCalls.length = 0;
  const out = await runLeakingAgent(t, LEAKED_DONE, undefined, { calls });
  assert.deepEqual(out.object, { id: 'tr-123', reason: 'keeps it up' });
  assert.deepEqual(calls, ['randomSongs', 'done'], 'the main run and the recovery, no single-turn call after them');
  assert.equal(recentCalls[0]?.via, 'ai-sdk:agent:recovery:text');
});

test('it survives a single-turn call that would have run into the deadline', async (t) => {
  const calls: string[] = [];
  const out = await runLeakingAgent(t, LEAKED_DONE, undefined, { calls, hangEmit: true, timeoutMs: 2000 });
  assert.deepEqual(out.object, { id: 'tr-123', reason: 'keeps it up' });
  assert.ok(!calls.includes('emit'), 'the single-turn call is never made');
});

test('so is the last attempt\'s emit, when the done before it said nothing usable', async (t) => {
  const out = await runLeakingAgent(t, 'Let me think about it.', 'call:emit{id:<|"|>tr-123<|"|>,reason:<|"|>keeps it up<|"|>}<tool_call|>');
  assert.deepEqual(out.object, { id: 'tr-123', reason: 'keeps it up' });
  await assert.rejects(runLeakingAgent(t, 'Let me think about it.', 'call:emit{id:<|"|>tr-123<|"|>}<tool_call|>'), /did not call the done tool/);
});

test('a leaked discovery call, or a done missing a field, still fails the run', async (t) => {
  await assert.rejects(runLeakingAgent(t, 'call:randomSongs{}<tool_call|>'), /did not call the done tool/);
  const calls: string[] = [];
  await assert.rejects(runLeakingAgent(t, 'call:done{id:<|"|>tr-123<|"|>}<tool_call|>', undefined, { calls }), /did not call the done tool/);
  assert.deepEqual(calls, ['randomSongs', 'done', 'emit'], 'a done that fails the check still gets the single-turn call');
});
