// Cache-hit and reasoning token counts on every LLM record.
//
// The `llm` event logged input/output/total only, so neither the share of the
// prompt a provider served from its cache nor the thinking tokens a call spent
// were known. Each provider reports them in its own usage shape, and the AI
// SDK's normalised fields zero-fill what a provider never sent, so the counts
// are read off the provider's raw usage block and stay ABSENT, never 0, when
// unreported (an Ollama or llama.cpp server).
//
// Run: npm test -- llm-usage-details

import assert from 'node:assert/strict';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, type TestContext } from 'node:test';
import { z } from 'zod';
import type { MockLanguageModelV3 } from 'ai/test';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-llm-usage-details-'));
process.env.STATE_DIR = stateRoot;
after(async () => { await removeTempDir(stateRoot); });

const { usageDetailsOf, usageOf, createUsageMeter, failureDiagnostics } = await import('../src/llm/internal/core/pure.js');
const store = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { primaryLeg, fallbackLeg } = await import('../src/llm/internal/provider/legs.js');
const { djObject } = await import('../src/llm/sdk.js');
const { recentCalls } = await import('../src/llm/log.js');
const { resetFailoverStickyForTest } = await import('../src/llm/internal/core/failover.js');

// The v7 per-call usage the SDK hands over: normalised fields (zero-filled the
// way the OpenAI-compatible and DeepSeek converters do) plus the raw block.
const sdkUsage = (input: number, output: number, raw: unknown) => ({
  inputTokens: input,
  inputTokenDetails: { noCacheTokens: input, cacheReadTokens: 0, cacheWriteTokens: 0 },
  outputTokens: output,
  outputTokenDetails: { textTokens: output, reasoningTokens: 0 },
  totalTokens: input + output,
  raw,
});

const deepseekRaw = {
  prompt_tokens: 19_892, completion_tokens: 167, total_tokens: 20_059,
  prompt_cache_hit_tokens: 12_800, prompt_cache_miss_tokens: 7_092,
  completion_tokens_details: { reasoning_tokens: 0 },
};

test('DeepSeek: cache hits and (reported zero) reasoning tokens', () => {
  assert.deepEqual(usageDetailsOf(sdkUsage(19_892, 167, deepseekRaw)), { cachedInput: 12_800, reasoning: 0 });
});

test('OpenAI-compatible (vLLM, llama.cpp with a prompt cache, OpenRouter): prompt_tokens_details / completion_tokens_details', () => {
  const raw = {
    prompt_tokens: 8_100, completion_tokens: 300,
    prompt_tokens_details: { cached_tokens: 6_144 },
    completion_tokens_details: { reasoning_tokens: 212 },
  };
  assert.deepEqual(usageDetailsOf(sdkUsage(8_100, 300, raw)), { cachedInput: 6_144, reasoning: 212 });
  // The responses API names them input_/output_tokens_details.
  const responses = { input_tokens: 900, output_tokens: 80, input_tokens_details: { cached_tokens: 512 }, output_tokens_details: { reasoning_tokens: 64 } };
  assert.deepEqual(usageDetailsOf(sdkUsage(900, 80, responses)), { cachedInput: 512, reasoning: 64 });
});

test('Anthropic: cache reads, cache writes and thinking tokens', () => {
  const raw = { input_tokens: 120, output_tokens: 90, cache_read_input_tokens: 3_000, cache_creation_input_tokens: 250 };
  assert.deepEqual(usageDetailsOf(sdkUsage(3_370, 90, raw)), { cachedInput: 3_000, cacheWriteInput: 250 });
  const thinking = { ...raw, output_tokens_details: { thinking_tokens: 70 } };
  assert.deepEqual(usageDetailsOf(sdkUsage(3_370, 90, thinking)), { cachedInput: 3_000, cacheWriteInput: 250, reasoning: 70 });
});

test('a count that is not a non-negative number is dropped, not recorded', () => {
  const raw = { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: -1 }, completion_tokens_details: { reasoning_tokens: Number.NaN } };
  assert.deepEqual(usageDetailsOf(sdkUsage(100, 5, raw)), {});
  assert.deepEqual(usageDetailsOf({ inputTokens: 100, cachedInputTokens: -3, reasoningTokens: '7' as any }), {});
});

test('Google: cached content and thoughts', () => {
  const raw = { promptTokenCount: 4_000, candidatesTokenCount: 50, cachedContentTokenCount: 2_048, thoughtsTokenCount: 300 };
  assert.deepEqual(usageDetailsOf(sdkUsage(4_000, 350, raw)), { cachedInput: 2_048, reasoning: 300 });
});

test('Ollama and a llama.cpp server that reports no details: absent, never 0', () => {
  const ollama = { inputTokens: 4_300, inputTokenDetails: { noCacheTokens: 4_300, cacheReadTokens: undefined, cacheWriteTokens: undefined },
    outputTokens: 224, outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined }, totalTokens: 4_524,
    raw: { prompt_eval_count: 4_300, eval_count: 224 } };
  assert.deepEqual(usageDetailsOf(ollama), {});
  // The SDK zero-fills cacheReadTokens/reasoningTokens here; the raw block
  // says the server sent neither.
  const llamacpp = sdkUsage(12_900, 490, { prompt_tokens: 12_900, completion_tokens: 490, total_tokens: 13_390 });
  assert.deepEqual(usageDetailsOf(llamacpp), {});
  assert.deepEqual(usageOf({ usage: llamacpp }), { input: 12_900, output: 490, total: 13_390 }, 'the record keeps its old shape');
});

test('a multi-step result sums the details from its steps, where the raw blocks survive', () => {
  const steps = [
    { usage: sdkUsage(7_634, 120, { ...deepseekRaw, prompt_cache_hit_tokens: 6_400 }) },
    { usage: sdkUsage(11_522, 47, { ...deepseekRaw, prompt_cache_hit_tokens: 7_600 }) },
  ];
  // The SDK's own sum keeps the zero-filled fields and drops raw.
  const summed = { inputTokens: 19_156, outputTokens: 167, totalTokens: 19_323, inputTokenDetails: { cacheReadTokens: 14_000 } };
  assert.deepEqual(usageOf({ usage: summed, steps }), { input: 19_156, output: 167, total: 19_323, cachedInput: 14_000, reasoning: 0 });
});

test('the meter counts calls, keeps each call input, and carries the details onto a failure', () => {
  const meter = createUsageMeter();
  meter.onLanguageModelCallEnd({ usage: sdkUsage(7_634, 120, { ...deepseekRaw, prompt_cache_hit_tokens: 6_400 }) });
  meter.onLanguageModelCallEnd({ usage: sdkUsage(11_522, 47, { ...deepseekRaw, prompt_cache_hit_tokens: 7_600 }) });
  assert.deepEqual(meter.usage(), {
    input: 19_156, output: 167, total: 19_323, cachedInput: 14_000, reasoning: 0, calls: 2, callInputs: [7_634, 11_522],
  });
  const err = new Error('deadline');
  meter.attachTo(err);
  assert.deepEqual(failureDiagnostics(err as any).usage, { input: 19_156, output: 167, total: 19_323, cachedInput: 14_000, reasoning: 0 });

  // Anthropic cache writes survive onto a failure as well.
  const writes = createUsageMeter();
  writes.onLanguageModelCallEnd({ usage: sdkUsage(3_370, 90, { cache_read_input_tokens: 3_000, cache_creation_input_tokens: 250 }) });
  const err2 = new Error('deadline');
  writes.attachTo(err2);
  assert.deepEqual(failureDiagnostics(err2 as any).usage, { input: 3_370, output: 90, total: 3_460, cachedInput: 3_000, cacheWriteInput: 250 });

  const one = createUsageMeter();
  one.onLanguageModelCallEnd({ usage: sdkUsage(900, 10, { prompt_tokens: 900, completion_tokens: 10 }) });
  assert.deepEqual(one.usage(), { input: 900, output: 10, total: 910, calls: 1 }, 'one call: no per-call list, no invented details');
});

function configure(t: TestContext, backup = false) {
  const defaults = settings.getDefaults();
  store.setCache({ ...defaults, llm: {
    ...defaults.llm, provider: 'openai', model: 'usage-primary',
    fallback: { ...defaults.llm.fallback, enabled: backup, provider: 'openai', model: 'usage-backup' },
  } });
  recentCalls.length = 0;
  resetFailoverStickyForTest();
  t.after(() => resetFailoverStickyForTest());
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected provider traffic'); });
  return primaryLeg();
}

// A mock model reply billed with an OpenAI-shaped raw usage block.
function billed(text: string, input: number, cached: number): Awaited<ReturnType<MockLanguageModelV3['doGenerate']>> {
  return {
    content: [{ type: 'text', text }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: input, noCache: input - cached, cacheRead: cached, cacheWrite: undefined },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
      raw: { prompt_tokens: input, completion_tokens: 5, prompt_tokens_details: { cached_tokens: cached } },
    },
    warnings: [],
  };
}

test('a failed-over call keeps the counts on both records: the primary failure and the backup success', async (t) => {
  const primary = configure(t, true);
  const backup = fallbackLeg()!;
  let primaryCalls = 0;
  // The first answer is billed but unusable; the recovery finds the model
  // retired, so the call fails over with the first answer's spend attached.
  for (const model of new Set([primary.model, primary.noThinkModel])) t.mock.method(model, 'doGenerate', async () => {
    primaryCalls++;
    if (primaryCalls === 1) return billed('not json', 3_000, 2_048);
    throw Object.assign(new Error('model usage-primary has been retired'), { statusCode: 503, data: { error: { code: 'model_terminated' } } });
  });
  for (const model of new Set([backup.model, backup.noThinkModel])) {
    t.mock.method(model, 'doGenerate', async () => billed(JSON.stringify({ name: 'ok' }), 1_200, 1_024));
  }
  const out = await djObject({ kind: 'usageFailover', system: 's', prompt: 'p', schema: z.object({ name: z.string() }) });
  assert.deepEqual(out, { name: 'ok' });
  const failed = recentCalls.find(c => c.kind === 'usageFailover' && !c.ok);
  const answered = recentCalls.find(c => c.kind === 'usageFailover' && c.ok);
  assert.ok(failed && answered, 'one failure record and one success record');
  assert.match(failed.via, /failover/);
  assert.deepEqual(failed.usage, { input: 3_000, output: 5, total: 3_005, cachedInput: 2_048 }, 'the failure carries the billed counts');
  assert.equal(answered.model, backup.label);
  assert.deepEqual(answered.usage, { input: 1_200, output: 5, total: 1_205, cachedInput: 1_024, calls: 1 }, 'the backup records only its own call');
});

test('a real djObject call records the counts on its llm event', async (t) => {
  const leg = configure(t);
  const reply: Awaited<ReturnType<MockLanguageModelV3['doGenerate']>> = {
    content: [{ type: 'text', text: JSON.stringify({ name: 'ok' }) }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: 2_000, noCache: 500, cacheRead: 1_500, cacheWrite: undefined },
      outputTokens: { total: 40, text: 30, reasoning: 10 },
      raw: { prompt_tokens: 2_000, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 1_500 }, completion_tokens_details: { reasoning_tokens: 10 } },
    },
    warnings: [],
  };
  for (const model of new Set([leg.model, leg.noThinkModel])) t.mock.method(model, 'doGenerate', async () => reply);
  const out = await djObject({ kind: 'usageProbe', system: 's', prompt: 'p', schema: z.object({ name: z.string() }) });
  assert.deepEqual(out, { name: 'ok' });
  assert.equal(recentCalls[0].usage.cachedInput, 1_500);
  assert.equal(recentCalls[0].usage.reasoning, 10);
  assert.equal(recentCalls[0].usage.input, 2_000);

  const file = path.join(stateRoot, 'logs', `events-${new Date().toISOString().slice(0, 10)}.jsonl`);
  let event: any;
  for (let i = 0; i < 50 && !event; i++) {
    if (existsSync(file)) {
      event = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
        .find(e => e.type === 'llm' && e.kind === 'usageProbe');
    }
    if (!event) await new Promise(r => setTimeout(r, 40));
  }
  assert.ok(event, 'the llm event was written');
  assert.equal(event.usage.cachedInput, 1_500);
  assert.equal(event.usage.reasoning, 10);
  assert.equal(event.usage.calls, 1);
  assert.equal('cacheWriteInput' in event.usage, false, 'an unreported count is absent');
});
