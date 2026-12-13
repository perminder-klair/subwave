import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrate } from '../src/sleeve-notes/db.js';
import { pruneOrphanResearchIdentities } from '../src/sleeve-notes/orphan-retention.js';

test('hourly retention removes aged orphans and preserves history and ambiguous artists', () => {
  const db = new Database(':memory:');
  try {
    migrate(db);
    const artist = db.prepare(`INSERT INTO sleeve_artists(id,name,musicbrainz_id,created_at,updated_at)
      VALUES (?,?,?,'2025-01-01','2025-01-01')`);
    artist.run('canonical', 'Artist', 'mbid');
    artist.run('duplicate', 'Artist', null);
    artist.run('named-one', 'Same Name', 'mbid-1');
    artist.run('named-two', 'Same Name', 'mbid-2');
    artist.run('ambiguous', 'Same Name', null);
    const recording = db.prepare(`INSERT INTO sleeve_recordings(id,title,artist_id,match_state,created_at,updated_at)
      VALUES (?,'Track',?,'unmatched',?,?)`);
    recording.run('orphan', 'duplicate', '2025-01-01', '2025-01-01');
    recording.run('archived', 'canonical', '2025-01-01', '2025-01-01');
    recording.run('recent', 'canonical', '2026-12-01', '2026-12-01');
    db.prepare('INSERT INTO sleeve_genius_completed_jobs VALUES (?,?,?,?)')
      .run('archived', 'library-seed', 1, '2025-01-01');
    pruneOrphanResearchIdentities(db, new Date('2026-12-08'));
    assert.deepEqual(db.prepare('SELECT id FROM sleeve_recordings ORDER BY id').pluck().all(), ['archived', 'recent']);
    assert.deepEqual(db.prepare('SELECT id FROM sleeve_artists ORDER BY id').pluck().all(),
      ['ambiguous', 'canonical', 'named-one', 'named-two']);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  } finally {
    db.close();
  }
});
