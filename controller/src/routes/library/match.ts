// `POST /library/match`: which library track each of a DJ's tracks is, by name
// and length (music/track-match.ts). It only reads; it is a POST because a
// crate does not fit in an address.
//
// likeCount and likedByOperator are stamped here, as Browse stamps them: they
// are admin-listing facts (music.md, #2465).
import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import * as library from '../../music/library.js';
import * as likes from '../../broadcast/likes.js';
import { matchTracks } from '../../music/track-match.js';
import { trackMatchSchema, type TrackMatchAsk } from '../../schemas/track-match.js';

export const router = express.Router();

router.post('/library/match', requireAdmin, validateBody(trackMatchSchema), async (req, res) => {
  try {
    await library.load();
    await likes.load();
    const matches = await matchTracks((req.body as { tracks: TrackMatchAsk[] }).tracks);
    const liked = <T extends { id: string }>(track: T) => likes.annotate([track])[0]!;
    res.json({
      library: library.stats().mirrorTotal ?? 0,
      tracks: matches.map(m => {
        if (m.match === 'sure') return { ...m, track: liked(m.track) };
        if (m.match === 'likely') return { ...m, candidates: m.candidates.map(c => ({ ...c, track: liked(c.track) })) };
        return m;
      }),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
