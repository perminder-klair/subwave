// `GET /now-playing/peaks?n=120&songId=…` (public, station-gated on a private
// station, #2585): the bars a listener's player draws under its seek bar for
// the track it is playing, so it shows the track's real shape rather than one
// invented from its id.
//
// The bars are the admin read's (`GET /library/track/:id/peaks`,
// routes/library/peaks.ts), from the same rule (music/track-peaks.ts): one
// indexed row and a parse, no decode. A track the whole-file pass has not read
// answers 200 `{ peaks: null, reason }`, so the player keeps its stand-in.
//
// What differs from the admin read:
//   - Scope. It answers only for a play a listener can be hearing or is about
//     to: the on-air track, one of the plays just before it, or the first row
//     up next (broadcast/heard-play-policy.ts). Anything else is a 409, so a
//     listener cannot walk the library by id, and a never-play track the
//     station is not airing never answers here.
//   - The play's span. The bars cover the whole file, as the admin's do, and
//     `cueInMs`/`cueOutMs` say which part of it this play airs (the trim, a
//     length cap, a show-boundary fade or a blend's exit), so a player lines
//     its playhead up with what is heard: the listener's clock is file time
//     less cueInMs. For the row up next they are the queue's forecast until it
//     airs (`play: 'next'`).
//   - Caching. The answer is the same for the length of a play, so it carries
//     an ETag and a player that asks again gets a 304. It is `private`, never
//     kept by a shared cache, because a private station gates it, and
//     `no-cache`, because an up-next row's cues can still move before it airs.
import express from 'express';
import { queue } from '../broadcast/queue.js';
import * as library from '../music/library.js';
import * as db from '../music/library-db.js';
import { resolveSilenceTrim } from '../music/silence-trim.js';
import { barCount, trackPeaks } from '../music/track-peaks.js';
import { requireStationAuth } from '../middleware/station-auth.js';
import { cueInFor, cueOutFor, listenerPlay } from '../broadcast/heard-play-policy.js';
import { nowPlayingPeaksQuerySchema } from '../schemas/peaks.js';

export const router = express.Router();

const toMs = (sec: number | null): number | null =>
  typeof sec === 'number' && Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : null;

router.get('/now-playing/peaks', requireStationAuth, async (req, res) => {
  const query = nowPlayingPeaksQuerySchema.safeParse(req.query ?? {});
  if (!query.success) return res.status(400).json({ error: 'songId must be a track id' });
  try {
    const nowPlaying = await queue.getNowPlaying();
    const onAirId = nowPlaying?.subsonic_id ? String(nowPlaying.subsonic_id) : null;
    const songId = query.data.songId ?? onAirId;
    if (!songId) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(409).json({ error: 'Nothing is on air', songId: null });
    }

    const found = listenerPlay(songId, onAirId, queue.current, queue.history, queue.upcoming);
    if (!found) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(409).json({ error: 'That track is not on air', songId: onAirId });
    }

    await library.load();
    const src = db.trackPeaksSource(songId);
    if (!src) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).json({ error: 'this track is not in the library' });
    }

    const answer = trackPeaks(src, barCount(req.query.n));
    res.setHeader('Cache-Control', 'private, no-cache');
    if (answer.peaks === null) return res.json({ id: songId, play: found.when, ...answer });

    // Asked only for a play with no stamped cue (auto playlist, or not sent).
    let trim: { cueInSec: number | null; cueOutSec: number | null } | undefined;
    const policy = () => (trim ??= resolveSilenceTrim(library.get(songId)));
    const clips = found.play ? queue.stemClipsOf(found.play) : null;
    res.json({
      id: songId,
      play: found.when,
      ...answer,
      cueInMs: toMs(cueInFor(found.play, () => policy().cueInSec, clips?.headSec)),
      cueOutMs: toMs(cueOutFor(found.play, () => policy().cueOutSec, clips?.tailSec)),
    });
  } catch (err) {
    queue.log('error', `/now-playing/peaks failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ error: 'internal error' });
  }
});
