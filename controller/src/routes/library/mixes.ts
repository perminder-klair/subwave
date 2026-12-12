// The operator Library's Mixes list: `GET /library/mixes?after=<trackId>`
// answers what plays well after that track, ranked by tempo and key
// (music/library-mixes.ts over music/mix-fit.ts, the station's own mix score
// in five bands). A client names the target; by default the desktop player
// follows the last track in the on-air queue.
//
// likeCount and likedByOperator are stamped here, as Browse stamps them: they
// are admin-listing facts, and the rows' mapper is shared with pick paths
// (music.md, #2465).
import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import * as library from '../../music/library.js';
import * as likes from '../../broadcast/likes.js';
import { MIXES_DEFAULT_LIMIT, MIXES_MAX_LIMIT, mixesAfter } from '../../music/library-mixes.js';
import { parseIntSafe } from './params.js';

export const router = express.Router();

router.get('/library/mixes', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const after = typeof req.query?.after === 'string' ? req.query.after.trim() : '';
    if (!after) return res.status(400).json({ error: 'after is required: the id of the track to mix out of' });
    const limit = Math.min(Math.max(parseIntSafe(req.query?.limit, MIXES_DEFAULT_LIMIT), 1), MIXES_MAX_LIMIT);
    const answer = mixesAfter(after, limit);
    if (!answer) return res.status(404).json({ error: 'this track is not in the library' });
    await likes.load();
    const [target] = likes.annotate([answer.target]);
    res.json({ ...answer, target, rows: likes.annotate(answer.rows) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
