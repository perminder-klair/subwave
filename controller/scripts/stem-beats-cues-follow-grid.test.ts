// A Stem Beats cue row follows its whole-track grid row. stem_beats_cues
// declares ON UPDATE / ON DELETE CASCADE to the grid table, which fires on the
// controller's own connection (better-sqlite3 turns foreign_keys on) but not
// on a connection with it off (the sqlite3 CLI, the maintenance rebuild around
// its copy). So the id adoption moves a track's cues with its grid, the track
// prune and the audio clear delete them with it, under either setting, and an
// open sweeps cue rows whose grid is gone.
//
// Run: npm test -- stem-beats-cues-follow-grid

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { after, before } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-stem-beats-cues-follow-'));
process.env.STATE_DIR = state;

const db = await import('../src/music/library-db.js');
const { canonicalId } = await import('../src/music/id-canonical.js');

before(async () => { await db.open({ embeddingDim: 8 }); });
after(async () => {
  db.close();
  await removeTempDir(state);
});

const sql = () => db.requireDb();
function withGridAndCues(id: string, revision: string) {
  db.upsertTrackMeta(id, { title: `t-${id.slice(0, 6)}` });
  sql().prepare(`INSERT OR REPLACE INTO whole_track_beat_grids (track_id, revision, grid_json, encoding_version, status)
    VALUES (?, ?, '{}', 1, 'ready')`).run(id, revision);
  sql().prepare('INSERT OR REPLACE INTO stem_beats_cues (track_id, grid_revision, cues_json) VALUES (?, ?, ?)')
    .run(id, revision, JSON.stringify({ cuePolicy: 3, incoming: [], outgoing: [] }));
}
const cuesOf = (id: string) => sql().prepare('SELECT grid_revision FROM stem_beats_cues WHERE track_id = ?').pluck().get(id) as string | undefined;
// Each path runs on the controller's connection as opened, then with
// foreign_keys off, the setting the cascade does not survive.
function underEither(run: (tag: string) => void) {
  assert.equal(sql().pragma('foreign_keys', { simple: true }), 1, 'the controller opens library.db with foreign_keys on');
  run('fk-on');
  sql().pragma('foreign_keys = OFF');
  try { run('fk-off'); } finally { sql().pragma('foreign_keys = ON'); }
}

test('an id adoption moves the cues with the grid', () => {
  underEither(tag => {
    const old = (tag === 'fk-on' ? 'a' : 'c').repeat(32);
    const neu = canonicalId(old);
    withGridAndCues(old, `rev-moved-${tag}`);
    db.upsertTrackMeta(neu, { title: 'live id' });
    assert.equal(db.adoptRotatedIds(new Set([neu])).adopted, 1);
    assert.equal(cuesOf(neu), `rev-moved-${tag}`, `${tag}: the cues reach the new id beside the grid they were fitted to`);
    assert.equal(cuesOf(old), undefined, `${tag}: and leave nothing under the old id`);
  });
});

test('an id adoption whose new id keeps its own grid drops the old cues', () => {
  underEither(tag => {
    const old = (tag === 'fk-on' ? 'b' : 'd').repeat(32);
    const neu = canonicalId(old);
    withGridAndCues(old, 'rev-loser');
    db.upsertTrackMeta(neu, { title: 'live id' });
    sql().prepare(`INSERT INTO whole_track_beat_grids (track_id, revision, grid_json, encoding_version, status)
      VALUES (?, 'rev-winner', '{}', 1, 'ready')`).run(neu);
    assert.equal(db.adoptRotatedIds(new Set([neu])).adopted, 1);
    assert.equal(cuesOf(old), undefined, tag);
    assert.equal(cuesOf(neu), undefined, `${tag}: the losing grid's cues are not carried onto the winning grid`);
  });
});

test('the track prune deletes the cues with the grid', () => {
  underEither(tag => {
    withGridAndCues(`pruned-${tag}`, 'rev-p');
    const live = new Set((sql().prepare('SELECT id FROM tracks').pluck().all() as string[]).filter(id => id !== `pruned-${tag}`));
    db.pruneMissingTracks(live);
    assert.equal(cuesOf(`pruned-${tag}`), undefined, tag);
  });
});

test('clearing a track\'s audio deletes the cues with the grid', () => {
  underEither(tag => {
    withGridAndCues(`replaced-${tag}`, 'rev-r');
    db.clearTrackAudio(`replaced-${tag}`);
    assert.equal(sql().prepare('SELECT 1 FROM whole_track_beat_grids WHERE track_id = ?').get(`replaced-${tag}`), undefined, tag);
    assert.equal(cuesOf(`replaced-${tag}`), undefined, tag);
  });
});

test('an open sweeps cue rows whose grid is gone', async () => {
  withGridAndCues('swept', 'rev-s');
  // A connection with foreign_keys off deleted the grid and left the cues.
  sql().pragma('foreign_keys = OFF');
  sql().prepare('DELETE FROM whole_track_beat_grids WHERE track_id = ?').run('swept');
  sql().pragma('foreign_keys = ON');
  assert.equal(cuesOf('swept'), 'rev-s');
  withGridAndCues('intact', 'rev-i');
  db.close();
  await db.open({ embeddingDim: 8 });
  assert.equal(cuesOf('swept'), undefined);
  assert.equal(cuesOf('intact'), 'rev-i', 'a cue row with its grid stays');
});
