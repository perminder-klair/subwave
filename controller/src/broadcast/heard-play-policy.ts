// Which plays a listener may ask about by id, and where in the file each one's
// clock runs. Shared by the listener routes that answer per track:
// GET /lyrics/current (routes/lyrics.ts), GET /now-playing/peaks
// (routes/now-playing-peaks.ts) and /like (routes/likes.ts).
//
// A listener hears the stream a buffer behind the live edge, so a player names
// the track it is showing, and the station accepts the on-air track or one of
// the few plays just before it. Answering only for the live edge left a player
// opened in a song's last `bufferSeconds` asking about a track the live edge
// had already left, which no retry could fix. Every one of these plays is
// already public on GET /state; anything else is refused, so a listener cannot
// walk the library by id.
//
// Pure: no queue, library or settings imports.

// Plays a listener can still be hearing besides the one on air. The player
// caps its buffer offset at 60s, and a track shorter than that can pass inside
// it, so one is not enough.
const RECENT_PLAYS = 3;

export interface PlayRecord {
  track?: { id?: string | null } | null;
  cueInSec?: number;
  cueOutSec?: number;
  stemSeam?: boolean;
  stemCueInSec?: number;
  source?: string;
  sent?: boolean;
}

// The play `songId` names among those a listener can be hearing: the queue's
// record of it (null when it is on air with no record yet), or undefined when
// it is none of them.
export function heardPlay<T extends PlayRecord>(
  songId: string,
  onAirId: string | null,
  current: T | null,
  history: readonly T[],
): T | null | undefined {
  if (songId === onAirId) return current?.track?.id === songId ? current : null;
  // `current` counts too. The watcher moves it with now-playing at an ordinary
  // change, but it stays on the play just left while now-playing names no song
  // (Stop stream removes the file) or one whose queue row is not sent yet (a
  // blend's clip that airs first, queue.onTrackStarted).
  return [current, ...history.slice(0, RECENT_PLAYS)].find((p) => p?.track?.id === songId) ?? undefined;
}

export type ListenerPlayWhen = 'on-air' | 'recent' | 'next';

// heardPlay, widened by the one play a player may fetch ahead: the first row
// of `upcoming`, the track the queue airs next (also on GET /state). Only the
// first: the rest of the order can still move under an edit, and a player
// needs nothing past the next seam. A coast play has no row, so the track the
// auto playlist airs next is never known here.
//
// A row not sent yet answers with no record (`play: null`), like an on-air
// track with none: the drain stamps its cues only as it hands the row to the
// mixer, so until then the cue helpers ask the trim policy, a forecast. Doing
// that here, not in cueInFor, keeps cueInFor the rule /lyrics/current had.
export function listenerPlay<T extends PlayRecord>(
  songId: string,
  onAirId: string | null,
  current: T | null,
  history: readonly T[],
  upcoming: readonly T[],
): { play: T | null; when: ListenerPlayWhen } | undefined {
  const heard = heardPlay(songId, onAirId, current, history);
  if (heard !== undefined) return { play: heard, when: songId === onAirId ? 'on-air' : 'recent' };
  const next = upcoming[0];
  if (next?.track?.id === songId && songId !== onAirId) return { play: next.sent ? next : null, when: 'next' };
  return undefined;
}

// Whether the queue has a record of this play's cue points: the drain stamps
// them as it hands the row to the mixer. An auto-playlist play never has one:
// its playlist line carried the trim policy's.
function stamped(play: PlayRecord | null): play is PlayRecord {
  return !!play && play.source !== 'auto';
}

// Where in the file the listener's clock for this play starts. That clock is
// now-playing's start, so:
//   - a play brought in by a stem clip starts inside the clip, which airs under
//     the track's own title and plays its head. Its stamped cueInSec is where
//     the real file resumes AFTER the clip, so the clock began the clip's
//     seconds (`clipHeadSec`, queue.stemClipsOf) before that: at byte 0 for a
//     clip rendered from the track's top, well into the file for one that
//     brings it in late. Null, the file's start, when the clip was not measured
//     or plays the head slowed.
//   - any other drained play starts at the cue the queue stamped, the one
//     Liquidsoap got.
//   - an auto-playlist play, or no record at all (listenerPlay gives a row not
//     sent yet none), has no stamped cue, so the trim policy is asked, as
//     /now-playing does. For an unsent row that is a forecast: the drain may
//     still add a cue of its own.
export function cueInFor(play: PlayRecord | null, policyCueInSec: () => number | null, clipHeadSec = 0): number | null {
  if (!stamped(play)) return policyCueInSec();
  if (!play.stemSeam) return play.cueInSec ?? null;
  const resumes = play.cueInSec ?? play.stemCueInSec;
  return resumes != null && clipHeadSec > 0 && resumes > clipHeadSec ? resumes - clipHeadSec : null;
}

// Where in the file the play ends, null for the file's own end. A drained play
// ends at the cue the queue stamped (the trim, a length cap, a show-boundary
// fade or a blend's exit, whichever comes first); otherwise the trim policy's,
// on the same terms as cueInFor. This is the file's last aired second, under
// the crossfade too: a grid cross (`gridCrossSec`) only shortens how long the
// exit overlaps the next track (queue/pure.ts exitOverlapSec), never where the
// file stops, so it never moves this cue. A play that leaves in a stem clip
// carries on in it for `clipTailSec` past its own cue.
export function cueOutFor(play: PlayRecord | null, policyCueOutSec: () => number | null, clipTailSec = 0): number | null {
  if (!stamped(play)) return policyCueOutSec();
  return play.cueOutSec != null ? play.cueOutSec + clipTailSec : null;
}
