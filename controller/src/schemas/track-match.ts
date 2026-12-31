// POST /library/match: a DJ's list of tracks, to be found in the library
// (music/track-match.ts). Only what a playlist file says of a track, never a
// file path.
import { z } from 'zod';

export const TRACK_MATCH_MAX = 500;
/** Longer text is cut, not refused: a file's tags can hold anything. */
export const TRACK_MATCH_TEXT_MAX = 300;

const trackMatchText = z
  .string({ error: 'must be text' })
  .nullish()
  .transform((v) => (v ?? '').trim().slice(0, TRACK_MATCH_TEXT_MAX));

export const trackMatchSchema = z.object(
  {
    tracks: z
      .array(
        z.object(
          {
            title: trackMatchText.refine((v) => v !== '', 'is required'),
            artist: trackMatchText,
            album: trackMatchText,
            // 0 is how DJ software writes a length it doesn't know.
            durationSec: z
              .number({ error: 'must be a number of seconds' })
              .min(0, 'must not be negative')
              .nullish()
              .transform((v) => v || null),
          },
          { error: 'must be an object' },
        ),
        { error: 'must be a list of tracks' },
      )
      .min(1, 'needs at least one track')
      .max(TRACK_MATCH_MAX, `takes at most ${TRACK_MATCH_MAX} tracks a call`),
  },
  { error: 'a body with tracks is required' },
);

export type TrackMatchAsk = z.output<typeof trackMatchSchema>['tracks'][number];
