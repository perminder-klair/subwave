// The Stem Beats cue tables are ensured by name, like the whole-track grids
// (library-db/schema.ts ensureStemBeatsCues): read first, the write lock only
// when work is owed, never thrown. A first open of a library from before them,
// with another process holding the write lock, still opens; grids read and
// write without the cue table, cue preparation answers unavailable, and the
// next open creates the tables and runs the seed once.
//
// Run: npm test -- stem-beats-cues-schema

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-stem-beats-cues-schema-'));
process.env.STATE_DIR = state;

const settings = await import('../src/settings.js');
const db = await import('../src/music/library-db.js');
const { listStemBeatsCandidates, prepareStemBeatsCues, cachedStemBeatsCues } = await import('../src/music/whole-beat-grid.js');

after(async () => {
  db.close();
  await removeTempDir(state);
});

const tableNames = () => (db.requireDb().prepare(
  `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('stem_beats_cues', 'transition_refresh_migrations') ORDER BY name`,
).pluck().all() as string[]);

test('a first open with the write lock held elsewhere opens, and the next open creates the tables', async () => {
  await settings.load();
  const { updateReplacedStems } = await import('./test-utils/legacy-stems.js');
  await updateReplacedStems({
    audio: { wholeTrackBeatGrids: true },
    transitions: { stemsStyle: 'new-style', newStyleStemBeats: true },
  });
  await db.open({ embeddingDim: 8 });
  // A library from before #2598: a track whose saved grid was measured on
  // another file size, and neither Stem Beats table.
  db.upsertTrackMeta('replaced', { title: 'Replaced', artist: 'Fixture', fileSize: 2000 });
  db.requireDb().prepare(`UPDATE tracks SET bpm = 120, genres = '["house"]' WHERE id = 'replaced'`).run();
  db.requireDb().prepare(`INSERT INTO whole_track_beat_grids (track_id, revision, grid_json, encoding_version, status, source_bytes)
    VALUES ('replaced', 'r1', '{}', 1, 'ready', 1000)`).run();
  db.requireDb().exec('DROP TABLE stem_beats_cues; DROP TABLE transition_refresh_migrations');
  db.requireDb().prepare('UPDATE tracks SET transition_refresh_due = 0').run();
  const path = db.requireDb().name;
  db.close();

  const { default: Database } = await import('better-sqlite3');
  const rival = new Database(path, { timeout: 0 });
  rival.exec('BEGIN IMMEDIATE');
  try {
    await db.open({ embeddingDim: 8 });   // threw SQLITE_BUSY before ensureStemBeatsCues
  } finally {
    rival.exec('ROLLBACK');
    rival.close();
  }
  assert.deepEqual(tableNames(), [], 'nothing created under a held lock');
  assert.equal(db.stemBeatsCuesReady(), false);
  // Without the table, grids still read and write, and cue work stands down.
  assert.equal(cachedStemBeatsCues('replaced'), null);
  assert.ok(Array.isArray(listStemBeatsCandidates()));
  assert.deepEqual(await prepareStemBeatsCues('replaced'), {
    outcome: 'unavailable', reason: 'The Stem Beats cue table is not ready yet; the next library open creates it.',
  });

  db.close();
  await db.open({ embeddingDim: 8 });
  assert.deepEqual(tableNames(), ['stem_beats_cues', 'transition_refresh_migrations']);
  assert.equal(db.stemBeatsCuesReady(), true);
  assert.equal(db.requireDb().prepare(`SELECT transition_refresh_due FROM tracks WHERE id = 'replaced'`).pluck().get(), 1,
    'the seed ran on the open that could take the lock');
  // Once: a later open neither reseeds nor takes the lock.
  db.requireDb().prepare('UPDATE tracks SET transition_refresh_due = 0').run();
  db.close();
  const holder = new Database(path, { timeout: 0 });
  holder.exec('BEGIN IMMEDIATE');
  try {
    await db.open({ embeddingDim: 8 });
  } finally {
    holder.exec('ROLLBACK');
    holder.close();
  }
  assert.equal(db.requireDb().prepare(`SELECT transition_refresh_due FROM tracks WHERE id = 'replaced'`).pluck().get(), 0);
});
