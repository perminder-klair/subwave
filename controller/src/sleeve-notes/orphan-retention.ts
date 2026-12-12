import type Database from 'better-sqlite3';

const GRACE_MS = 30 * 24 * 60 * 60 * 1000;
const BATCH_SIZE = 100;

// Include both live and historical references, including polymorphic IDs.
function unreferenced(type: 'artist' | 'recording'): string {
  const entityTables = ['sleeve_claims', 'sleeve_source_documents', 'sleeve_claim_uses',
    'sleeve_claim_suppressions', 'sleeve_moderation_candidates', 'sleeve_expired_candidate_fingerprints',
    'sleeve_operator_research', 'sleeve_brain_layers'];
  const direct = type === 'artist' ? [
    ['sleeve_recordings', 'artist_id'], ['sleeve_artist_research_overrides', 'artist_id'],
    ['sleeve_artist_verification', 'artist_id'],
  ] : [
    ...['sleeve_local_attachments', 'sleeve_genius_traversal', 'sleeve_genius_local_tracks',
      'sleeve_genius_library_seeds', 'sleeve_recording_releases', 'sleeve_connection_library_matches']
      .map(table => [table, 'recording_id']),
    ['sleeve_connection_edges', 'source_recording_id'], ['sleeve_genius_completed_jobs', 'subject_id'],
  ];
  return [
    ...entityTables.map(table => `item.id NOT IN (SELECT entity_id FROM ${table} WHERE entity_type='${type}' AND entity_id IS NOT NULL)`),
    `NOT EXISTS (SELECT 1 FROM sleeve_research_jobs WHERE subject_type='${type}' AND subject_id=item.id)`,
    ...direct.map(([table, column]) => `NOT EXISTS (SELECT 1 FROM ${table} WHERE ${column}=item.id)`),
  ].join(' AND ');
}

export function pruneOrphanResearchIdentities(db: Database.Database, now = new Date()): void {
  const cutoff = new Date(now.getTime() - GRACE_MS).toISOString();
  for (const type of ['recording', 'artist'] as const) {
    const table = type === 'recording' ? 'sleeve_recordings' : 'sleeve_artists';
    const scope = type === 'recording' ? "item.match_state='unmatched'" : `item.sort_name IS NULL
      AND (SELECT COUNT(*) FROM sleeve_artists peer INDEXED BY idx_sleeve_artist_name
        WHERE lower(peer.name)=lower(item.name) AND peer.musicbrainz_id IS NOT NULL)=1`;
    const version = db.pragma('data_version', { simple: true });
    const rows = db.prepare(`SELECT item.id FROM ${table} item
      WHERE item.musicbrainz_id IS NULL AND item.updated_at<? AND ${scope}
        AND ${unreferenced(type)} LIMIT ?`).all(cutoff, BATCH_SIZE) as { id: string }[];
    if (!rows.length) continue;
    db.transaction(() => {
      // Discard the batch if another connection changed any reference during selection.
      if (db.pragma('data_version', { simple: true }) !== version) return;
      db.prepare(`DELETE FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`)
        .run(JSON.stringify(rows.map(row => row.id)));
    }).immediate();
  }
}
