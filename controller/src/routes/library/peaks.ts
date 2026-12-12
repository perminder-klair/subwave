// `GET /library/track/:id/peaks?n=200` (admin): the bars a client draws under
// its preview seek bar, `{ id, peaks: number[], durationMs, scale }` with each
// bar from 0 to 1 and `scale: 'loudness'` naming what a bar measures. They
// are read off the loudness curve the whole-file pass stored
// (music/track-peaks.ts has the rule and why): one indexed row, no decode, no
// call to the analyzer or the music server. A track that pass has not read
// answers 200 `{ id, peaks: null, reason }`, so a client keeps its plain seek
// bar; 404 is only for an id the library does not hold.
//
// Like the preview itself, this is the operator's own view: a never-play track
// still answers.
import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import * as db from '../../music/library-db.js';
import { barCount, trackPeaks } from '../../music/track-peaks.js';

export const router = express.Router();

router.get('/library/track/:id/peaks', requireAdmin, (req, res) => {
  try {
    const id = String(req.params.id);
    const src = db.trackPeaksSource(id);
    if (!src) return res.status(404).json({ error: 'this track is not in the library' });
    res.json({ id, ...trackPeaks(src, barCount(req.query.n)) });
  } catch (err) {
    console.error('[library] track peaks read failed:', err.message);
    res.status(500).json({ error: 'Could not read the track peaks' });
  }
});
