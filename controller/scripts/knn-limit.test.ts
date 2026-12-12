// sqlite-vec refuses a KNN `k` above 4096. knnByBuffer adds the exclusion set
// to the requested k, so a long recency set, or a wide read such as the genre
// guard's waypoint widening (#2441), could ask for more and throw. Every read
// is clamped to the limit: it returns what the index gives, never a throw.
// Run: `npm test -- knn-limit`.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-knn-limit-'));
process.env.STATE_DIR = stateRoot;

const db = await import('../src/music/library-db.js');

const DIM = 8;
const AUDIO_DIM = 512;
const unit = (v: number[]) => { const n = Math.hypot(...v); return v.map(x => x / n); };
const vec = (dim: number, i: number) => unit(Array.from({ length: dim }, (_, j) => (j === 0 ? 1 : 0) + (j === 1 + (i % (dim - 1)) ? 0.05 * (1 + i) : 0)));

await db.open({ embeddingDim: DIM, adoptStoredDim: true });
for (let i = 0; i < 30; i++) {
  const id = `t${i}`;
  db.upsertTrackMeta(id, { title: id, artist: `A${i}`, album: `B${i}`, year: 1990, genres: ['Rock'], duration: 200 });
  db.upsertTrackVector(id, vec(DIM, i), null);
  db.upsertTrackAudioVector(id, vec(AUDIO_DIM, i));
}

after(async () => { await removeTempDir(stateRoot); });

// More than the limit, and a few real ids among them.
const bigExclusion = new Set([...Array.from({ length: 5000 }, (_, i) => `aired${i}`), 't0', 't1']);

test('the limit is the one sqlite-vec enforces', () => {
  assert.equal(db.VEC_KNN_MAX_K, 4096);
});

for (const [name, read] of [
  ['audio', (k: number, ex?: Set<string>) => db.knnByAudioVector(vec(AUDIO_DIM, 0), k, { excludeIds: ex })],
  ['text', (k: number, ex?: Set<string>) => db.knnByVector(vec(DIM, 0), k, { excludeIds: ex })],
  ['audio by id', (k: number, ex?: Set<string>) => db.knnAudioById('t5', k, { excludeIds: ex })],
  ['text by id', (k: number, ex?: Set<string>) => db.knnById('t5', k, { excludeIds: ex })],
] as const) {
  test(`${name}: an exclusion set past the limit is read, not thrown`, () => {
    const hits = read(60, bigExclusion);
    assert.ok(hits.length > 0);
    assert.ok(!hits.some(h => h.id === 't0' || h.id === 't1'), 'excluded ids stay out');
  });
  test(`${name}: a k past the limit is clamped`, () => {
    const hits = read(5000);
    assert.ok(hits.length >= 29 && hits.length <= 30, `the whole small index (${hits.length})`);
  });
}
