// Why a track is suggested after another (broadcast/next-tracks.ts), in short
// phrases an operator reads beside the row. Every one is a fact the station
// holds: the tempo and key fit, the source that found the track, and when it
// last aired. None is a model's opinion, so none needs grounding.
//
// Pure: the read hands in what it knows and a missing fact is left out.

export interface NextTrackReason {
  kind: 'mix' | 'source' | 'airing';
  text: string;
}

// Worded for the desk, about the track in front of the operator. The listener
// labels (music/shortlist-presentation.ts) name the search instead, for a
// sentence in the booth log.
const SOURCE_REASONS: Record<string, string> = {
  similarSongs: 'By a related artist',
  similarArtistTracks: 'By a related artist',
  songsByGenre: "Fits the show's genre",
  songsByEra: "Fits the show's era",
  tracksByMood: 'Fits the mood',
  moodPlaylistTracks: 'From a playlist for this mood',
  tracksByEnergy: "Fits the show's energy",
  tracksLikeThis: 'Similar to the last track',
  tracksThatSoundLikeThis: 'Sounds like the last track',
  sonicSimilarTracks: 'Sounds like the last track',
  deepCuts: 'A deep cut',
  recentlyAdded: 'Recently added',
  starredSongs: 'A station favourite',
  listenerFavourites: 'Listeners liked it',
  randomSongs: 'A wildcard from the library',
  showPlaylistTracks: "From the show's playlist",
  showPoolTracks: "From the show's own tracks",
  frequentAlbums: 'From an album played often',
  moodWildcard: 'A change of mood',
  episodeArtistTracks: "By the episode's artist",
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** When it last aired. null when the station can't say. */
export function airingReason({ lastPlayedAtMs, neverAired, nowMs }: {
  lastPlayedAtMs: number | null; neverAired: boolean; nowMs: number;
}): string | null {
  if (lastPlayedAtMs == null) return neverAired ? 'Never played here' : null;
  const ago = Math.max(0, nowMs - lastPlayedAtMs);
  if (ago < HOUR_MS) return 'Played in the last hour';
  if (ago < DAY_MS) return `Last played ${count(Math.floor(ago / HOUR_MS), 'hour')} ago`;
  return `Last played ${count(Math.floor(ago / DAY_MS), 'day')} ago`;
}

export function nextTrackReasons({ mix, source, ...airing }: {
  /** mix-fit.whyOf for the pair; null when either track isn't analysed. */
  mix: string | null;
  /** The discovery source that first found the track. */
  source: string | null;
  lastPlayedAtMs: number | null;
  /** The station has a play history and this track is not in it. */
  neverAired: boolean;
  nowMs: number;
}): NextTrackReason[] {
  const texts: Array<[NextTrackReason['kind'], string | null | undefined]> = [
    ['mix', mix],
    ['source', source ? SOURCE_REASONS[source] : null],
    ['airing', airingReason(airing)],
  ];
  return texts.flatMap(([kind, text]) => (text ? [{ kind, text }] : []));
}

/** The first two reasons on one line. */
export function whyLine(reasons: readonly NextTrackReason[]): string {
  return reasons.slice(0, 2).map(r => r.text).join(' · ');
}
