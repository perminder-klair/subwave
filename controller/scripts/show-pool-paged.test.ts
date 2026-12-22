// The strict-show pool built from the paged library read (pick.showLibraryPool,
// #2377) is the same pool as strictShowLibraryPool over the whole read. The
// strict locks never-starve per dimension, so filtering page by page let any
// page with no genre match skip the genre lock and bring every row on it in:
// Night Signal's 49 tracks became 549 in a 1,049-track library, and the hard
// no-repeat window was sized from the library again.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = mkdtempSync(join(tmpdir(), 'subwave-show-pool-paged-'));
process.env.STATE_DIR = stateRoot;
process.env.NAVIDROME_URL = 'http://show-pool-paged.invalid';
const { strictShowCatalogue, strictShowLibraryPool, strictShowCatalogueSliced } = await import('../src/music/show-recency.js');
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
await library.load();
after(async () => {
  library.shutdown();
  await removeTempDir(stateRoot);
});

// Night Signal's shape over more than two pages: the 49 Electronic tracks all
// sit on the first page, so every later page holds no match.
const TOTAL = db.CANDIDATE_FILTER_PAGE_ROWS * 2 + 49;
const insert = db.requireDb().prepare('INSERT INTO tracks (id, title, artist, genres, duration_sec) VALUES (?, ?, ?, ?, ?)');
db.requireDb().transaction(() => {
  for (let i = 0; i < TOTAL; i++) {
    insert.run(`t-${i}`, `Track ${i}`, `Artist ${i % 17}`, JSON.stringify([i < 49 ? 'Electronic' : 'Punjabi']), 200);
  }
})();

const strictShow = { filtersStrict: true, genres: ['Electronic'] };
const ids = (rows: Array<{ id: string }> | null) => rows?.map(r => r.id).sort() ?? null;

test('the paged pool is the whole-read pool on a library larger than one page', async () => {
  const whole = strictShowLibraryPool(library.candidateFilterTracks(), { show: strictShow, excludedIds: null });
  assert.equal(whole?.length, 49);
  const paged = (await strictShowCatalogueSliced(
    library.candidateFilterTrackBatches(), { show: strictShow, excludedIds: null }, library.candidateFilterTracks,
  ))!.pool;
  assert.deepEqual(ids(paged), ids(whole));

  const opts = { show: strictShow, excludedIds: new Set(['t-0', 't-1']), minTrackSec: 120 };
  assert.deepEqual(
    ids((await strictShowCatalogueSliced(library.candidateFilterTrackBatches(), opts, library.candidateFilterTracks))!.pool),
    ids(strictShowLibraryPool(library.candidateFilterTracks(), opts)),
    'exclusions and the length floor match too',
  );
});

test('coverage added up page by page reaches the whole-read decision', async () => {
  // 5 of the 49 Electronic tracks are tagged (10.2%), 4 is under the share.
  const tag = db.requireDb().prepare('UPDATE tracks SET moods = ? WHERE id = ?');
  const opts = { show: { ...strictShow, moods: ['calm'] }, excludedIds: null };
  for (const [tagged, pool, moods] of [[4, 49, []], [5, 5, ['calm']]] as const) {
    for (let i = 0; i < tagged; i++) tag.run('["calm"]', `t-${i}`);
    const paged = await strictShowCatalogueSliced(library.candidateFilterTrackBatches(), opts);
    assert.deepEqual(paged, strictShowCatalogue(library.candidateFilterTracks(), opts));
    assert.equal(paged!.pool.length, pool);
    assert.deepEqual(paged!.enforced.moods, moods);
  }
  db.requireDb().prepare('UPDATE tracks SET moods = NULL').run();
});

test('a strict playlist is judged from the pages already read, not from another read', async () => {
  // Ten raw children, all on the first page and all tagged there: 10 of 1,049 is
  // under the share, 10 of 10 is not.
  const tag = db.requireDb().prepare('UPDATE tracks SET moods = ? WHERE id = ?');
  for (let i = 0; i < 10; i++) tag.run('["calm"]', `t-${i}`);
  const playlistTracks = Array.from({ length: 10 }, (_, i) => ({ id: `t-${i}`, title: `Track ${i}`, artist: `Artist ${i}`, moods: [] }));
  const show = { filtersStrict: true, playlistStrict: true, moods: ['calm'] };
  const whole = () => { throw new Error('a second library read'); };
  const judged = async (opts: object) =>
    (await strictShowCatalogueSliced(library.candidateFilterTrackBatches(), { show, excludedIds: null, ...opts }, whole))!.enforced.moods;
  assert.deepEqual(await judged({ playlistTracks }), ['calm']);
  assert.deepEqual(await judged({ playlistTracks, show: { ...show, playlistStrict: false } }), []);
  assert.deepEqual(await judged({ playlistTracks: null }), [], 'an anchor that resolved to nothing is no lock');
  db.requireDb().prepare('UPDATE tracks SET moods = NULL').run();
});

test('a non-strict show reads no pages', async () => {
  let pulled = 0;
  async function* counted() {
    for await (const page of library.candidateFilterTrackBatches()) { pulled++; yield page; }
  }
  assert.equal(await strictShowCatalogueSliced(counted(), { show: { filtersStrict: false, genres: ['Electronic'] }, excludedIds: null }), null);
  assert.equal(pulled, 0);
});

test('a library reopened between pages falls back to the whole read', async () => {
  // A backup restore (library.reload()) after the first page: the paged read
  // stops instead of reading a closed statement, and the pool is the whole read.
  async function* reloadedMidScan() {
    let first = true;
    for await (const page of library.candidateFilterTrackBatches()) {
      yield page;
      if (first) { first = false; await library.reload(); }
    }
  }
  const scan = reloadedMidScan();
  await assert.rejects(async () => { for await (const _page of scan) { /* drain */ } }, /reopened during a paged candidate scan/);

  const { pool: paged } = (await strictShowCatalogueSliced(reloadedMidScan(), { show: strictShow, excludedIds: null }, library.candidateFilterTracks))!;
  assert.deepEqual(ids(paged), ids(strictShowLibraryPool(library.candidateFilterTracks(), { show: strictShow, excludedIds: null })));
  assert.equal(paged.length, 49);
});
