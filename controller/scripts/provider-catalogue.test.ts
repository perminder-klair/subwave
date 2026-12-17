// The provider catalogue (src/schemas/providers.ts) against everything that
// must agree with it. A new provider is one catalogue entry, plus a capability
// descriptor when it has a real quirk; these checks are what make a missing
// half fail here instead of on a station. A fixed-endpoint OpenAI-compatible
// gateway needs no descriptor at all: it gets the generic one, and only its
// reasoning rule is pinned below.
//
// Run: `npm test -- provider-catalogue`.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-provider-catalogue-'));
process.env.STATE_DIR = stateRoot;

const {
  LLM_PROVIDER_CATALOG, OPENAI_COMPATIBLE_GATEWAYS, PROVIDER_GROUPS,
} = await import('../src/schemas/providers.js');
const { SEARCH_PROVIDER_CATALOG, SETTINGS_SEARCH_PROVIDERS } = await import('../src/schemas/settings.js');
const settings = await import('../src/settings.js');
const { SECRET_ENV_KEYS } = await import('../src/setup/secrets.js');
const { capabilitiesFor, reasoningFor, REASONING_RULES, embeddingSharesChatCredential } =
  await import('../src/llm/internal/provider/capabilities.js');
const { languageModel } = await import('../src/llm/internal/provider/registry.js');
const { generateText } = await import('ai');
const { chatCompletion } = await import('./test-utils/llm.js');

const DEFAULT_CAPS = capabilitiesFor('no-such-provider');

test('ids are unique and every entry is well formed', () => {
  const ids = LLM_PROVIDER_CATALOG.map(p => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of LLM_PROVIDER_CATALOG) {
    assert.ok(p.label && p.longLabel && p.blurb && p.cliLabel, `${p.id}: label, longLabel, blurb and cliLabel are required`);
    assert.ok(PROVIDER_GROUPS.includes(p.group), `${p.id}: unknown group ${p.group}`);
    // A cloud provider needs a key, and the CLI derives its hint from envVar.
    assert.equal(p.kind === 'cloud', Boolean(p.envVar), `${p.id}: cloud iff envVar`);
    assert.equal(Boolean(p.envVar), Boolean(p.keyPlaceholder), `${p.id}: a key field needs a placeholder`);
    if (!p.envVar) assert.ok(p.cliHint, `${p.id}: a keyless provider needs a CLI hint`);
    if (p.id !== 'ollama') assert.ok(p.exampleModel, `${p.id}: the CLI shows an example model id`);
  }
});

test('the controller lists are the catalogue, in its order', () => {
  assert.deepEqual(settings.LLM_PROVIDERS, LLM_PROVIDER_CATALOG.map(p => p.id));
  assert.deepEqual(settings.EMBEDDING_PROVIDERS, LLM_PROVIDER_CATALOG.filter(p => p.embedding).map(p => p.id));
  assert.deepEqual([...settings.SEARCH_PROVIDERS], SEARCH_PROVIDER_CATALOG.map(p => p.id));
  assert.deepEqual([...SETTINGS_SEARCH_PROVIDERS], SEARCH_PROVIDER_CATALOG.map(p => p.id));
});

test('every provider key may be saved, and only through SECRET_ENV_KEYS', () => {
  for (const p of LLM_PROVIDER_CATALOG) {
    if (p.envVar) assert.ok(SECRET_ENV_KEYS.includes(p.envVar), `${p.id}: ${p.envVar} is not in SECRET_ENV_KEYS`);
  }
  if (SEARCH_PROVIDER_CATALOG.some(p => p.key !== 'none')) assert.ok(SECRET_ENV_KEYS.includes('SEARCH_API_KEY'));
});

test('every provider has a capability descriptor, generated for a fixed-endpoint gateway', () => {
  for (const p of LLM_PROVIDER_CATALOG) {
    assert.notEqual(capabilitiesFor(p.id), DEFAULT_CAPS, `${p.id} has no capability descriptor`);
  }
});

// languageModel()'s switch falls through to Ollama, so a provider with no case
// there would quietly build an Ollama client on localhost:11434.
test('every provider but Ollama gets its own client from the registry', () => {
  for (const p of LLM_PROVIDER_CATALOG) {
    const { provider } = languageModel({ provider: p.id, model: 'x', baseUrl: 'http://127.0.0.1:1/v1' });
    assert.equal(provider === 'ollama', p.id === 'ollama', `${p.id}: the registry built a "${provider}" model`);
  }
});

test('a fixed-endpoint gateway pins its key, shares it with embeddings, and has a reasoning rule', () => {
  assert.ok(OPENAI_COMPATIBLE_GATEWAYS.length > 0);
  for (const gw of OPENAI_COMPATIBLE_GATEWAYS) {
    const c = capabilitiesFor(gw.id);
    assert.equal(gw.group, 'gateway');
    assert.match(gw.openaiCompatible.baseUrl, /^https:\/\/[^/]+.*[^/]$/, `${gw.id}: an https base URL with no trailing slash`);
    // A builder that reads its own env var captures the key at construction,
    // so the cache must see it (registry.pinnedApiKey); #1427's bug.
    assert.equal(c.apiKeyEnv, gw.envVar);
    assert.equal(c.reasoningLevel, REASONING_RULES[gw.openaiCompatible.reasoning]);
    assert.equal(embeddingSharesChatCredential({ provider: gw.id }, { provider: gw.id }), Boolean(gw.embedding));
  }
});

// Each gateway's rule, pinned on the wire values it sends. A new gateway adds
// its row here, which is where a copied lambda would have been caught (#2097).
const GATEWAY_REASONING: Record<string, Record<string, string | undefined>> = {
  // Requesty's router validates the field before it routes and refuses
  // OpenAI's 'minimal' for every id, so off and forced send its 'none'.
  requesty: {
    'openai/gpt-5.4-mini|off': 'none', 'openai/gpt-5.4-mini|on': undefined, 'openai/gpt-5.4-mini|forced': 'none',
    'anthropic/claude-sonnet-5.5|off': 'none', 'anthropic/claude-haiku-5-5|forced': 'none', 'gpt-4o-mini|off': 'none',
  },
  // Many vendors' bare ids. OpenAI ids keep OpenAI's own rule: a dotted GPT-5
  // turns thinking off with 'none' (it rejects 'minimal'), an undotted one
  // with 'minimal', a GPT-4-class id gets no field. Every other id is sent
  // 'none' when off or forced (DeepSeek thinks by default), the level when on,
  // except Gemini 3+ (cannot stop thinking: 400 on 'none') and Gemma (400 on
  // any reasoning field, #1044), which get no field. chatgpt- and codex- ids
  // are OpenAI's, so they follow OpenAI's rule (no field: not o-series or
  // gpt-5).
  // A Claude that cannot stop thinking keeps 'none', which Cheaper Inference
  // answered with a 200 on Sonnet and Opus 5.5 (#2564), forced calls included
  // whatever the level. A level the operator picks reaches every id the
  // control is offered for, Gemini 3 included; Gemma gets none.
  cheaperinference: {
    'gpt-5.4-mini|off': 'none', 'gpt-5.4-mini|on': 'medium', 'gpt-5.4-mini|forced': 'medium',
    'gpt-5-mini|off': 'minimal', 'gpt-4o-mini|off': undefined, 'gpt-4o-mini|forced': undefined,
    'chatgpt-4o-latest|off': undefined, 'chatgpt-4o-latest|forced': undefined,
    'codex-mini-latest|off': undefined, 'codex-mini-latest|forced': undefined,
    'claude-opus-5.5|off': 'none', 'claude-opus-5.5|forced': 'none',
    'claude-opus-5.5|on:low': 'low', 'claude-opus-5.5|forced:high': 'none',
    'deepseek-v4.1-flash-1017|off': 'none', 'deepseek-v4.1-flash-1017|on': undefined, 'deepseek-v4.1-flash-1017|forced': 'none',
    'deepseek-v4.1-flash-1017|on:high': 'high',
    'claude-haiku-5.5|off': 'none', 'claude-sonnet-5.5|off': 'none', 'claude-sonnet-4-5|on': undefined,
    'qwen3.8-flash|off': 'none', 'glm-5.3|forced': 'none', 'kimi-k3|off': 'none',
    'gemini-2.5-pro|off': 'none', 'gemini-3.8-flash|off': undefined, 'gemini-3.8-flash|forced': undefined, 'gemini-4-neon|off': undefined,
    'gemini-3.8-flash|on': undefined, 'gemini-3.8-flash|on:low': 'low',
    'gemma-4-31b-it|off': undefined, 'gemma-4-31b-it|on': undefined, 'gemma-4-31b-it|on:high': undefined,
  },
  // Pinned `vendor/model` ids. GLM-5.3 answers 400 to 'none' and 'minimal'
  // (probed 2026-12-17), so a non-OpenAI id gets no field, on or off.
  hopscotch: {
    'z-ai/glm-5.3|off': undefined, 'z-ai/glm-5.3|on': undefined, 'z-ai/glm-5.3|forced': undefined,
    'anthropic/claude-sonnet-5-5|off': undefined, 'google-aistudio/gemini-4-neon|off': undefined,
  },
};

// A row's key is `model|mode`, or `model|mode:level` for a level the
// operator picked (Default when absent).
function gatewayCase(key: string) {
  const [model, modeKey] = key.split('|');
  const [mode, effort = 'default'] = modeKey.split(':');
  return { model, mode, effort };
}

test('each gateway reasoning rule is pinned', () => {
  assert.deepEqual(Object.keys(GATEWAY_REASONING).sort(), OPENAI_COMPATIBLE_GATEWAYS.map(g => g.id).sort());
  for (const [id, cases] of Object.entries(GATEWAY_REASONING)) {
    for (const [key, want] of Object.entries(cases)) {
      const { model, mode, effort } = gatewayCase(key);
      const got = reasoningFor({ provider: id, model, reasoning: mode === 'on' || mode === 'forced', reasoningEffort: effort },
        { forceNoThink: mode === 'forced' });
      assert.equal(got, want, `${id} ${key}`);
    }
  }
});

// The same rows on the wire: what the strategies pass as `reasoning` (text.ts,
// object.ts) is what reaches the gateway as reasoning_effort, and an undefined
// level sends no field at all.
test('each gateway reasoning rule reaches the wire as reasoning_effort', async (t) => {
  for (const [id, cases] of Object.entries(GATEWAY_REASONING)) {
    const gw = OPENAI_COMPATIBLE_GATEWAYS.find(g => g.id === id)!;
    for (const [key, want] of Object.entries(cases)) {
      const { model, mode, effort } = gatewayCase(key);
      const cfg = { provider: id, model, apiKey: 'k', reasoning: mode === 'on' || mode === 'forced', reasoningEffort: effort };
      const sent: { url: string; body: Record<string, unknown> }[] = [];
      t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
        sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify(chatCompletion({ model,
          message: { role: 'assistant', content: 'ok' },
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })),
        { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch);
      await generateText({
        model: languageModel(cfg), prompt: 'hi', maxRetries: 0,
        reasoning: reasoningFor(cfg, { forceNoThink: mode === 'forced' }),
      });
      t.mock.restoreAll();
      assert.equal(sent.length, 1, `${id} ${key}`);
      assert.equal(sent[0].url, `${gw.openaiCompatible.baseUrl}/chat/completions`, `${id} ${key}`);
      if (want === undefined) assert.equal('reasoning_effort' in sent[0].body, false, `${id} ${key} sent ${sent[0].body.reasoning_effort}`);
      else assert.equal(sent[0].body.reasoning_effort, want, `${id} ${key}`);
    }
  }
});

test('every search provider says how it takes a key', () => {
  for (const p of SEARCH_PROVIDER_CATALOG) {
    assert.ok(p.label && p.hint, `${p.id}: label and hint are required`);
    if (p.key !== 'none') assert.ok(p.keyName && p.keyPlaceholder && p.keyUrl, `${p.id}: a keyed provider names its key`);
  }
});
