// Air-path adapter: use metadata already in memory/SQLite, never fetch media.
//
// The one length ladder: the track object's own length (Subsonic picks carry
// it), its library row's when it carries none, and then the decoded length
// when the source overstates it (music/measured-length-policy.ts). The length
// cap, the cap's cue-out, the drain's boundary check and every queue forecast
// (queue.playableSecOf) read it, so they agree on one figure.
import * as library from './library.js';
import { trackLengthSeconds, type LengthTrack } from './track-floor.js';
import { aboveTrackCeiling } from './track-ceiling.js';
import { believedLengthSec } from './measured-length-policy.js';

type DurationTrack = LengthTrack & { id?: string | null; duration_sec?: number | null };

export function knownTrackLengthSeconds(track: DurationTrack): number | null {
  const listed = trackLengthSeconds(track)
    ?? trackLengthSeconds({ duration: track.duration_sec })
    ?? (track.id ? trackLengthSeconds(library.get(track.id)) : null);
  if (listed == null || !track.id) return listed;
  return believedLengthSec(listed, library.decodedDurationMs(track.id));
}

export function aboveKnownTrackCeiling(track: DurationTrack, maxSec: number | null | undefined): boolean {
  return !!maxSec && aboveTrackCeiling({ duration: knownTrackLengthSeconds(track) }, maxSec);
}

export function applyKnownTrackCeiling<T extends DurationTrack>(tracks: T[], maxSec: number | null | undefined): T[] {
  return tracks.filter(track => !aboveKnownTrackCeiling(track, maxSec));
}
