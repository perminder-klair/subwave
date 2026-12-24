// The public `GET /now-playing/peaks` read (routes/now-playing-peaks.ts): its
// query and its answer. Mirrored into the web bundle, so a player and the
// controller read one definition of each. The admin read's range
// (routes/library/peaks.ts) is here too.
import { z } from 'zod';

// A Subsonic id is opaque; the bound only keeps a query from carrying a novel.
export const PEAKS_SONG_ID_MAX = 200;

// `songId` names the track the player is showing: the on-air track, one of the
// plays just before it, or the one up next. Absent means the on-air track.
// `n` is left to the route's barCount(), which reads a value that is not a
// number as the default, as the admin read does: never an error.
export const nowPlayingPeaksQuerySchema = z.object({
  songId: z.string().trim().min(1).max(PEAKS_SONG_ID_MAX).optional(),
});

// Whole milliseconds into the file, as a query string carries them; an empty
// value reads as absent. Unlike `n`, a bad one is refused: guessing at a range
// would draw the wrong part of the track.
const PEAKS_MS_MESSAGE = 'must be a whole number of milliseconds';
const peaksMsQuery = z.preprocess(
  v => (v === '' ? undefined : v),
  z.string(PEAKS_MS_MESSAGE)
    .regex(/^\d{1,9}$/, PEAKS_MS_MESSAGE)
    .transform(Number)
    .optional(),
);

// The admin's `GET /library/track/:id/peaks` range: `from` absent is the
// start, `to` absent is the end, and with both absent there is no range: only
// a request that names one can answer on the `rms` scale. `n` is left to the route, as above.
export const trackPeaksQuerySchema = z.object({
  from: peaksMsQuery,
  to: peaksMsQuery,
}).refine(q => q.to === undefined || q.to > (q.from ?? 0), { message: 'must be after from', path: ['to'] });

// Why a track has no bars (music/track-peaks.ts PeaksUnavailable). A reason
// this client does not know still reads as "no bars".
export const PEAKS_UNAVAILABLE_REASONS = ['not-measured', 'no-curve', 'too-short'] as const;

// Which of the plays a listener may ask about this one is. `next` has not aired:
// its cues are the queue's forecast until it does, so ask again once it is on air.
// A value this client does not know reads as `next`, the one that asks again,
// never as a final answer.
export const PEAKS_PLAYS = ['on-air', 'recent', 'next'] as const;

export const nowPlayingPeaksSchema = z.object({
  id: z.string(),
  play: z.enum(PEAKS_PLAYS).catch('next'),
  // n bars from 0 to 1 across the WHOLE file, 0 to durationMs; null when the
  // track has none (`reason` says why), so the player keeps its stand-in.
  peaks: z.array(z.number()).nullable(),
  reason: z.enum(PEAKS_UNAVAILABLE_REASONS).optional().catch(undefined),
  durationMs: z.number().optional(),
  // What a bar measures. Draw only the scales you know.
  scale: z.string().optional(),
  // The span of the file this play airs, in file time. The listener's clock
  // (elapsed since now-playing's start) is file time less cueInMs; null means
  // the file's own start or end.
  cueInMs: z.number().nullable().optional(),
  cueOutMs: z.number().nullable().optional(),
});

export type NowPlayingPeaks = z.infer<typeof nowPlayingPeaksSchema>;
