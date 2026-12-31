// A paused leg (llm/internal/core/hold.ts) fails every call at once with a
// HoldError and no request. The tag loop used to drop a pinned leg only for an
// unreachable host or a quota/auth refusal, which a HoldError deliberately
// matches neither, so a paused leg salvaged every batch track by track: the
// whole queue turned into errors in a second, and batches the other leg could
// have tagged were never requeued to it.
//
// Pinned here:
//   - two pinned legs: the paused one drops, its batch is requeued, and the
//     other leg tags every track;
//   - one unpinned leg: a paused leg stops the run with no per-track salvage,
//     and the tracks stay untagged for the next run.
//
// The batch loop runs in a child with tagger-core mocked, as in
// tag-energy-required.test.ts. Run: `npm test -- tag-hold`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { createLibraryFile } from './test-utils/library-file.js';

const IDS = ['a', 'b', 'c', 'd'];

// ---- child: the batch loop against a mocked LLM ----------------------------
if (process.argv[2] === 'pinned' || process.argv[2] === 'unpinned') {
  const { mock } = await import('node:test');
  const { HoldError } = await import('../src/llm/internal/core/hold.js');
  const paused = () => new HoldError('mock:primary', 'refused', Date.now() + 60_000, 'cap');
  const calls = { batch: { primary: 0, fallback: 0, none: 0 }, one: 0 };
  mock.module(new URL('../src/music/tagger-core.ts', import.meta.url).href, {
    namedExports: {
      TAGGER_CONTRACT_VERSION: 1,
      tagBatch: async (songs: unknown[], opts: { leg?: 'primary' | 'fallback' }) => {
        calls.batch[opts.leg ?? 'none'] += 1;
        if (opts.leg !== 'fallback') throw paused();
        return songs.map(() => ({ moods: ['calm'], energy: 'low' }));
      },
      tagOne: async () => { calls.one += 1; throw paused(); },
    },
  });
  const db = await import('../src/music/library-db.js');
  await db.open({ embeddingDim: 4 });
  for (const id of IDS) db.upsertTrackMeta(id, { title: `Song ${id}`, artist: 'Artist', album: 'Album', genres: ['Jazz'] });
  const { llmTagInBatches } = await import('../src/music/tag-library/tag.js');
  const consumers = process.argv[2] === 'pinned'
    ? [{ pin: 'primary' as const, label: 'mock:primary' }, { pin: 'fallback' as const, label: 'mock:fallback' }]
    : [{ label: 'mock:primary' }];
  const log = console.log;
  console.log = () => {};
  const r = await llmTagInBatches(IDS, 1, 'hash-1', 'llm', consumers, { phase: 'seed' });
  console.log = log;
  process.stdout.write(`\nRESULT ${JSON.stringify({ result: r, calls, untagged: db.untaggedIds().sort() })}\n`);
  process.exit(0);
}

if (!process.argv[2]) {
  function runChild(mode: string, root: string) {
    // The library a station's controller made first: a child never creates it.
    createLibraryFile(root);
    const out = spawnSync(process.execPath, [
      '--experimental-test-module-mocks', '--no-warnings', '--import', 'tsx', fileURLToPath(import.meta.url), mode,
    ], { env: { ...process.env, STATE_DIR: root }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(out.status, 0, `${out.stdout}\n${out.stderr}`);
    const line = out.stdout.split('\n').find(l => l.startsWith('RESULT '));
    assert.ok(line, out.stdout);
    return JSON.parse(line!.slice('RESULT '.length));
  }

  test('a paused pinned leg drops and the other leg tags its batches', async () => {
    const root = createTempDir(join(tmpdir(), 'subwave-tag-hold-'));
    try {
      const { result, calls, untagged } = runChild('pinned', root);
      assert.equal(result.tagged, IDS.length, 'every track tagged by the leg that answers');
      assert.equal(result.byLeg['mock:fallback'], IDS.length);
      assert.equal(calls.one, 0, 'no per-track salvage against a paused leg');
      assert.equal(calls.batch.primary, 1, 'the paused leg drops after its first call');
      assert.deepEqual(untagged, []);
    } finally {
      await removeTempDir(root);
    }
  });

  test('a paused unpinned leg stops the run and leaves the tracks for the next one', async () => {
    const root = createTempDir(join(tmpdir(), 'subwave-tag-hold-'));
    try {
      const { result, calls, untagged } = runChild('unpinned', root);
      assert.equal(result.tagged, 0);
      assert.equal(calls.batch.none, 1, 'one call, then the run stops');
      assert.equal(calls.one, 0, 'no per-track salvage against a paused leg');
      assert.deepEqual(untagged, [...IDS].sort());
    } finally {
      await removeTempDir(root);
    }
  });
}
