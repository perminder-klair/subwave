// `llm.fallback.shareTagging` (#2453): whether a tagging run hands batches to the
// backup LLM as well as the primary. On by default, so a station saved before the
// switch tags exactly as it did. Off, the run has the one failover-capable
// consumer it has with no backup, and the labels the untaggable memory and the
// schedule's work count read drop the backup with it.
// Run: npm test -- tagging-primary-only

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-tag-primary-'));
process.env.STATE_DIR = stateRoot;
const SETTINGS_PATH = path.join(stateRoot, 'settings.json');

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { resolveTagConsumers } = await import('../src/music/tag-library/tag.js');
const { tagModelLabels } = await import('../src/music/tag-library/tag-input.js');
const { planLlmSwap } = await import('../src/settings/llm-swap.js');
const { resolveEmbeddingCfg } = await import('../src/llm/provider.js');

// Both hosts answer, so only the switch can take the backup out.
let probes = 0;
const server = createServer((_req, res) => { probes++; res.end('{}'); });
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address === 'object');
const host = `http://127.0.0.1:${address.port}`;
after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await removeTempDir(stateRoot);
});

async function coldLoad() {
  setCache(null);
  await settings.load();
  return settings.get().llm.fallback;
}

const BOTH = {
  provider: 'ollama', model: 'big', ollamaUrl: host,
  fallback: { enabled: true, provider: 'ollama', model: 'small', ollamaUrl: host },
};

test('a station saved before the switch shares tagging, as it did', async () => {
  writeFileSync(SETTINGS_PATH, JSON.stringify({ llm: BOTH }));
  assert.equal((await coldLoad()).shareTagging, true);

  const consumers = await resolveTagConsumers();
  assert.deepEqual(consumers.map(c => c.pin), ['primary', 'fallback']);
  assert.deepEqual(tagModelLabels(), consumers.map(c => c.label));
});

test('off, the primary tags alone and can still fail over', async () => {
  await settings.update({ llm: { fallback: { shareTagging: false } } });
  assert.equal(JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')).llm.fallback.shareTagging, false);
  assert.equal((await coldLoad()).shareTagging, false, 'survives a restart');

  probes = 0;
  const consumers = await resolveTagConsumers();
  assert.equal(consumers.length, 1);
  // Unpinned is what lets a call fail over when the primary can't be reached.
  assert.equal(consumers[0].pin, undefined);
  assert.match(consumers[0].label, /big/);
  assert.equal(probes, 0, 'the backup is not even probed');
  assert.deepEqual(tagModelLabels(), [consumers[0].label]);
  assert.equal(settings.get().llm.fallback.enabled, true, 'the backup is still the backup');
});

test('other backup edits and a swap leave the switch alone', async () => {
  await settings.update({ llm: { fallback: { model: 'smaller' } } });
  assert.equal(settings.get().llm.fallback.shareTagging, false);

  await settings.update(planLlmSwap(settings.get(), resolveEmbeddingCfg()).patch);
  assert.equal(settings.get().llm.model, 'smaller');
  assert.equal(settings.get().llm.fallback.shareTagging, false);
  const consumers = await resolveTagConsumers();
  assert.equal(consumers.length, 1);
  assert.match(consumers[0].label, /smaller/, 'the new primary tags');
});

test('a malformed stored value reads as the default', async () => {
  writeFileSync(SETTINGS_PATH, JSON.stringify({ llm: { ...BOTH, fallback: { ...BOTH.fallback, shareTagging: 'no' } } }));
  assert.equal((await coldLoad()).shareTagging, true);
});
