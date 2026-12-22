import { z } from 'zod';
import { createHash } from 'node:crypto';
import * as db from './library-db.js';
import * as library from './library.js';
import * as subsonic from './subsonic.js';
import * as settings from '../settings.js';
import * as blocklist from './blocklist.js';
import { preparationArtistSchema, preparationTrackSchema, type PreparationTrack } from '../schemas/show-preparation.js';
import { resolveExcludedPlaylistIds, resolveShowPlaylistPool } from './show-playlist.js';
import { applyStrictLocks } from './show-filter.js';
import { excludesExplicit, withoutExplicit } from './explicit-policy.js';
import type { EnforcedFilters } from './filter-coverage-policy.js';
import { closedSetFilters } from './show-recency.js';
import { applyTrackFloor } from './track-floor.js';
import { applyKnownTrackCeiling } from './track-duration.js';
import { mapPool } from '../util/async-pool.js';
import { trackKey } from './recency.js';
import { creditsArtist, songCredit } from './artist-credit.js';

export interface ArtistEpisodeSource {
  kind: 'artist'; identity: string;
  artist: { id: string; name: string };
  tracks: PreparationTrack[];
  ids: Set<string>;
  // When this airing of the episode began (the preparation occurrence's
  // startsAt, epoch ms). The hard no-repeat guard holds what the airing has
  // played since then (#2320); absent = unknown.
  airingStartedAt?: number;
  // The show's mood, energy and vocal filters as judged on this episode's own
  // tracks (show-recency.closedSetFilters, #2709): what these tracks were
  // filtered by, and what both pick paths lock their searches with while the
  // episode steers (show-recency.pickFilters), so the episode and the DJ's
  // searches never disagree. Null when the show is not strict.
  enforced: EnforcedFilters | null;
}
const catalogues = new Map<string, { at: number; artist: ArtistEpisodeSource['artist']; tracks: PreparationTrack[] }>();
type EpisodeShow = NonNullable<ReturnType<typeof settings.resolveActiveShow>>;

export function intersectEpisodeSource<T extends { id?: string | null }>(tracks: T[], source: ArtistEpisodeSource | null): T[] {
  return source ? tracks.filter(t => !!t.id && source.ids.has(t.id)) : tracks;
}

export async function resolveArtistEpisodeSource(artistId: string, show: EpisodeShow, identity: string): Promise<ArtistEpisodeSource> {
  await library.load();
  let catalogue = catalogues.get(artistId);
  if (!catalogue || Date.now() - catalogue.at > 60_000) {
    const artist = preparationArtistSchema.parse(await subsonic.getArtist(artistId));
    if (artist.id !== artistId) throw new Error('The preparation artist is not in this library');
    const mirror = db.artistCatalogue(artistId, artist.album.map(album => album.id));
    const mirrored = mirror.tracks;
    const expected = artist.album.reduce((n, album) => n + (album.songCount ?? 0), 0);
    // Walked rows: like with like, the rows the mirror holds on the artist's
    // albums against the songs Navidrome counts there. Any row it needs without
    // album_artist_id (not walked since the column arrived) cannot be judged,
    // so the rule before it stands, the artist's own rows against that count,
    // and an upgraded station never does worse than before its next walk.
    // Before the walk, only the artist's own rows count, as they did: a row the
    // mirror holds only through a walked album_artist_id (a Trio record) must
    // not make up for an own song the mirror never reached.
    const covers = mirror.unwalked === 0 ? mirror.onAlbums >= expected
      : mirrored.filter(track => track.artistId === artistId).length >= expected;
    let tracks: PreparationTrack[];
    if (expected > 0 && artist.album.every(a => a.songCount != null) && covers) {
      tracks = mirrored;
    } else {
      if (artist.album.length > 128) throw new Error('Artist catalogue is too large to fetch before playback; run Library → Reconcile so the library mirror can answer it');
      const albums = await mapPool(artist.album, 4, async album => {
        const songs = z.array(preparationTrackSchema).parse(await subsonic.getAlbum(album.id));
        return songs.filter(song => creditsArtist(songCredit(song, album), artistId));
      });
      // The albums cover the records the artist is an album artist on; the
      // mirror adds the tracks credited first to them on someone else's record,
      // which getArtist does not list, so those survive either path (#2333).
      // Both sides keep creditsArtist's set, so the merge adds no other kind.
      const byId = new Map<string, PreparationTrack>();
      for (const track of [...albums.flat(), ...mirrored]) if (!byId.has(track.id)) byId.set(track.id, track);
      tracks = [...byId.values()];
    }
    catalogue = { at: Date.now(), artist: { id: artist.id, name: artist.name }, tracks };
    catalogues.set(artistId, catalogue);
    if (catalogues.size > 32) { const oldest = catalogues.keys().next().value; if (oldest) catalogues.delete(oldest); }
  }
  let tracks = blocklist.rejectBlocked(catalogue.tracks.filter(track => !subsonic.isStationArchive(track)));
  const excluded = await resolveExcludedPlaylistIds(show);
  if (show.playlistStrict && show.playlistIds.length) {
    const playlist = await resolveShowPlaylistPool(show);
    if (!playlist) throw new Error('The strict playlist could not be resolved for this artist episode');
    // Judged on the whole catalogue, so the reason names the playlist only when
    // it is the cause, not an exclusion or the blocklist that emptied it.
    if (catalogue.tracks.length && !catalogue.tracks.some(t => playlist.ids.has(t.id))) {
      throw new Error("None of this artist's tracks are in the show's playlists");
    }
    tracks = tracks.filter(t => playlist.ids.has(t.id));
  }
  // The mood, energy and vocal filters apply only when enough of the episode's
  // own tracks carry the data (#2709), judged here: after the strict playlist,
  // which is what the episode can draw from, and before the exclusions and a
  // clean show, as the pick paths judge a show before both. The never-starve
  // locks alone skip a filter that matches nothing but still cut an episode to
  // its one tagged track.
  const genres = show.filtersStrict
    ? (await Promise.all(show.genres.map(g => subsonic.resolveGenreName(g)))).filter((g): g is string => typeof g === 'string')
    : [];
  const enforced = closedSetFilters(show, tracks, library.candidateFilterTracksByIds, genres);
  if (excluded) tracks = tracks.filter(t => !excluded.has(t.id));
  // Before the never-starve locks, so a lock that found only tagged tracks is
  // the one that gives way. Hard: an episode with nothing clean stands down below.
  tracks = withoutExplicit(tracks, excludesExplicit(show));
  if (enforced) {
    tracks = applyStrictLocks(tracks, { genres, eras: show.eras, ...enforced }, { starve: false });
  }
  tracks = applyTrackFloor(applyKnownTrackCeiling(tracks, settings.effectiveTrackLengthLimits(show).selectionMaxSec), settings.effectiveMinTrackSec(show), { starve: true });
  const seen = new Set<string>();
  tracks = tracks.filter(t => { const key = trackKey(t); if (seen.has(key)) return false; seen.add(key); return true; });
  if (!tracks.length) throw new Error('No playable songs remain for the prepared artist and show rules');
  const ids = new Set(tracks.map(t => t.id));
  const revision = createHash('sha256').update(JSON.stringify([...ids].sort())).digest('hex').slice(0, 16);
  return { kind: 'artist', identity: `${identity}:${revision}`, artist: catalogue.artist, tracks, ids, enforced };
}

export async function randomLibraryArtist({ minDistinctTracks = 2 }: { minDistinctTracks?: number } = {}): Promise<{ id: string; name: string } | null> {
  await library.load();
  const mirrored = db.artistIdentities(Math.max(1, minDistinctTracks));
  const artists = await subsonic.getLibraryArtists();
  if (!artists.length) return null;
  const indexedIds = new Set(artists.map(artist => artist.id));
  const eligible = mirrored.filter(artist => indexedIds.has(artist.id));
  if (eligible.length) return eligible[Math.floor(Math.random() * eligible.length)];
  const remaining = artists.slice();
  for (let n = 0; n < Math.min(5, artists.length); n++) {
    const [artist] = remaining.splice(Math.floor(Math.random() * remaining.length), 1);
    const full = preparationArtistSchema.parse(await subsonic.getArtist(artist.id));
    if (full.album.reduce((count, album) => count + (album.songCount ?? 0), 0) >= minDistinctTracks) return { id: full.id, name: full.name };
  }
  return null;
}
