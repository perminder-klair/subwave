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
//      client cache, so a detection landing after the first call is followed.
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
const { generateText } = await import('ai');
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
