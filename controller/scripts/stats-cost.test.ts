// /stats cost and voice figures: a call is priced from models.dev's catalogue
// when it lists the model (a gateway's own entry first, routing suffix and
// all, then the model's maker), else from the built-in table, where a gateway
// (openai-compatible, OpenRouter, …) is priced as the model family its id
// names. The TTS summary names its slowest render.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const { estimateCost, summarizeTts } = await import('../src/stats.js');
const { parseCatalogue } = await import('../src/llm-pricing.js');
type PriceIndex = ReturnType<typeof parseCatalogue>;

const usage = { input: 1_000_000, output: 100_000 };
const catalogue = parseCatalogue(JSON.parse(readFileSync(new URL('./fixtures/models-dev-api.json', import.meta.url), 'utf8')));

function usd(label: string, index: PriceIndex | null = catalogue) {
  const e = estimateCost(label, usage, index);
  return e.priced ? Math.round(e.usd * 1e6) / 1e6 : null;
}

test('a catalogue price beats the built-in table', () => {
  assert.equal(usd('anthropic:claude-haiku-5-5'), 0.15);
  assert.equal(usd('anthropic:claude-sonnet-4-5'), 3);
  assert.equal(usd('anthropic:claude-sonnet-4-5', null), 4.5);
});

test("a gateway's own catalogue entry beats the model maker's price", () => {
  assert.equal(usd('openrouter:anthropic/claude-sonnet-4-5'), 4.5);
  assert.equal(usd('gateway:anthropic/claude-haiku-5-5'), 0.3);
  assert.equal(usd('openrouter:meta-llama/llama-4-scout:free'), 0);
});

test("a gateway's entry is read as SUB/WAVE writes the id, then bare, before the maker and the table", () => {
  assert.equal(usd('requesty:anthropic/claude-haiku-5-5'), 0.45);
  assert.equal(usd('requesty:anthropic/claude-haiku-5-5@eu'), 0.6);
  assert.equal(usd('requesty:anthropic/claude-haiku-5-5@us'), 0.45);
  assert.equal(usd('requesty:anthropic/claude-sonnet-4-5@eu'), 3);
  assert.equal(usd('requesty:anthropic/claude-opus-4@eu'), 22.5);
});

test('a model id is matched exactly before its dot/dash spelling', () => {
  assert.equal(usd('openrouter:openai/gpt-5.5'), 1.1);
  assert.equal(usd('openrouter:openai/gpt-5-5'), 5.5);
  assert.deepEqual(estimateCost('anthropic:constructor', usage, catalogue), { usd: 0, priced: false });
  assert.deepEqual(estimateCost('openrouter:__proto__', usage, catalogue), { usd: 0, priced: false });
});

test("a gateway the catalogue lacks the model for is priced at its maker's catalogue price", () => {
  assert.equal(usd('openrouter:openai/gpt-6-luna'), 0.3);
  assert.equal(usd('cheaperinference:gpt-5.4-mini'), 0.56);
  assert.equal(usd('openai-compatible:claude-haiku-5-5'), 0.15);
});

test("a self-hosted server is priced only as the family its id names, never by the id's org", () => {
  const maker = parseCatalogue({ moonshotai: { models: { 'kimi-k2': { cost: { input: 0.6, output: 2.5 } } } } });
  assert.equal(usd('openrouter:moonshotai/kimi-k2', maker), 0.85);
  assert.equal(usd('openai-compatible:moonshotai/kimi-k2', maker), null);
  assert.equal(usd('openai-compatible:anthropic/claude-haiku-5-5'), 0.15);
  assert.equal(usd('openai-compatible:openai/gpt-oss-20b'), null);
});

test('a model the catalogue lacks falls back to the built-in table', () => {
  assert.equal(usd('openai:gpt-4o-mini'), 0.21);
  assert.equal(usd('openrouter:google/gemini-2.5-flash'), 0.105);
  assert.equal(usd('anthropic:claude-haiku-5-5', null), 1.5);
  assert.equal(usd('openai-compatible:llama-3.3-70b'), null);
});

test('a direct provider is priced by its own rows', () => {
  assert.deepEqual(estimateCost('anthropic:claude-sonnet-4-5', usage), { usd: 4.5, priced: true });
  assert.deepEqual(estimateCost('ollama:qwen3:8b', usage), { usd: 0, priced: true });
});

test('a gateway is priced as the family its model id names', () => {
  assert.deepEqual(estimateCost('openai-compatible:claude-sonnet-4-5', usage), { usd: 4.5, priced: true });
  assert.deepEqual(estimateCost('openrouter:openai/gpt-4o-mini', usage), { usd: 0.21, priced: true });
  assert.deepEqual(estimateCost('openrouter:google/gemini-2.5-flash', usage), { usd: 0.105, priced: true });
  assert.equal(estimateCost('requesty:openai/o3-mini', usage).priced, true);
  // Every catalogue gateway, bare ids included.
  assert.deepEqual(estimateCost('cheaperinference:gpt-4o-mini', usage), { usd: 0.21, priced: true });
  assert.deepEqual(estimateCost('cheaperinference:claude-sonnet-4-5', usage), { usd: 4.5, priced: true });
});

test('a gateway serving an unknown model stays unpriced, whatever the gateway is called', () => {
  assert.deepEqual(estimateCost('openai-compatible:llama-3.3-70b', usage), { usd: 0, priced: false });
  assert.deepEqual(estimateCost('openai-compatible:qwen-pro', usage), { usd: 0, priced: false });
});

test('the TTS summary names its slowest render', () => {
  const s = summarizeTts([
    { ok: true, ms: 4_000, kind: 'link', words: 12, audioMs: 6000, engine: 'piper', persona: 'Host' },
    { ok: true, ms: 13_400, kind: 'handoff' },
    { ok: false, kind: 'weather' },
  ]);
  assert.deepEqual(s.slowest, { ms: 13_400, kind: 'handoff' });
  assert.equal(s.recentPace.generationWordsPerSecond, 3);
  assert.equal(s.recentPace.spokenWordsPerSecond, 2);
  assert.equal(s.paceByVoice[0].persona, 'Host');
  assert.equal(summarizeTts([]).slowest, null);
});
