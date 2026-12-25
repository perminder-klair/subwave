// The Beat Grids panel's coverage is counted in the background, never by the
// status read (beat-grid-coverage.ts): a library open counts at once, and the
// read serves the stored figure, null until it is counted.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-beat-grid-coverage-'));
process.env.STATE_DIR = state;
process.env.NAVIDROME_URL = 'http://127.0.0.1:1';
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';

const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const coverage = await import('../src/music/beat-grid-coverage.js');
const { beatGridStatus } = await import('../src/music/beat-grid-backfill.js');

after(async () => {
  if (db.isOpen()) db.close();
  await removeTempDir(state);
});

test('a library open counts in the background, and the status read only reads', async () => {
  assert.equal(beatGridStatus().counts, null, 'no library open, nothing counted');
  await library.load();
  for (let i = 0; i < 50 && !coverage.beatGridCounts(); i++) await delay(20);
  assert.deepEqual(beatGridStatus().counts, { total: 0, whole: 0, legacy: 0, blendOutgoing: 0, missing: 0, small0: 0 });

  db.upsertTrackMeta('t1', { title: 'One', artist: 'A', album: 'B', duration: 200 });
  db.requireDb().prepare('UPDATE tracks SET bars_json = ? WHERE id = ?').run('[100]', 't1');
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(beatGridStatus().counts, { total: 0, whole: 0, legacy: 0, blendOutgoing: 0, missing: 0, small0: 0 }, 'a read never recounts');
    await delay(20);
  }
  await coverage.refreshBeatGridCoverage();
  assert.deepEqual(beatGridStatus().counts, { total: 1, whole: 0, legacy: 1, blendOutgoing: 0, missing: 1, small0: 0 });

  // A reopen is a different library until it is counted, and its open counts it.
  await library.reload();
  for (let i = 0; i < 50 && !coverage.beatGridCounts(); i++) await delay(20);
  assert.deepEqual(beatGridStatus().counts, { total: 1, whole: 0, legacy: 1, blendOutgoing: 0, missing: 1, small0: 0 });
});

test('a refresh asked for during a walk runs once more after it', async () => {
  const first = coverage.refreshBeatGridCoverage();
  db.upsertTrackMeta('t2', { title: 'Two', artist: 'A', album: 'B', duration: 200 });
  const second = coverage.refreshBeatGridCoverage();
  await Promise.all([first, second]);
  assert.equal(coverage.beatGridCounts()?.total, 2);
});

test('the count says how many of the current, usable grids the small0 model measured', async () => {
  const grid = db.requireDb().prepare(`INSERT INTO whole_track_beat_grids
    (track_id, revision, grid_json, encoding_version, status, source_bytes, model) VALUES (?, ?, '{}', 1, ?, ?, ?)`);
  // In order: counted, another model, sparse (not usable), and a replaced file.
  for (const [id, status, bytes, model] of [['g1', 'ready', 10, 'small0'], ['g2', 'ready', 10, 'final0'], ['g3', 'sparse', 10, 'small0'], ['g4', 'ready', 9, 'small0']] as const) {
    db.upsertTrackMeta(id, { title: id, artist: 'A', album: 'B', duration: 200 });
    db.requireDb().prepare('UPDATE tracks SET file_size = 10 WHERE id = ?').run(id);
    grid.run(id, id, status, bytes, model);
  }
  await coverage.refreshBeatGridCoverage();
  const { whole, small0 } = coverage.beatGridCounts()!;
  assert.deepEqual({ whole, small0 }, { whole: 2, small0: 1 });
});
