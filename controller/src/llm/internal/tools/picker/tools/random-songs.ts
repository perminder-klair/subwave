import { tool } from 'ai';
import { z } from 'zod';
import * as subsonic from '../../../../../music/subsonic.js';
import { definePickerTool } from '../defs.js';

export default definePickerTool({
  name: 'randomSongs',
  build: ({ collect, candidateLimit, emptyResult }) => tool({
    description: 'A random library sample: a real variety move, not a last resort, for breaking a predictable run or reaching shelves the similarity tools never surface. Unfiltered by mood, genre or flow, so pick what fits rather than the first one back; for unaired tracks, deepCuts is sharper.',
    inputSchema: z.object({}),
    execute: async () => {
      try {
        const songs = await subsonic.getRandomSongs({ size: candidateLimit(18) });
        const res = await collect(songs);
        return res.length ? res : emptyResult(songs.length, 'this random draw came back with nothing usable — choose from your other tool results this round');
      }
      catch (err) { return { error: (err as Error).message }; }
    },
  }),
});
