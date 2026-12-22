import { tool } from 'ai';
import { z } from 'zod';
import * as subsonic from '../../../../../music/subsonic.js';
import { definePickerTool } from '../defs.js';

export default definePickerTool({
  name: 'similarSongs',
  build: ({ collect, candidateLimit, emptyResult }) => tool({
    description: 'Songs the music server considers similar to a seed song id (artist/genre relationships and listening data, not audio or lyrics). Works on any track, so it is the fallback when tracksLikeThis and tracksThatSoundLikeThis have no vector for the seed. Empty means no data for THAT track, not a thin library.',
    inputSchema: z.object({ songId: z.string() }),
    execute: async ({ songId }) => {
      try {
        const list = await subsonic.getSimilarSongs(songId, { count: candidateLimit(20) });
        const out = await collect(list);
        return out.length ? out : emptyResult(list.length, 'no similarity data for that track — choose from your other tool results this round');
      }
      catch (err) { return { error: (err as Error).message }; }
    },
  }),
});
