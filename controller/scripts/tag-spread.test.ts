// The tag spread (tag-library/propagate.ts) searches neighbours on reader threads
// and commits by the chunk. It must store exactly what the one-track-at-a-time
// loop it replaced stored, since each vote hears the tags the votes before it
// wrote. That loop is kept here as the reference.
//
// Run: npm test -- tag-spread

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { config } from '../src/config.js';
import { claimLibraryCreation } from '../src/music/library-db/creator.js';
import * as db from '../src/music/library-db.js';
import { fuseNeighbours, vote } from '../src/music/tag-propagator.js';
import { neighboursInOrder, readerCount, type Neighbours } from '../src/music/tag-library/neighbours.js';
import { revotePropagated, spreadTags, type SpreadConfig } from '../src/music/tag-library/propagate.js';
import { selectSeeds } from '../src/music/seed-selector.js';

const DIM = 16;
const N = 900;
const ids = Array.from({ length: N }, (_, i) => `t${i}`);
const cfg: SpreadConfig = {
  k: 10, audioWeight: 0.5, moodVoteThreshold: 0.4, confidenceThreshold: 0.35, promptHash: 'p', model: 'm',
};

// Seeded, so a failure repeats.
let state = 7;
const rand = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648 - 0.5; };
const near = (centre: number[], spread: number) => centre.map(x => x + rand() * spread);
const point = (dim: number) => Array.from({ length: dim }, rand);

claimLibraryCreation('test: tag-spread');
await db.open({ embeddingDim: DIM });
const text = Array.from({ length: 12 }, () => point(DIM));
const audio = Array.from({ length: 12 }, () => point(db.AUDIO_EMBEDDING_DIM));
for (let i = 0; i < N; i++) {
  db.upsertTrackMeta(ids[i], { title: ids[i], artist: `a${i % 40}`, album: `al${i % 90}`, genres: ['rock'], year: 1990 });
  if (i % 50 !== 49) db.upsertTrackVector(ids[i], near(text[i % 12], 0.9), 1990);
  if (i % 3 === 0) db.upsertTrackAudioVector(ids[i], near(audio[i % 12], 0.9));
}
const MOODS = ['calm', 'energetic', 'reflective', 'rainy'];
const d = db.requireDb();
function reset(): void {
  d.prepare('UPDATE tracks SET moods=NULL, energy=NULL, source=NULL, confidence=NULL').run();
  // A third of every cluster tagged, mostly with the cluster's own mood.
  for (let i = 0; i < N; i++) {
    if (i % 13 > 3) continue;
    const mood = i % 13 === 3 ? MOODS[i % 4] : MOODS[(i % 12) % 4];
    db.upsertTrackTags(ids[i], {
      moods: [mood], energy: i % 2 ? 'low' : 'high', source: 'llm', confidence: null, promptHash: 'p', model: 'm',
    });
  }
}
const stored = () => d.prepare('SELECT id, moods, energy, source, confidence FROM tracks ORDER BY id').all();

function voteAsBefore(id: string) {
  const target = db.getTrack(id);
  const hits = fuseNeighbours(db.knnById(id, cfg.k), db.knnAudioById(id, cfg.k), cfg.audioWeight, cfg.k);
  return vote(hits, (n) => {
    const t = db.getTrack(n);
    return !t || t.moods.length === 0 ? null : { moods: t.moods, energy: t.energy };
  }, {
    moodVoteThreshold: cfg.moodVoteThreshold,
    k: cfg.k,
    weightOf: (nId) => {
      const n = db.getTrack(nId);
      let w = 1;
      if (target?.artist && n?.artist === target.artist) w = target?.album && n?.album === target.album ? 0.5 : 0.6;
      if (n?.source === 'propagated') w *= 0.7;
      return w;
    },
  });
}
function spreadAsBefore(noLlm: ReadonlySet<string>) {
  const propagated: string[] = [];
  const uncertain: string[] = [];
  for (const id of ids) {
    if (db.hasTags(id) || !db.hasVector(id)) continue;
    const r = voteAsBefore(id);
    if (r.votingNeighbours >= 1 && r.confidence >= cfg.confidenceThreshold && r.moods.length > 0) {
      db.upsertTrackTags(id, { moods: r.moods, energy: r.energy, source: 'propagated', confidence: r.confidence, promptHash: 'p', model: 'm' });
      propagated.push(id);
    } else if (!noLlm.has(id)) uncertain.push(id);
  }
  return { propagated, uncertain };
}

const noLlm = new Set(ids.filter((_, i) => i % 7 === 0));
reset();
const before = spreadAsBefore(noLlm);
const beforeRows = stored();

test('the reference run is worth comparing with', () => {
  assert.ok(before.propagated.length > 100, `${before.propagated.length} propagated`);
  assert.ok(before.uncertain.length > 20, `${before.uncertain.length} uncertain`);
});

for (const readers of [0, 3]) {
  test(`stores what the one-at-a-time loop stored, with ${readers} reader threads`, async () => {
    reset();
    assert.deepEqual(await spreadTags(ids, { ...cfg, readers }, noLlm), before);
    assert.deepEqual(stored(), beforeRows);
  });
}

test('a reader thread that cannot run costs no track', async () => {
  const script = join(config.stateDir, 'broken-reader.mjs');
  writeFileSync(script, "throw new Error('no thread today');\n");
  const list = async (readers: number, url?: URL) => {
    const out: Neighbours[] = [];
    for await (const chunk of neighboursInOrder(ids, cfg, { readers, ...(url ? { script: url } : {}) })) out.push(...chunk);
    return out;
  };
  assert.deepEqual(await list(2, pathToFileURL(script)), await list(0));
});

test('a re-vote touches propagated rows only', async () => {
  reset();
  await spreadTags(ids, { ...cfg, readers: 0 }, noLlm);
  const llm = d.prepare("SELECT id, moods, energy FROM tracks WHERE source='llm' ORDER BY id");
  const was = llm.all();
  const changed = await revotePropagated(ids, { ...cfg, readers: 0 });
  assert.ok(changed.length > 0);
  assert.deepEqual(llm.all(), was);
});

test('threads only for a long pass, and never more than half the CPUs', () => {
  assert.equal(readerCount(100, 1_000, 16), 0, 'a short pass');
  assert.equal(readerCount(20_000, 20_000, 2), 0, 'two CPUs leave nothing to gain');
  assert.equal(readerCount(20_000, 20_000, 4), 2);
  assert.equal(readerCount(20_000, 20_000, 32), 4);
});

// The genre/decade layer used to stop at the first round that added nothing, so it
// picked no track at all once every bucket's first one was refused. Here one bucket
// holds the library: a pool (--limit) without its first tracks, then an ordinary
// run where a frequent album already took the first.
test('the genre and decade layer looks past a round that adds nothing', async () => {
  d.prepare('UPDATE tracks SET moods=NULL').run();
  Object.assign(config.navidrome, { url: 'http://navidrome.test', user: 'u', password: 'p' });
  const first = [...db.trackIdsByGenreDecade().values()][0][0];
  const fetchWas = globalThis.fetch;
  let online = false;
  globalThis.fetch = (async (input: unknown) => {
    const path = new URL(String(input)).pathname;
    const body = path.includes('getAlbumList') ? { albumList2: { album: [{ id: 'often' }] } }
      : path.includes('getAlbum') ? { album: { id: 'often', song: [{ id: first, title: first }] } } : null;
    if (!online || !body) throw new Error('offline');
    return Response.json({ 'subsonic-response': { status: 'ok', ...body } });
  }) as typeof fetch;
  try {
    const pool = new Set(ids.slice(400, 440));
    const limited = await selectSeeds({ seedCount: 20, untaggedPool: pool });
    assert.equal(limited.layerCounts.stratified, 7, 'its 35% share of 20');
    assert.ok(limited.seeds.every(id => pool.has(id)));
    online = true;
    const ordinary = await selectSeeds({ seedCount: 20 });
    assert.equal(ordinary.layerCounts.operatorFrequent, 1);
    assert.equal(ordinary.layerCounts.stratified, 7);
  } finally {
    globalThis.fetch = fetchWas;
  }
});
