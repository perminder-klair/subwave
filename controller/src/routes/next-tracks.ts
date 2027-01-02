// `GET /dj/next-tracks?limit=`: the best few tracks to follow the end of the
// queue, from the DJ's own shortlist and guards, with the reasons for each
// (broadcast/next-tracks.ts). It makes no model call and changes nothing;
// queueing one is POST /dj/queue-track. Every outcome is a 200 with a
// `status`, so a 404 only ever means a station without the route.
//
// likeCount and likedByOperator are stamped here, as Browse and Mixes do.
import express from 'express';
import { requireAdmin } from '../middleware/auth.js';
import * as likes from '../broadcast/likes.js';
import { queue } from '../broadcast/queue.js';
import { NEXT_TRACKS_DEFAULT_LIMIT, nextTracks } from '../broadcast/next-tracks.js';
import { parseIntSafe } from './library/params.js';

export const router = express.Router();

router.get('/dj/next-tracks', requireAdmin, async (req, res) => {
  try {
    await likes.load();
    const answer = await nextTracks(queue, parseIntSafe(req.query?.limit, NEXT_TRACKS_DEFAULT_LIMIT));
    res.json({ ...answer, rows: likes.annotate(answer.rows) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
