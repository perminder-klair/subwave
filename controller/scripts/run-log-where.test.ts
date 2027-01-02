// The machines a run log names (music/run-log-where.ts): the host the operator
// configured and nothing else of the address, the provider's own API for a hosted
// provider, and the LLMs that share the work.
//
// Run: npm test -- run-log-where

import assert from 'node:assert/strict';
import test from 'node:test';

const { config } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const where = await import('../src/music/run-log-where.js');
await settings.load();

const SECRET = 'http://dj:hunter2@';
const TAIL = '/v1/chat?key=hunter2';

test('every machine is its host alone', async () => {
  config.navidrome.url = `${SECRET}music.local:4533/rest?auth=hunter2`;
  config.analyzer.urls = [`${SECRET}analyzer.local:8080${TAIL}`];
  config.analyzer.python = '';
  await settings.update({
    llm: {
      provider: 'openai-compatible', model: 'qwen3', baseUrl: `${SECRET}llm.local:8080${TAIL}`,
      fallback: { enabled: true, provider: 'ollama', model: 'small:4b', ollamaUrl: `${SECRET}spare.local:11434` },
    },
    embedding: { enabled: true, provider: 'openai-compatible', model: 'bge-m3', providerBaseUrls: { 'openai-compatible': `${SECRET}embed.local:8090${TAIL}` } },
  } as never);
  assert.equal(where.musicServerWhere(), 'music server at music.local:4533');
  assert.equal(where.analyzerWhere(), 'analyzer at analyzer.local:8080');
  assert.equal(where.embeddingsWhere(), 'embeddings bge-m3 at embed.local:8090');
  assert.deepEqual(where.taggingLlms(), ['LLM qwen3 at llm.local:8080', 'LLM small:4b at spare.local:11434 (fallback)']);
  assert.equal(where.llmsSharing([{}]), 'LLM qwen3 at llm.local:8080', 'one consumer: the primary');
  assert.equal(where.llmsSharing([{ pin: 'primary' }, { pin: 'fallback' }]), 'LLM qwen3 at llm.local:8080 and LLM small:4b at spare.local:11434');
});

test('a hosted provider is its own API, whatever address an earlier choice left behind', () => {
  const cfg = { provider: 'openai', baseUrl: 'http://llm.local:8080/v1', ollamaUrl: 'http://spare.local:11434' };
  assert.equal(where.llmWhere({ cfg, label: 'openai:gpt-x' }), 'LLM gpt-x at the openai API');
});

test('an analyzer inside this controller is said so, and tried after the sidecar', () => {
  config.analyzer.python = '/opt/venv/bin/python';
  assert.equal(where.analyzerWhere(), 'analyzer at analyzer.local:8080, or the analysis worker inside this controller');
  config.analyzer.urls = [];
  assert.equal(where.analyzerWhere(), 'the analysis worker inside this controller');
});
