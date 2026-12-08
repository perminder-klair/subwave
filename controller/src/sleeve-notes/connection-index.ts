import type Database from 'better-sqlite3';
import { observeSeriesLibraryAlbum } from './research-repository.js';
import type { ResearchWriteRequest } from './database-writer.js';
import { cacheConnectionLibraryTracks, buildConnectionLibraryPatch, connectionArtistVariantKey, connectionRevision, publishConnectionLibraryPatch } from './library-connections.js';

const BATCH_SIZE = 40;
const RETIRE_BATCH_SIZE = 64;
const providerId = "CASE WHEN json_valid(content) THEN json_extract(content,'$.identity.providerId') END";

function expandChanges(db: Database.Database): void {
  const changes = db.prepare(`SELECT kind,value FROM sleeve_connection_dirty
    WHERE kind<>'claim' ORDER BY kind,value LIMIT ?`).all(BATCH_SIZE) as { kind: string; value: string }[];
  const remove = db.prepare('DELETE FROM sleeve_connection_dirty WHERE kind=? AND value=?');
  const queue = (sql: string) => db.prepare(`INSERT OR IGNORE INTO sleeve_connection_dirty ${sql}`);
  const byTitle = queue(`SELECT 'claim',claim_id FROM sleeve_connection_edges WHERE source_title_key=?
    UNION SELECT 'claim',claim_id FROM sleeve_connection_edges WHERE target_title_key=?`);
  const byArtist = queue(`SELECT 'claim',claim_id FROM sleeve_connection_edges WHERE source_artist_key=?
    UNION SELECT 'claim',claim_id FROM sleeve_connection_edges WHERE target_artist_key=?`);
  const byProvider = queue("SELECT 'claim',claim_id FROM sleeve_connection_edges WHERE target_kind='recording' AND target_provider_id=?");
  const byRecording = queue(`SELECT 'claim',id FROM sleeve_claims WHERE entity_type='recording'
    AND entity_id=? AND category='musical-connections'
    UNION SELECT 'claim',edge.claim_id FROM sleeve_source_documents source
      JOIN sleeve_connection_edges edge ON edge.target_kind='recording' AND edge.target_provider_id=(${providerId})
      WHERE source.provider='genius' AND source.entity_type='recording' AND source.entity_id=?`);
  const byRecordingAttribute = (column: 'artist_id' | 'musicbrainz_id') => queue(`
    SELECT 'recording',id FROM sleeve_recordings WHERE ${column}=?`);
  const byArtistId = byRecordingAttribute('artist_id');
  const byMbid = byRecordingAttribute('musicbrainz_id');
  for (const { kind, value } of changes) {
    remove.run(kind, value);
    switch (kind) {
      case 'title': byTitle.run(value, value); break;
      case 'artist': {
        const key = connectionArtistVariantKey(value);
        byArtist.run(key, key);
        break;
      }
      case 'provider': byProvider.run(value); break;
      case 'recording': byRecording.run(value, value); break;
      case 'artist-id': byArtistId.run(value); break;
      case 'mbid': byMbid.run(value); break;
    }
  }
}

function reconcileBatch(open: () => Database.Database): boolean {
  const db = open();
  // Resolve against one WAL snapshot. Catalogue and provider lookups can be
  // slow on cold pages, so acquire the write lock only for publication.
  const batch = db.transaction(() => {
    const revision = connectionRevision(db, 'facts');
    const queued = db.prepare(`SELECT value AS id FROM sleeve_connection_dirty WHERE kind='claim'
      ORDER BY value LIMIT ?`).all(BATCH_SIZE) as { id: string }[];
    const state = db.prepare('SELECT cursor,last_row AS lastRow FROM sleeve_connection_backfill WHERE id=1')
      .get() as { cursor: number; lastRow: number };
    const rows = state.cursor < state.lastRow ? db.prepare(`SELECT rowid AS row,id,category,entity_type AS entityType
      FROM sleeve_claims WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`)
      .all(state.cursor, state.lastRow, BATCH_SIZE) as { row: number; id: string; category: string; entityType: string }[] : [];
    const ids = [...new Set([...queued, ...rows.filter(row => row.entityType === 'recording' && row.category === 'musical-connections')]
      .map(row => row.id))];
    return { revision, ids, patch: ids.length ? buildConnectionLibraryPatch(db, ids) : null, state,
      nextCursor: rows.at(-1)?.row ?? state.lastRow };
  })();

  return db.transaction(() => {
    open();
    // Leave the cursor and dirty IDs intact if facts changed after the read.
    if (connectionRevision(db, 'facts') !== batch.revision) return false;
    if (batch.patch) {
      if (!publishConnectionLibraryPatch(db, batch.patch)) return false;
      const remove = db.prepare("DELETE FROM sleeve_connection_dirty WHERE kind='claim' AND value=?");
      for (const id of batch.ids) remove.run(id);
    }
    if (batch.state.cursor < batch.state.lastRow)
      db.prepare('UPDATE sleeve_connection_backfill SET cursor=? WHERE id=1').run(batch.nextCursor);
    expandChanges(db);
    // Artist credits are kept in claims and projected by the artist map.
    const retired = db.prepare(`DELETE FROM sleeve_connection_edges WHERE id IN (
      SELECT id FROM sleeve_connection_edges WHERE target_kind='contributor' LIMIT ?)`).run(RETIRE_BATCH_SIZE).changes;
    return !!(batch.ids.length || batch.state.cursor < batch.state.lastRow || retired
      || db.prepare('SELECT 1 FROM sleeve_connection_dirty LIMIT 1').get());
  }).immediate();
}

export async function reconcileConnectionIndex(open: () => Database.Database): Promise<number> {
  const started = performance.now();
  for (let pass = 0; pass < 12; pass++) {
    if (!reconcileBatch(open) || performance.now() - started > 250) break;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return connectionRevision(open(), 'facts');
}

export function hasConnectionIndexWork(db: Database.Database): boolean {
  return !!db.prepare(`SELECT 1 FROM sleeve_connection_dirty
    UNION ALL SELECT 1 FROM sleeve_connection_backfill WHERE cursor<last_row
    UNION ALL SELECT 1 FROM sleeve_connection_edges WHERE target_kind='contributor' LIMIT 1`).get();
}

export function saveConnectionLibraryAlbum(db: Database.Database, message: Omit<Extract<ResearchWriteRequest, { kind: 'connection-album' }>, 'kind'>): void {
  db.transaction(() => {
    const scan = db.prepare('SELECT generation FROM sleeve_connection_library_scan WHERE id=1').get() as { generation: string } | undefined;
    if (scan?.generation !== message.generation) throw new Error('The catalogue scan changed before saving the album');
    observeSeriesLibraryAlbum(db, message.album, message.songs, false, message.generation);
    cacheConnectionLibraryTracks(db, message.tracks, message.generation);
    db.prepare('UPDATE sleeve_connection_library_scan SET album_offset=?,run_after=NULL WHERE id=1').run(message.nextOffset);
  }).immediate();
}

export function completeConnectionLibraryScan(db: Database.Database, generation: string, completedAt: string, runAfter: string): void {
  db.transaction(() => {
    const scan = db.prepare('SELECT generation FROM sleeve_connection_library_scan WHERE id=1').get() as { generation: string } | undefined;
    if (scan?.generation !== generation) throw new Error('The catalogue scan changed before completion');
    // Foreign keys clear both ends of the derived match when a track is removed.
    db.prepare('DELETE FROM sleeve_connection_library_tracks WHERE scan_generation<>?').run(generation);
    db.prepare('DELETE FROM sleeve_series_library_albums WHERE scan_generation IS NOT ?').run(generation);
    db.prepare('UPDATE sleeve_connection_library_scan SET album_offset=0,completed_at=?,run_after=? WHERE id=1')
      .run(completedAt, runAfter);
  }).immediate();
}
