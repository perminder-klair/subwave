// The public `GET /like` query (routes/likes.ts). Mirrored into the web bundle.
import { z } from 'zod';

// A Subsonic id is opaque; the bound only keeps a query from carrying a novel.
export const LIKE_SONG_ID_MAX = 200;

// `songId` names the song the player is showing: the one on air, or one of the
// plays just before it. Absent means the song on air.
export const likeStatusQuerySchema = z.object({
  songId: z.string().trim().min(1).max(LIKE_SONG_ID_MAX).optional(),
});
