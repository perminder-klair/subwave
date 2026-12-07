// A tag answer always carries an energy (#2488). The tagger schema used to say
// `energy: z.string().nullable().default(null)`, so a native structured-output
// leg was told null was a valid answer, and one model returned it for a whole
// batch while naming moods; every row was stored as tagged with energy NULL,
// over whatever energy it had.
//
// Pinned here:
//   - the JSON schema the AI SDK sends (draft-7, io: 'input') requires both
//     fields and gives energy as the three-value enum, with no null;
//   - the parse forgives case and padding, and rejects null, a missing energy
//     and any other word (an omitted `moods` still parses as [], as before);
//   - recordTagAnswer stores moods with no energy as nothing ('no-energy'):
//     no tag, no untaggable marker, a stored energy kept;
//   - the batch loop counts it as an error, not tagged, and the row stays
//     untagged so the next run asks again.
//
// The batch loop runs in a child with tagger-core mocked, as in
// tag-untaggable.test.ts. Run: `npm test -- tag-energy-required`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const MODEL = 'mock:model';

async function openDb() {
  const db = await import('../src/music/library-db.js');
  await db.open({ embeddingDim: 4 });
  db.upsertTrackMeta('fine', { title: 'Freak on a Leash', artist: 'Korn', album: 'Follow the Leader', genres: ['Nu Metal'] });
  db.upsertTrackMeta('no-energy', { title: 'Got the Life', artist: 'Korn', album: 'Follow the Leader', genres: ['Nu Metal'] });
  return db;
}

// ---- child: the batch loop against a mocked LLM ----------------------------
if (process.argv[2] === 'batch') {
  const { mock } = await import('node:test');
  mock.module(new URL('../src/music/tagger-core.ts', import.meta.url).href, {
    namedExports: {
      TAGGER_CONTRACT_VERSION: 1,
      tagBatch: async (songs: Array<{ title?: string }>) =>
        songs.map(s => (s.title === 'Got the Life'
          ? { moods: ['energetic'], energy: null }
          : { moods: ['energetic'], energy: 'high' })),
      tagOne: async () => { throw new Error('unused'); },
    },
  });
  const db = await openDb();
  const { llmTagInBatches } = await import('../src/music/tag-library/tag.js');
  const r = await llmTagInBatches(['fine', 'no-energy'], 25, 'hash-1', 'llm', [{ label: MODEL }], { phase: 'seed' });
  const row = db.requireDb()
    .prepare('SELECT moods, energy, source, tagged_at, untaggable_key FROM tracks WHERE id = ?')
    .get('no-energy');
  process.stdout.write(`\nRESULT ${JSON.stringify({ result: r, untagged: db.untaggedIds().sort(), row })}\n`);
  process.exit(0);
}

// ---- parent ------------------------------------------------------------------
if (process.argv[2] !== 'batch') {
  const { TagSchema, BatchTagSchema } = await import('../src/music/tagger-core.js');

  test('the wire schema requires moods and a three-value energy, never null', () => {
    // The options @ai-sdk/provider-utils zod4Schema converts with.
    type Node = { required?: string[]; properties: Record<string, unknown> };
    const json = z.toJSONSchema(BatchTagSchema, { target: 'draft-7', io: 'input' });
    const item = ((json as Node).properties.results as { items: Node }).items;
    assert.deepEqual([...(item.required ?? [])].sort(), ['energy', 'moods']);
    assert.deepEqual(item.properties.energy, { type: 'string', enum: ['low', 'medium', 'high'] });
    assert.equal(JSON.stringify(json).includes('null'), false, 'no null anywhere in the contract');
  });

  test('the parse forgives case and padding only', () => {
    assert.deepEqual(TagSchema.parse({ moods: ['calm'], energy: ' Medium ' }), { moods: ['calm'], energy: 'medium' });
    assert.equal(TagSchema.parse({ moods: [], energy: 'HIGH' }).energy, 'high');
    for (const energy of [null, undefined, 'loud', '', 3]) {
      assert.equal(TagSchema.safeParse({ moods: ['calm'], energy }).success, false, `energy ${String(energy)}`);
    }
    // Required on the wire, but an omitted list still parses as the old default,
    // so a "can't tell" answer that leaves it out stays untaggable (#2283).
    assert.deepEqual(TagSchema.parse({ energy: 'low' }), { moods: [], energy: 'low' });
    assert.equal(TagSchema.safeParse({ moods: null, energy: 'low' }).success, false);
  });

  test('moods with no energy is counted as an error, never tagged', async () => {
    const root = createTempDir(join(tmpdir(), 'subwave-no-energy-'));
    try {
      const out = spawnSync(process.execPath, [
        '--experimental-test-module-mocks', '--no-warnings', '--import', 'tsx', fileURLToPath(import.meta.url), 'batch',
      ], { env: { ...process.env, STATE_DIR: root }, encoding: 'utf8', timeout: 30_000 });
      assert.equal(out.status, 0, `${out.stdout}\n${out.stderr}`);
      const line = out.stdout.split('\n').find(l => l.startsWith('RESULT '));
      assert.ok(line, out.stdout);
      const a = JSON.parse(line!.slice('RESULT '.length));

      assert.equal(a.result.tagged, 1, 'only the answer with an energy counts');
      assert.deepEqual(a.result.untaggable, [], 'not untaggable either: it is asked again');
      assert.deepEqual(a.untagged, ['no-energy']);
      assert.deepEqual(a.row, { moods: null, energy: null, source: null, tagged_at: null, untaggable_key: null });
    } finally {
      await removeTempDir(root);
    }
  });

  const db = await openDb();
  const { tagInputFor, recordTagAnswer } = await import('../src/music/tag-library/tag-input.js');

  test('recordTagAnswer never replaces a stored energy with NULL', () => {
    db.upsertTrackTags('fine', { moods: ['calm'], energy: 'low', source: 'llm', confidence: null, promptHash: 'old', model: MODEL });
    const before = db.requireDb().prepare('SELECT moods, energy, prompt_hash, tagged_at FROM tracks WHERE id = ?').get('fine');
    const input = tagInputFor(db.getTrack('fine')!);
    const stamp = { source: 'llm' as const, promptHash: 'new', model: MODEL };

    assert.equal(recordTagAnswer('fine', input, { moods: ['energetic'], energy: null }, stamp), 'no-energy');
    const after = db.requireDb().prepare('SELECT moods, energy, prompt_hash, tagged_at FROM tracks WHERE id = ?').get('fine');
    assert.deepEqual(after, before, 'the row is untouched');

    // An answer with both is stored as before.
    assert.equal(recordTagAnswer('fine', input, { moods: ['energetic'], energy: 'high' }, stamp), 'tagged');
    assert.equal(db.getTrack('fine')!.energy, 'high');
  });
}
