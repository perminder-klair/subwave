import { invalidateChangedLocalIdentity } from './local-identity.js';
// Cached provider facts resolved against a separate, periodically refreshed
// Navidrome catalogue. This module performs no provider or LLM calls.
import type Database from 'better-sqlite3';
import { open } from './db.js';
import type { SleeveRelationshipType } from './provider.js';

export type LibraryConnectionType = SleeveRelationshipType | 'writer' | 'producer';
export interface ConnectionLibraryTrack {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  musicbrainzId?: string | null;
}
export interface ResolvedConnectionTrack extends ConnectionLibraryTrack {
  recordingId: string | null;
  matchBasis: string;
}
export interface LibraryConnection {
  id: string;
  claimId: string;
  sourceRecordingId: string;
  sourceLocalTrackId?: string | null;
  type: LibraryConnectionType;
  targetKind: 'recording' | 'contributor';
  targetProviderId: string;
  targetTitle: string;
  targetArtist: string | null;
  targetUrl: string | null;
  matchState: 'unresolved' | 'matched' | 'ambiguous';
  tracks: ResolvedConnectionTrack[];
}

// Keep version/remix/live qualifiers and punctuation. Folding them would make
// a different recording queueable as the provider's named target.
export function connectionNameKey(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').replace(/[‘’]/gu, "'")
    .toLocaleLowerCase().replace(/\s+/gu, ' ').trim() : '';
}

/** Artist spelling only, including an optional leading "The". Never fold recording titles. */
export function connectionArtistVariantKey(value: unknown): string {
  return connectionNameKey(value).replace(/^the (?=\S)/u, '').replace(/[.\s\p{Pd}]/gu, '');
}

export function connectionArtistNames(db: Database.Database) {
  const local = new Map<string, Map<string, string>>();
  const identified = new Map<string, Map<string, string>>();
  for (const row of db.prepare('SELECT local_artist_id AS id,name FROM sleeve_connection_library_artists').all() as {id:string;name:string}[]) {
    const variant=connectionArtistVariantKey(row.name);
    if(!variant)continue;
    const group=local.get(variant)??new Map<string,string>();
    group.set(row.id,row.name);local.set(variant,group);
  }
  for (const row of db.prepare('SELECT name,musicbrainz_id AS id FROM sleeve_artists WHERE musicbrainz_id IS NOT NULL').all() as {name:string;id:string}[]) {
    const variant=connectionArtistVariantKey(row.name);
    if(!variant)continue;
    const group=identified.get(variant)??new Map<string,string>();
    group.set(row.id,row.name);identified.set(variant,group);
  }
  return {
    key(value:unknown) {
      const variant=connectionArtistVariantKey(value);
      // Multiple possible identities keep strict spelling; no alias is inferred.
      return variant&&(local.get(variant)?.size??0)<=1&&(identified.get(variant)?.size??0)<=1
        ? variant : connectionNameKey(value);
    },
    canonicalName(value:unknown):string|null {
      const group=identified.get(connectionArtistVariantKey(value));
      return group?.size===1 ? [...group.values()][0] : null;
    },
    libraryName(value:unknown):string|null {
      const group=local.get(connectionArtistVariantKey(value));
      if(group?.size!==1 || (identified.get(connectionArtistVariantKey(value))?.size ?? 0)>1)return null;
      return [...group.values()][0];
    },

  };
}

export function cacheConnectionLibraryTracks(
  db: Database.Database, tracks: readonly ConnectionLibraryTrack[], generation: string,
): void {
  const insert = db.prepare(`INSERT INTO sleeve_connection_library_tracks
    (local_track_id, title, artist, album, musicbrainz_recording_id, title_key, artist_key, scan_generation)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(local_track_id) DO UPDATE SET
      title = excluded.title, artist = excluded.artist, album = excluded.album,
      musicbrainz_recording_id = excluded.musicbrainz_recording_id,
      title_key = excluded.title_key, artist_key = excluded.artist_key,
      scan_generation = excluded.scan_generation`);
  db.transaction(() => {
    for (const track of tracks) {
      if (!track.id) continue;
      const mbid = typeof track.musicbrainzId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(track.musicbrainzId.trim())
        ? track.musicbrainzId.trim().toLowerCase() : null;
      invalidateChangedLocalIdentity(db,track.id,{title:track.title,artist:track.artist,album:track.album,mbid},true);
      if (!connectionNameKey(track.title) || !connectionNameKey(track.artist)) continue;
      insert.run(track.id, track.title, track.artist, track.album ?? null, mbid,
        connectionNameKey(track.title), connectionNameKey(track.artist), generation);
    }
  })();
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function parse(value: string): Record<string, unknown> | null {
  try { return object(JSON.parse(value)); } catch { return null; }
}
function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
const TYPES = new Set(['samples', 'sampled_in', 'cover_of', 'covered_by']);

const providerSongId = "CASE WHEN json_valid(content) THEN json_extract(content,'$.identity.providerId') END";

export function hasGeniusSongIndex(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='idx_sleeve_genius_source_song'").get();
}

/** Require the expression index. On a station without ANALYZE statistics,
 * SQLite otherwise scans the Genius provider's documents for each song ID. */
export function geniusRecordingLookup(db: Database.Database) {
  return db.prepare<[string], { id: string }>(`SELECT DISTINCT entity_id AS id
    FROM sleeve_source_documents INDEXED BY idx_sleeve_genius_source_song
    WHERE provider='genius' AND entity_type='recording' AND (${providerSongId})=? LIMIT 2`);
}

export function connectionClaimCurrent(db: Database.Database, edge = 'edge', claim = 'claim'): string {
  const legacy = `${claim}.evidence=${edge}.claim_evidence`;
  if (!db.prepare("SELECT 1 FROM pragma_table_info('sleeve_connection_edges') WHERE name='claim_revision'").get()) return legacy;
  return `(${edge}.claim_revision=${claim}.connection_revision OR (${edge}.claim_revision IS NULL AND ${legacy}))`;
}

type IndexedEdge = LibraryConnection & {
  claimRevision: number;
  sourceTitleKey: string;
  sourceArtistKey: string;
  targetTitleKey: string;
  targetArtistKey: string;
  pairKey: string | null;
};

type IndexedClaim = {
  id: string; recordingId: string; revision: number; evidence: string; title: string; artist: string | null;
};

/** Resolve only the affected claims with point reads against the current catalogue. */
function calculateLibraryConnections(db: Database.Database, claimIds?: readonly string[]): IndexedEdge[] {
  const claims = db.prepare(`SELECT claim.id, claim.entity_id AS recordingId, claim.connection_revision AS revision,
      claim.evidence, recording.title, artist.name AS artist
    FROM sleeve_claims claim
    JOIN sleeve_source_documents source ON source.id=claim.source_document_id
    JOIN sleeve_recordings recording ON recording.id=claim.entity_id
    LEFT JOIN sleeve_artists artist ON artist.id=recording.artist_id
    WHERE claim.enabled=1 AND claim.entity_type='recording' AND claim.category='musical-connections'
      AND source.provider='genius'
      ${claimIds ? `AND claim.id IN (${claimIds.map(() => '?').join(',')})` : ''}`)
    .all(...claimIds ?? []) as IndexedClaim[];
  if (!claims.length) return [];

  const names = connectionArtistNames(db);
  const trackColumns = 'track.local_track_id AS id,track.title,track.artist,track.album,track.musicbrainz_recording_id AS musicbrainzId';
  const byTitle = db.prepare(`SELECT ${trackColumns} FROM sleeve_connection_library_tracks track
    WHERE track.title_key=? ORDER BY track.local_track_id`);
  const byMbid = db.prepare(`SELECT ${trackColumns} FROM sleeve_connection_library_tracks track
    WHERE track.musicbrainz_recording_id=? ORDER BY track.local_track_id`);
  const byBinding = db.prepare(`SELECT ${trackColumns} FROM sleeve_connection_library_tracks track
    WHERE track.local_track_id IN (
      SELECT local_track_id FROM sleeve_local_attachments WHERE recording_id=? AND match_state='matched'
      UNION SELECT local_track_id FROM sleeve_genius_local_tracks WHERE recording_id=?
      UNION SELECT local_track_id FROM sleeve_genius_library_seeds WHERE recording_id=?
    ) ORDER BY track.local_track_id`);
  const forTrack = db.prepare(`SELECT recording.id,recording.musicbrainz_id AS mbid FROM sleeve_recordings recording
    WHERE recording.id IN (
      SELECT recording_id FROM sleeve_local_attachments WHERE local_track_id=? AND match_state='matched'
      UNION SELECT recording_id FROM sleeve_genius_local_tracks WHERE local_track_id=?
      UNION SELECT recording_id FROM sleeve_genius_library_seeds WHERE local_track_id=?
    ) ORDER BY recording.musicbrainz_id IS NULL,recording.id`);
  const forRecording = db.prepare('SELECT musicbrainz_id AS mbid FROM sleeve_recordings WHERE id=?');
  const byProvider = geniusRecordingLookup(db);
  const recordingForMbid = db.prepare('SELECT id FROM sleeve_recordings WHERE musicbrainz_id=?');
  const readTracks = (title: string, artist: string | null) => artist
    ? (byTitle.all(connectionNameKey(title)) as ConnectionLibraryTrack[]).filter(track => names.key(track.artist) === names.key(artist))
    : [];
  const bindings = new Map<string, { id: string; mbid: string | null }[]>();
  const trackBindings = (track: ConnectionLibraryTrack) => {
    if (!bindings.has(track.id)) bindings.set(track.id, forTrack.all(track.id, track.id, track.id) as { id: string; mbid: string | null }[]);
    return bindings.get(track.id)!;
  };
  const recordingTracks = new Map<string, ConnectionLibraryTrack[]>();
  const readRecordingTracks = (id: string) => {
    if (!recordingTracks.has(id)) {
      const mbid = (forRecording.get(id) as { mbid: string | null } | undefined)?.mbid;
      const tracks = mbid ? byMbid.all(mbid) as ConnectionLibraryTrack[] : [];
      recordingTracks.set(id, tracks.length ? tracks : byBinding.all(id, id, id) as ConnectionLibraryTrack[]);
    }
    return recordingTracks.get(id)!;
  };
  const trackIdentity = (track: ConnectionLibraryTrack) => {
    const first = trackBindings(track)[0];
    const taggedRecording = track.musicbrainzId
      ? (recordingForMbid.get(track.musicbrainzId) as { id: string } | undefined)?.id : null;
    return { recordingId: first?.id ?? taggedRecording ?? null,
      mbid: track.musicbrainzId ?? first?.mbid ?? null };
  };
  const resolve = (tracks: ConnectionLibraryTrack[], basis: string, expectedId?: string): ResolvedConnectionTrack | null => {
    const first = tracks[0];
    if (!first) return null;
    const expectedMbid = expectedId ? (forRecording.get(expectedId) as { mbid: string | null } | undefined)?.mbid : null;
    const identities = tracks.map(trackIdentity);
    if (expectedId && identities.some(({ recordingId, mbid }, i) =>
      (!!recordingId && recordingId !== expectedId && !trackBindings(tracks[i]).some(row => row.id === expectedId))
      || (!!mbid && !!expectedMbid && mbid !== expectedMbid))) return null;
    const identity = identities[0];
    if (tracks.length > 1 && (!identity.mbid && !identity.recordingId || identities.some(other =>
      (other.mbid ?? other.recordingId) !== (identity.mbid ?? identity.recordingId)))) return null;
    return { ...first, recordingId: identity.recordingId, matchBasis: tracks.length > 1 ? `${basis}:same-recording-copies` : basis };
  };
  const keyForTrack = (track: ResolvedConnectionTrack) => {
    const { mbid, recordingId } = trackIdentity(track);
    return mbid ? `mbid:${mbid}` : recordingId ? `recording:${recordingId}` : `track:${track.id}`;
  };

  const edges: IndexedEdge[] = [];
  for (const row of claims) {
    const evidence = parse(row.evidence);
    const target = object(evidence?.target);
    const type = string(evidence?.type) as SleeveRelationshipType;
    const providerId = string(target?.providerId);
    const title = string(target?.title);
    const artist = string(target?.artist) || null;
    if (!TYPES.has(type) || !providerId || !title) continue;
    const sourceTracks = readRecordingTracks(row.recordingId);
    const candidates = sourceTracks.length ? sourceTracks : readTracks(row.title, row.artist);
    const source = resolve(candidates, 'source-library-identity', row.recordingId);
    const known = byProvider.all(providerId);
    const targetId = known.length === 1 ? known[0].id : undefined;
    const tagged = targetId ? readRecordingTracks(targetId) : [];
    const targetTracks = tagged.length ? tagged : readTracks(title, artist);
    const basis = tagged.length ? 'genius-identity' : targetTracks.some(track => connectionNameKey(track.artist) !== connectionNameKey(artist))
      ? 'exact-title-and-artist-variant' : 'exact-title-and-artist';
    const resolved = known.length <= 1 ? resolve(targetTracks, basis, targetId) : null;
    const match = resolved && !candidates.some(track => track.id === resolved.id) ? resolved : null;

    let pairKey: string | null = null;
    if (source && match) {
      const from = keyForTrack(source);
      const to = keyForTrack(match);
      const inverse = type === 'sampled_in' || type === 'covered_by';
      if (from !== to) pairKey = JSON.stringify([type === 'samples' || type === 'sampled_in' ? 'sample' : 'cover',
        inverse ? to : from, inverse ? from : to]);
    }
    edges.push({
      id: `${row.id}:recording`, claimId: row.id, sourceRecordingId: row.recordingId,
      sourceLocalTrackId: source?.id ?? null, type, targetKind: 'recording', targetProviderId: providerId,
      targetTitle: title, targetArtist: artist, targetUrl: string(target?.canonicalUrl) || null,
      matchState: match ? 'matched' : known.length > 1 || targetTracks.length > 1 ? 'ambiguous' : 'unresolved',
      tracks: match ? [match] : [], claimRevision: row.revision, pairKey,
      sourceTitleKey: connectionNameKey(row.title), sourceArtistKey: connectionArtistVariantKey(row.artist),
      targetTitleKey: connectionNameKey(title), targetArtistKey: connectionArtistVariantKey(artist),
    });
  }
  return edges;
}

export interface ConnectionLibraryPatch {
  factsRevision: number;
  edges: IndexedEdge[];
  claimIds?: readonly string[];
  summary: { edges: number; matched: number; ambiguous: number };
}

export function connectionRevision(db: Database.Database, kind: 'facts' | 'overview'): number {
  return (db.prepare(`SELECT ${kind} AS revision FROM sleeve_connection_revisions WHERE id = 1`)
    .get() as { revision: number }).revision;
}

export function buildConnectionLibraryPatch(db: Database.Database, claimIds?: readonly string[]): ConnectionLibraryPatch {
  const factsRevision = connectionRevision(db, 'facts');
  const edges = calculateLibraryConnections(db, claimIds);
  return { factsRevision, edges, claimIds, summary: { edges: edges.length,
    matched: edges.filter(edge => edge.matchState === 'matched').length,
    ambiguous: edges.filter(edge => edge.matchState === 'ambiguous').length } };
}

export function publishConnectionLibraryPatch(db: Database.Database, patch: ConnectionLibraryPatch,
  now = new Date().toISOString()): boolean {
  return db.transaction(() => {
    if (connectionRevision(db, 'facts') !== patch.factsRevision) return false;
    const retained = new Set(patch.edges.map(edge => edge.claimId));
    const remove = db.prepare('DELETE FROM sleeve_connection_edges WHERE claim_id=?');
    if (patch.claimIds) {
      for (const id of patch.claimIds) if (!retained.has(id)) remove.run(id);
    } else {
      for (const row of db.prepare('SELECT DISTINCT claim_id AS id FROM sleeve_connection_edges').all() as { id: string }[])
        if (!retained.has(row.id)) remove.run(row.id);
    }
    const upsert = db.prepare(`INSERT INTO sleeve_connection_edges
      (id,claim_id,claim_evidence,claim_revision,source_recording_id,source_local_track_id,relationship_type,target_kind,target_provider_id,
        target_title,target_artist,target_url,match_state,updated_at,source_title_key,target_title_key,source_artist_key,target_artist_key,pair_key)
      VALUES (?,?,'',?,?,?,?,'recording',?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET claim_evidence='',claim_revision=excluded.claim_revision,
        source_recording_id=excluded.source_recording_id,source_local_track_id=excluded.source_local_track_id,
        relationship_type=excluded.relationship_type,target_provider_id=excluded.target_provider_id,
        target_title=excluded.target_title,target_artist=excluded.target_artist,target_url=excluded.target_url,
        match_state=excluded.match_state,updated_at=excluded.updated_at,source_title_key=excluded.source_title_key,
        target_title_key=excluded.target_title_key,source_artist_key=excluded.source_artist_key,target_artist_key=excluded.target_artist_key,pair_key=excluded.pair_key
      WHERE (claim_revision,source_recording_id,source_local_track_id,relationship_type,target_provider_id,target_title,target_artist,
        target_url,match_state,source_title_key,target_title_key,source_artist_key,target_artist_key,pair_key)
      IS NOT (excluded.claim_revision,excluded.source_recording_id,excluded.source_local_track_id,excluded.relationship_type,
        excluded.target_provider_id,excluded.target_title,excluded.target_artist,excluded.target_url,excluded.match_state,
        excluded.source_title_key,excluded.target_title_key,excluded.source_artist_key,excluded.target_artist_key,excluded.pair_key)`);
    const deleteMatch = db.prepare(`DELETE FROM sleeve_connection_library_matches WHERE edge_id=? AND local_track_id IS NOT ?`);
    const saveMatch = db.prepare(`INSERT INTO sleeve_connection_library_matches(edge_id,local_track_id,recording_id,match_basis)
      VALUES (?,?,?,?) ON CONFLICT(edge_id,local_track_id) DO UPDATE SET
        recording_id=excluded.recording_id,match_basis=excluded.match_basis
      WHERE recording_id IS NOT excluded.recording_id OR match_basis IS NOT excluded.match_basis`);
    for (const edge of patch.edges) {
      upsert.run(edge.id, edge.claimId, edge.claimRevision, edge.sourceRecordingId, edge.sourceLocalTrackId, edge.type,
        edge.targetProviderId, edge.targetTitle, edge.targetArtist, edge.targetUrl, edge.matchState, now,
        edge.sourceTitleKey, edge.targetTitleKey, edge.sourceArtistKey, edge.targetArtistKey, edge.pairKey);
      const track = edge.tracks[0];
      deleteMatch.run(edge.id, track?.id ?? null);
      if (track) saveMatch.run(edge.id, track.id, track.recordingId, track.matchBasis);
    }
    return true;
  }).immediate();
}

/** Compatibility helper for small, synchronous callers. The station uses bounded work. */
export function reconcileLibraryConnections(db: Database.Database, now = new Date().toISOString()): ConnectionLibraryPatch['summary'] {
  const patch = buildConnectionLibraryPatch(db);
  publishConnectionLibraryPatch(db, patch, now);
  return patch.summary;
}

/** Shared read seam for Spark selection, the Graph and future connection skills. */
export function libraryConnectionsInDatabase(db: Database.Database, recordingId: string): LibraryConnection[] {
  const rows = db.prepare(`SELECT edge.id, edge.claim_id AS claimId, edge.source_recording_id AS sourceRecordingId,
      edge.relationship_type AS type, edge.target_kind AS targetKind,
      edge.target_provider_id AS targetProviderId, edge.target_title AS targetTitle,
      edge.target_artist AS targetArtist, edge.target_url AS targetUrl, edge.match_state AS matchState
    FROM sleeve_connection_edges edge JOIN sleeve_claims claim ON claim.id = edge.claim_id
    WHERE edge.source_recording_id=? AND edge.target_kind='recording' AND claim.enabled=1 AND ${connectionClaimCurrent(db)}
    ORDER BY edge.id`).all(recordingId) as Omit<LibraryConnection, 'tracks'>[];
  const matches = db.prepare(`SELECT track.local_track_id AS id, track.title, track.artist, track.album,
      match.recording_id AS recordingId, match.match_basis AS matchBasis
    FROM sleeve_connection_library_matches match JOIN sleeve_connection_library_tracks track ON track.local_track_id=match.local_track_id
    WHERE match.edge_id=? ORDER BY track.artist,track.title,track.local_track_id`);
  return rows.map((row) => {
    const tracks = matches.all(row.id) as ResolvedConnectionTrack[];
    return { ...row, tracks, matchState: row.matchState === 'matched' && !tracks.length ? 'unresolved' : row.matchState };
  });
}
export function libraryConnectionsForRecording(recordingId: string): LibraryConnection[] {
  return libraryConnectionsInDatabase(open(), recordingId);
}

export function connectionDirectionGuidance(type: LibraryConnectionType): string {
  return {
    samples: 'The current track samples the linked song. The linked song is the sample source.',
    sampled_in: 'The linked song samples the current track. The current track is the sample source.',
    cover_of: 'The current track is a cover version of the linked song.',
    covered_by: 'The linked song is a cover version of the current track.',
    writer: 'These recordings share the identified writer. This does not establish a cover or sample relationship.',
    producer: 'These recordings share the identified producer. This does not establish a cover or sample relationship.',
  }[type];
}
