-- Changes are collected in the transaction that changed their input. A worker
-- resolves them in bounded batches, including the first pass over older claims.
CREATE TABLE IF NOT EXISTS sleeve_connection_dirty (
  kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,value)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sleeve_connection_backfill (
  id INTEGER PRIMARY KEY CHECK (id=1), cursor INTEGER NOT NULL, last_row INTEGER NOT NULL
);
INSERT OR IGNORE INTO sleeve_connection_backfill
  SELECT 1,0,COALESCE(MAX(rowid),0) FROM sleeve_claims;

CREATE INDEX IF NOT EXISTS idx_sleeve_connection_edge_source_title ON sleeve_connection_edges(source_title_key);
CREATE INDEX IF NOT EXISTS idx_sleeve_connection_edge_target_title ON sleeve_connection_edges(target_title_key);
CREATE INDEX IF NOT EXISTS idx_sleeve_connection_edge_source_artist ON sleeve_connection_edges(source_artist_key);
CREATE INDEX IF NOT EXISTS idx_sleeve_connection_edge_target_artist ON sleeve_connection_edges(target_artist_key);
CREATE INDEX IF NOT EXISTS idx_sleeve_connection_edge_pair ON sleeve_connection_edges(pair_key,claim_id) WHERE pair_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sleeve_connection_matches_track ON sleeve_connection_library_matches(local_track_id);
CREATE INDEX IF NOT EXISTS idx_sleeve_connection_tracks_mbid ON sleeve_connection_library_tracks(musicbrainz_recording_id) WHERE musicbrainz_recording_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sleeve_genius_traversal_recording ON sleeve_genius_traversal(recording_id);
CREATE INDEX IF NOT EXISTS idx_sleeve_research_job_subject ON sleeve_research_jobs(subject_type,subject_id);
CREATE INDEX IF NOT EXISTS idx_sleeve_genius_source_song ON sleeve_source_documents(
  CASE WHEN json_valid(content) THEN json_extract(content,'$.identity.providerId') END, entity_id
) WHERE provider='genius' AND entity_type='recording';
CREATE INDEX IF NOT EXISTS idx_sleeve_claims_recent ON sleeve_claims(enabled,updated_at DESC,id DESC);

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_insert AFTER INSERT ON sleeve_claims
WHEN NEW.entity_type='recording' AND NEW.category='musical-connections'
  AND EXISTS (SELECT 1 FROM sleeve_source_documents WHERE id=NEW.source_document_id AND provider='genius')
BEGIN
  INSERT INTO sleeve_connection_dirty VALUES ('claim',NEW.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_update
AFTER UPDATE OF entity_type,entity_id,category,source_document_id,evidence,enabled ON sleeve_claims
WHEN (OLD.category='musical-connections' OR NEW.category='musical-connections')
  AND (OLD.entity_type IS NOT NEW.entity_type OR OLD.entity_id IS NOT NEW.entity_id
    OR OLD.category IS NOT NEW.category OR OLD.source_document_id IS NOT NEW.source_document_id
    OR OLD.evidence IS NOT NEW.evidence OR OLD.enabled IS NOT NEW.enabled)
BEGIN
  UPDATE sleeve_claims SET connection_revision=connection_revision+1 WHERE id=NEW.id;
  INSERT INTO sleeve_connection_dirty VALUES ('claim',NEW.id) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_track_insert AFTER INSERT ON sleeve_connection_library_tracks
BEGIN
  INSERT INTO sleeve_connection_dirty VALUES ('title',NEW.title_key) ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'mbid',NEW.musicbrainz_recording_id WHERE NEW.musicbrainz_recording_id IS NOT NULL ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_track_delete AFTER DELETE ON sleeve_connection_library_tracks
BEGIN
  INSERT INTO sleeve_connection_dirty VALUES ('title',OLD.title_key) ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'mbid',OLD.musicbrainz_recording_id WHERE OLD.musicbrainz_recording_id IS NOT NULL ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_track_update
AFTER UPDATE OF title_key,artist_key,musicbrainz_recording_id ON sleeve_connection_library_tracks
WHEN NEW.title_key IS NOT OLD.title_key OR NEW.artist_key IS NOT OLD.artist_key
  OR NEW.musicbrainz_recording_id IS NOT OLD.musicbrainz_recording_id
BEGIN
  INSERT INTO sleeve_connection_dirty VALUES ('title',OLD.title_key),('title',NEW.title_key) ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'mbid',OLD.musicbrainz_recording_id WHERE OLD.musicbrainz_recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'mbid',NEW.musicbrainz_recording_id WHERE NEW.musicbrainz_recording_id IS NOT NULL ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_artist_insert AFTER INSERT ON sleeve_artists
WHEN NEW.musicbrainz_id IS NOT NULL
BEGIN INSERT INTO sleeve_connection_dirty VALUES ('artist',NEW.name) ON CONFLICT DO NOTHING; END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_artist_delete AFTER DELETE ON sleeve_artists
WHEN OLD.musicbrainz_id IS NOT NULL
BEGIN INSERT INTO sleeve_connection_dirty VALUES ('artist',OLD.name) ON CONFLICT DO NOTHING; END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_artist_update AFTER UPDATE OF name,musicbrainz_id ON sleeve_artists
WHEN OLD.name IS NOT NEW.name OR OLD.musicbrainz_id IS NOT NEW.musicbrainz_id
BEGIN
  INSERT INTO sleeve_connection_dirty VALUES ('artist',OLD.name),('artist',NEW.name),('artist-id',NEW.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_library_artist_insert AFTER INSERT ON sleeve_connection_library_artists
BEGIN INSERT INTO sleeve_connection_dirty VALUES ('artist',NEW.name) ON CONFLICT DO NOTHING; END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_library_artist_delete AFTER DELETE ON sleeve_connection_library_artists
BEGIN INSERT INTO sleeve_connection_dirty VALUES ('artist',OLD.name) ON CONFLICT DO NOTHING; END;
CREATE TRIGGER IF NOT EXISTS sleeve_relationship_library_artist_update AFTER UPDATE OF name ON sleeve_connection_library_artists
WHEN OLD.name IS NOT NEW.name
BEGIN INSERT INTO sleeve_connection_dirty VALUES ('artist',OLD.name),('artist',NEW.name) ON CONFLICT DO NOTHING; END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_recording_update AFTER UPDATE OF title,artist_id,musicbrainz_id ON sleeve_recordings
WHEN OLD.title IS NOT NEW.title OR OLD.artist_id IS NOT NEW.artist_id OR OLD.musicbrainz_id IS NOT NEW.musicbrainz_id
BEGIN
  INSERT INTO sleeve_connection_dirty VALUES ('recording',NEW.id) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_attachment_insert AFTER INSERT ON sleeve_local_attachments
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',NEW.recording_id WHERE NEW.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=NEW.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_attachment_delete AFTER DELETE ON sleeve_local_attachments
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',OLD.recording_id WHERE OLD.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=OLD.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_attachment_update AFTER UPDATE ON sleeve_local_attachments
WHEN OLD.recording_id IS NOT NEW.recording_id OR OLD.match_state IS NOT NEW.match_state
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',OLD.recording_id WHERE OLD.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=OLD.local_track_id ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'recording',NEW.recording_id WHERE NEW.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=NEW.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_genius_local_insert AFTER INSERT ON sleeve_genius_local_tracks
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',NEW.recording_id WHERE NEW.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=NEW.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_genius_local_delete AFTER DELETE ON sleeve_genius_local_tracks
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',OLD.recording_id WHERE OLD.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=OLD.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_genius_local_update AFTER UPDATE ON sleeve_genius_local_tracks
WHEN OLD.recording_id IS NOT NEW.recording_id
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',OLD.recording_id WHERE OLD.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=OLD.local_track_id ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'recording',NEW.recording_id WHERE NEW.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=NEW.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_genius_seed_insert AFTER INSERT ON sleeve_genius_library_seeds
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',NEW.recording_id WHERE NEW.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=NEW.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_genius_seed_delete AFTER DELETE ON sleeve_genius_library_seeds
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',OLD.recording_id WHERE OLD.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=OLD.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_genius_seed_update AFTER UPDATE ON sleeve_genius_library_seeds
WHEN OLD.recording_id IS NOT NEW.recording_id
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'recording',OLD.recording_id WHERE OLD.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=OLD.local_track_id ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'recording',NEW.recording_id WHERE NEW.recording_id IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'title',title_key FROM sleeve_connection_library_tracks WHERE local_track_id=NEW.local_track_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_source_insert AFTER INSERT ON sleeve_source_documents
WHEN NEW.provider='genius' AND NEW.entity_type='recording'
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'provider', CASE WHEN json_valid(NEW.content) THEN json_extract(NEW.content,'$.identity.providerId') END WHERE NEW.provider='genius' AND NEW.entity_type='recording' AND (CASE WHEN json_valid(NEW.content) THEN json_extract(NEW.content,'$.identity.providerId') END) IS NOT NULL ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_source_delete AFTER DELETE ON sleeve_source_documents
WHEN OLD.provider='genius' AND OLD.entity_type='recording'
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'provider', CASE WHEN json_valid(OLD.content) THEN json_extract(OLD.content,'$.identity.providerId') END WHERE OLD.provider='genius' AND OLD.entity_type='recording' AND (CASE WHEN json_valid(OLD.content) THEN json_extract(OLD.content,'$.identity.providerId') END) IS NOT NULL ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_source_update AFTER UPDATE ON sleeve_source_documents
WHEN (OLD.provider='genius' OR NEW.provider='genius') AND (OLD.content IS NOT NEW.content OR OLD.entity_id IS NOT NEW.entity_id OR OLD.provider IS NOT NEW.provider OR OLD.entity_type IS NOT NEW.entity_type)
BEGIN
  INSERT INTO sleeve_connection_dirty SELECT 'provider', CASE WHEN json_valid(OLD.content) THEN json_extract(OLD.content,'$.identity.providerId') END WHERE OLD.provider='genius' AND OLD.entity_type='recording' AND (CASE WHEN json_valid(OLD.content) THEN json_extract(OLD.content,'$.identity.providerId') END) IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'claim',id FROM sleeve_claims WHERE source_document_id=OLD.id AND category='musical-connections' ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'provider', CASE WHEN json_valid(NEW.content) THEN json_extract(NEW.content,'$.identity.providerId') END WHERE NEW.provider='genius' AND NEW.entity_type='recording' AND (CASE WHEN json_valid(NEW.content) THEN json_extract(NEW.content,'$.identity.providerId') END) IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO sleeve_connection_dirty SELECT 'claim',id FROM sleeve_claims WHERE source_document_id=NEW.id AND category='musical-connections' ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS sleeve_relationship_edge_version
AFTER UPDATE OF claim_revision,pair_key ON sleeve_connection_edges
WHEN OLD.claim_revision IS NOT NEW.claim_revision OR OLD.pair_key IS NOT NEW.pair_key
BEGIN UPDATE sleeve_connection_revisions SET overview=overview+1 WHERE id=1; END;

CREATE TABLE IF NOT EXISTS sleeve_provider_request_daily (
  day TEXT NOT NULL, provider TEXT NOT NULL, capability TEXT NOT NULL, outcome TEXT NOT NULL,
  status INTEGER NOT NULL, requests INTEGER NOT NULL, last_requested_at TEXT NOT NULL,
  PRIMARY KEY(day,provider,capability,outcome,status)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_sleeve_provider_request_time ON sleeve_provider_requests(requested_at);
-- Only finished automatic Genius discovery jobs use the compact record.
CREATE TABLE IF NOT EXISTS sleeve_genius_completed_jobs (
  subject_id TEXT NOT NULL, capability TEXT NOT NULL, attempts INTEGER NOT NULL, completed_at TEXT NOT NULL,
  PRIMARY KEY(subject_id,capability)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_sleeve_genius_archivable_jobs ON sleeve_research_jobs(completed_at)
  WHERE provider='genius' AND subject_type='recording' AND state='complete'
    AND capability IN ('library-seed','sample-traversal','expand-samples') AND operator_requested=0;
CREATE INDEX IF NOT EXISTS idx_sleeve_canonical_release_recordings
  ON sleeve_recording_releases(release_id,recording_id) WHERE is_canonical_home=1;
