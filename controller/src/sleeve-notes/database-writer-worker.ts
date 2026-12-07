import { retainGeniusResultInBatches } from './research-repository.js';
import { advanceSeriesLibraryScan, observeSeriesLibraryAlbum, retainLibrarySeriesClaims, retainMusicBrainzSeriesSnapshot } from './research-repository.js';
import { reconcileProvisionalArtists } from './artist-identity.js';
import { expandGeniusSamples, registerGeniusTraversal } from './genius-traversal.js';
import { cacheConnectionLibraryTracks, connectionNameKey } from './library-connections.js';
import { open } from './db.js';
import type { RecordingForGenius } from './research-repository.js';
import type { SleeveProviderResult } from './provider.js';
import type { ConnectionLibraryTrack } from './library-connections.js';
import type { DefaultMusicBrainzSeries } from './musicbrainz-series-catalog.js';
import type { MusicBrainzSeriesSnapshot } from '../music/musicbrainz.js';

type Request = { id: number; kind: 'persist'; recording: RecordingForGenius; result: SleeveProviderResult }
  | { id: number; kind: 'expand'; recordingId: string }
  | { id: number; kind: 'connection-album'; album: { id: string; name?: string; musicBrainzId?: string }; songs: Array<{ id: string; musicBrainzId?: string }>; tracks: ConnectionLibraryTrack[]; generation: string; nextOffset: number }
  | { id: number; kind: 'finish-connection-scan'; generation: string; completedAt: string; runAfter: string }
  | { id: number; kind: 'series-album'; localAlbumId: string; releaseGroupMbid: string | null; songs: Array<{ id: string; musicBrainzId: string | null }>; album: { id: string; name?: string; musicBrainzId?: string }; albumSongs: Array<{ id: string; musicBrainzId?: string }>; scanOffset: number | null }
  | { id: number; kind: 'series-snapshot'; series: DefaultMusicBrainzSeries; snapshot: MusicBrainzSeriesSnapshot }
  | { id: number; kind: 'artist-repair'; cursor: string }
  | { id: number; kind: 'brain-artists'; artists: Array<{ id: string; name: string }>; completedAt: string };

process.on('disconnect', () => process.exit(0));
let queue = Promise.resolve();

process.on('message', (message: Request) => {
  queue = queue.then(async () => {
    const started = performance.now();
    let result: unknown;
    let detail = '';
    if (message.kind === 'persist') {
      await retainGeniusResultInBatches(message.recording, message.result);
      registerGeniusTraversal(message.recording, message.result);
      detail = ` (${message.result.credits.length + message.result.relationships.length} facts)`;
    } else if (message.kind === 'expand') {
      result = expandGeniusSamples(message.recordingId);
    } else if (message.kind === 'connection-album') {
      const db = open();
      db.transaction(() => {
        observeSeriesLibraryAlbum(db, message.album, message.songs, false, message.generation);
        cacheConnectionLibraryTracks(db, message.tracks, message.generation);
        db.prepare('UPDATE sleeve_connection_library_scan SET album_offset = ?, run_after = NULL WHERE id = 1').run(message.nextOffset);
      })();
    } else if (message.kind === 'finish-connection-scan') {
      const db = open();
      db.transaction(() => {
        db.prepare(`DELETE FROM sleeve_connection_library_matches WHERE local_track_id IN (
          SELECT local_track_id FROM sleeve_connection_library_tracks WHERE scan_generation <> ?)`).run(message.generation);
        db.prepare('DELETE FROM sleeve_connection_library_tracks WHERE scan_generation <> ?').run(message.generation);
        db.prepare('DELETE FROM sleeve_series_library_albums WHERE scan_generation IS NOT ?').run(message.generation);
        db.prepare(`UPDATE sleeve_connection_library_scan SET album_offset = 0, completed_at = ?, run_after = ? WHERE id = 1`)
          .run(message.completedAt, message.runAfter);
      })();
    } else if (message.kind === 'series-album') {
      const db = open();
      result = db.transaction(() => {
        const linked = retainLibrarySeriesClaims({ localAlbumId: message.localAlbumId,
          releaseGroupMbid: message.releaseGroupMbid, songs: message.songs });
        observeSeriesLibraryAlbum(db, message.album, message.albumSongs, true);
        if (message.scanOffset !== null) advanceSeriesLibraryScan(message.scanOffset);
        return linked;
      })();
    } else if (message.kind === 'series-snapshot') {
      result = retainMusicBrainzSeriesSnapshot(message.series, message.snapshot);
    } else if (message.kind === 'artist-repair') {
      result = reconcileProvisionalArtists(open(), message.cursor);
    } else {
      const db = open();
      const unique = new Map(message.artists.map(artist => [artist.id, artist]));
      if (unique.size !== message.artists.length) throw new Error('Navidrome returned duplicate artist identities. The previous map has been kept.');
      const existing = (db.prepare('SELECT COUNT(*) AS count FROM sleeve_connection_library_artists').get() as { count: number }).count;
      if (!unique.size && existing) throw new Error('Navidrome returned an empty artist index. The previous map has been kept.');
      db.transaction(() => {
        const remove = db.prepare('DELETE FROM sleeve_connection_library_artists WHERE local_artist_id = ?');
        for (const row of db.prepare('SELECT local_artist_id AS id FROM sleeve_connection_library_artists').all() as Array<{ id: string }>) {
          if (!unique.has(row.id)) remove.run(row.id);
        }
        const insert = db.prepare(`INSERT INTO sleeve_connection_library_artists (local_artist_id, name, name_key) VALUES (?, ?, ?)
          ON CONFLICT(local_artist_id) DO UPDATE SET name=excluded.name, name_key=excluded.name_key
          WHERE name IS NOT excluded.name OR name_key IS NOT excluded.name_key`);
        for (const artist of unique.values()) insert.run(artist.id, artist.name, connectionNameKey(artist.name));
        db.prepare(`INSERT INTO sleeve_connection_artist_population (id, completed_at) VALUES (1, ?)
          ON CONFLICT(id) DO UPDATE SET completed_at = excluded.completed_at`).run(message.completedAt);
      })();
      result = unique.size;
    }
    const elapsed = Math.round(performance.now() - started);
    if (elapsed >= 100) console.warn(`[sleeve-notes] Database writer ${message.kind}: ${elapsed}ms${detail}`);
    process.send?.({ id: message.id, result });
  }).catch(error => {
    process.send?.({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  });
});
