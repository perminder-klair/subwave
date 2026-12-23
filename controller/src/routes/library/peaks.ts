// `GET /library/track/:id/peaks?n=200&from=60000&to=75000` (admin): the bars a client draws under
// its preview seek bar, `{ id, peaks: number[], durationMs, scale }` with each
// bar from 0 to 1 and `scale: 'loudness'` naming what a bar measures. They
// are read off the loudness curve the whole-file pass stored
// (music/track-peaks.ts has the rule and why): one indexed row, no decode, no
// call to the analyzer or the music server. A track that pass has not read
// answers 200 `{ id, peaks: null, reason }`, so a client keeps its plain seek
// bar; 404 is only for an id the library does not hold.
//
// `from`/`to` (ms, either alone will do) take a stretch of the track. A request
// that names one and wants more bars than the curve has points there is drawn
// from the 25 ms levels (`scale: 'rms'`) when the track has them. One without a
// range is always the loudness answer, whatever its `n`; from=0 is the whole
// track as a range. 400 for a range that is not one.
//
// Like the preview itself, this is the operator's own view: a never-play track
// still answers.
import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import * as db from '../../music/library-db.js';
import { PeaksRangeError, barCount, detailedTrackPeaks } from '../../music/track-peaks.js';
import { trackPeaksQuerySchema } from '../../schemas/peaks.js';
import { firstMessage } from '../../util/zod-error.js';

export const router = express.Router();

router.get('/library/track/:id/peaks', requireAdmin, (req, res) => {
  const query = trackPeaksQuerySchema.safeParse(req.query ?? {});
  if (!query.success) return res.status(400).json({ error: firstMessage(query.error) });
  const { from, to } = query.data;
  const range = from === undefined && to === undefined ? null : { fromMs: from ?? 0, toMs: to ?? null };
  try {
    const id = String(req.params.id);
    const src = db.trackPeaksSource(id);
    if (!src) return res.status(404).json({ error: 'this track is not in the library' });
    res.json({ id, ...detailedTrackPeaks(src, barCount(req.query.n), range, () => db.getFineLevels(id)) });
  } catch (err) {
    if (err instanceof PeaksRangeError) return res.status(400).json({ error: err.message });
    console.error('[library] track peaks read failed:', err.message);
    res.status(500).json({ error: 'Could not read the track peaks' });
  }
});
