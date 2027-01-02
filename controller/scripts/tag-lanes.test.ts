// settings.embedding.llmConcurrency: how many tag batches one LLM has in flight
// (tag-library/tag.ts). 1 by default and always for a local Ollama. With more, a
// call the leg could not keep up with closes that lane and requeues its batch;
// the last lane waits out one short pause instead of ending the run.
//
// The batch loop runs in a child with tagger-core mocked, as in tag-hold.test.ts.
// Run: npm test -- tag-lanes

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLibraryFile } from './test-utils/library-file.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const IDS = Array.from({ length: 12 }, (_, i) => `t${i}`);
const MODE = process.argv[2];

// ---- child: one scenario of the batch loop against a mocked LLM -------------
if (MODE) {
  const { mock } = await import('node:test');
  const { HoldError } = await import('../src/llm/internal/core/hold.js');
  const limited = () => Object.assign(new Error('Too many requests'), { statusCode: 429 });
  const pause = (ms: number, kind: 'failing' | 'refused' = 'failing') => new HoldError('mock:cloud', kind, Date.now() + ms, 'rate limit');
  let live = 0; let peak = 0; let batches = 0; let singles = 0; let pausedUntil = 0; let early = 0;
  const peakAfter = { failure: 0 };
  mock.module(new URL('../src/music/tagger-core.ts', import.meta.url).href, {
    namedExports: {
      TAGGER_CONTRACT_VERSION: 1,
      tagBatch: async (songs: unknown[]) => {
        const nth = ++batches;
        live += 1;
        peak = Math.max(peak, live);
        if (nth > (MODE === 'limited' ? 8 : 4)) peakAfter.failure = Math.max(peakAfter.failure, live);
        await new Promise(r => setTimeout(r, 10));
        live -= 1;
        if (MODE === 'limited' && nth === 2) throw limited();
        if (MODE === 'refused' && nth >= 2) throw pause(60_000, 'refused');
        if (MODE === 'long-pause' && nth >= 2) throw pause(10 * 60_000);
        if (MODE === 'paused') {
          if (nth <= 4) {
            pausedUntil ||= Date.now() + 300;
            throw new HoldError('mock:cloud', 'failing', pausedUntil, 'rate limit');
          }
          if (Date.now() < pausedUntil) early += 1;
        }
        return songs.map(() => ({ moods: ['calm'], energy: 'low' }));
      },
      tagOne: async () => { singles += 1; throw limited(); },
    },
  });
  const db = await import('../src/music/library-db.js');
  await db.open({ embeddingDim: 4 });
  for (const id of IDS) db.upsertTrackMeta(id, { title: id, artist: 'Artist', album: 'Album', genres: ['Jazz'] });
  const { llmTagInBatches } = await import('../src/music/tag-library/tag.js');
  const consumer = { label: 'mock:cloud', lanes: MODE === 'serial' ? undefined : 4 };
  const log = console.log;
  console.log = () => {};
  const r = await llmTagInBatches(IDS, 1, 'hash-1', 'llm', [consumer], { phase: 'seed' });
  console.log = log;
  process.stdout.write(`\nRESULT ${JSON.stringify({
    tagged: r.tagged, peak, peakAfter: peakAfter.failure, batches, singles, early, lanes: consumer.lanes ?? 1, untagged: db.untaggedIds().length,
  })}\n`);
  process.exit(0);
}

const root = createTempDir(join(tmpdir(), 'subwave-tag-lanes-'));
process.env.STATE_DIR = root;
const { coldLoadSettings } = await import('./test-utils/settings.js');
const settings = await import('../src/settings.js');
const { resolveTagConsumers } = await import('../src/music/tag-library/tag.js');
const { isLegBusy } = await import('../src/llm/sdk.js');
after(() => removeTempDir(root));

async function run(mode: string) {
  const dir = createTempDir(join(tmpdir(), 'subwave-tag-lanes-run-'));
  try {
    createLibraryFile(dir);
    const out = spawnSync(process.execPath, [
      '--experimental-test-module-mocks', '--no-warnings', '--import', 'tsx', fileURLToPath(import.meta.url), mode,
    ], { env: { ...process.env, STATE_DIR: dir }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(out.status, 0, `${out.stdout}\n${out.stderr}`);
    return JSON.parse(out.stdout.split('\n').find(l => l.startsWith('RESULT '))!.slice('RESULT '.length));
  } finally {
    await removeTempDir(dir);
  }
}

test('one batch at a time unless the leg has more lanes', async () => {
  const serial = await run('serial');
  assert.equal(serial.peak, 1);
  assert.equal(serial.tagged, IDS.length);
  const wide = await run('wide');
  assert.equal(wide.peak, 4);
  assert.equal(wide.batches, IDS.length, 'each batch is sent once');
  assert.equal(wide.tagged, IDS.length);
});

test('a rate limit closes one lane, requeues its batch and salvages nothing', async () => {
  const r = await run('limited');
  assert.equal(r.tagged, IDS.length);
  assert.equal(r.batches, IDS.length + 1);
  assert.equal(r.singles, 0);
  assert.equal(r.lanes, 3, 'for the rest of the run');
  assert.equal(r.peakAfter, 3);
});

test('a short pause is waited out once, then one lane finishes the run', async () => {
  const r = await run('paused');
  assert.equal(r.tagged, IDS.length);
  assert.equal(r.early, 0, 'nothing is sent during the pause');
  assert.equal(r.peakAfter, 1);
  assert.equal(r.singles, 0);
});

test('a refusal or a long pause ends the run and keeps the tracks for the next', async () => {
  for (const mode of ['refused', 'long-pause']) {
    const r = await run(mode);
    assert.equal(r.tagged, 1, mode);
    assert.equal(r.untagged, IDS.length - 1, mode);
    assert.equal(r.singles, 0, mode);
    assert.ok(r.batches <= 5, `${mode}: ${r.batches} calls`);
  }
});

type Busy = Parameters<typeof isLegBusy>[0];
test('busy is a leg that could not keep up, never one that refused', () => {
  const http = (statusCode: number, message = 'x') => Object.assign(new Error(message), { statusCode });
  for (const e of [http(429), http(503), http(529), Object.assign(new Error('slow'), { code: 'PROVIDER_REQUEST_TIMEOUT' })]) {
    assert.equal(isLegBusy(e as Busy), true, e.message);
  }
  for (const e of [http(401), http(402), http(429, 'You exceeded your current quota'), new SyntaxError('bad json'), null]) {
    assert.equal(isLegBusy(e as Busy), false);
  }
});

const lanes = async () => (await resolveTagConsumers()).map(c => c.lanes);
const CLOUD = { provider: 'openai', model: 'gpt-test' };

test('the setting is 1 by default, survives a restart and never widens a local Ollama', async () => {
  assert.equal((await coldLoadSettings({ llm: CLOUD })).embedding.llmConcurrency, 1);
  assert.deepEqual(await lanes(), [1]);

  await settings.update({ embedding: { llmConcurrency: 4 } } as never);
  const { setCache } = await import('../src/settings/store.js');
  setCache(null);
  await settings.load();
  assert.equal(settings.get().embedding.llmConcurrency, 4);
  assert.deepEqual(await lanes(), [4]);

  for (const bad of [0, 9, 1.5, 'many', null]) {
    await assert.rejects(settings.update({ embedding: { llmConcurrency: bad } } as never), /llmConcurrency must be an integer 1-8/);
  }
  for (const [stored, read] of [['x', 1], [0, 1], [50, 8]] as const) {
    assert.equal((await coldLoadSettings({ embedding: { llmConcurrency: stored } })).embedding.llmConcurrency, read);
  }

  await coldLoadSettings({ llm: { provider: 'ollama', model: 'llama3.2', ollamaUrl: 'http://127.0.0.1:1' }, embedding: { llmConcurrency: 4 } });
  assert.deepEqual(await lanes(), [1]);
  await coldLoadSettings({ llm: { provider: 'ollama', model: 'gpt-oss:120b-cloud', ollamaUrl: 'http://127.0.0.1:1' }, embedding: { llmConcurrency: 4 } });
  assert.deepEqual(await lanes(), [4]);
});
