// One model-id limit for every field that stores a model (MODEL_ID_MAX, #2738).
// The LLM legs, embeddings and cloud TTS each had their own cap of 100, which
// refused a full Hugging Face GGUF path that the connection test had accepted.
//
// Driven through settings.update() and then a cold load(), so a field that
// saves and is lost at the next boot fails here too.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-model-id-limit-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { MODEL_ID_MAX } = await import('../src/schemas/llm-call-models.js');

test.after(() => removeTempDir(stateRoot));

// The id from the report.
const REPORTED = 'hf:mradermacher/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic-GGUF/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.Q8_0.gguf';

const FIELDS: Array<{ name: string; patch: (id: string) => object; read: () => unknown }> = [
  { name: 'llm.model', patch: (id) => ({ llm: { model: id } }), read: () => settings.get().llm.model },
  { name: 'llm.fallback.model', patch: (id) => ({ llm: { fallback: { model: id } } }), read: () => settings.get().llm.fallback.model },
  { name: 'llm.callModels', patch: (id) => ({ llm: { callModels: { djAgentPick: id } } }), read: () => settings.get().llm.callModels.djAgentPick },
  { name: 'embedding.model', patch: (id) => ({ embedding: { model: id } }), read: () => settings.get().embedding.model },
  {
    name: 'tts.cloud.model',
    patch: (id) => ({ tts: { cloud: { provider: 'openai-compatible', baseUrl: 'http://tts-box:8000/v1', model: id } } }),
    read: () => settings.get().tts.cloud.model,
  },
];

await settings.load();

for (const { name, patch, read } of FIELDS) {
  test(`${name} keeps a long model id across a cold load, and refuses one over the limit`, async () => {
    assert.ok(REPORTED.length > 100);
    for (const id of [REPORTED, 'x'.repeat(MODEL_ID_MAX)]) {
      await settings.update(patch(id));
      setCache(null);
      await settings.load();
      assert.equal(read(), id);
    }
    await assert.rejects(() => settings.update(patch('x'.repeat(MODEL_ID_MAX + 1))), new RegExp(String(MODEL_ID_MAX)));
    assert.equal(read(), 'x'.repeat(MODEL_ID_MAX), 'a refused save changes nothing');
  });
}

test('Fish Audio keeps its own limit of 100, which its request header enforces', async () => {
  const fish = (model: string) => ({ tts: { cloud: { provider: 'fish-audio', model, voice: 'ref' } } });
  await assert.rejects(() => settings.update(fish('x'.repeat(101))), /tts\.cloud\.model must be 1-100 chars/);
  await settings.update(fish('x'.repeat(100)));
  assert.equal(settings.get().tts.cloud.model.length, 100);

  // A provider change alone keeps the saved model, so that one is judged.
  const compat = { provider: 'openai-compatible', baseUrl: 'http://tts-box:8000/v1', model: REPORTED };
  await settings.update({ tts: { cloud: compat } });
  await assert.rejects(() => settings.update({ tts: { cloud: { provider: 'fish-audio', voice: 'ref' } } }), /tts\.cloud\.model must be 1-100 chars/);
  assert.equal(settings.get().tts.cloud.provider, 'openai-compatible', 'a refused save changes nothing');
});
