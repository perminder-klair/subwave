import { tool } from 'ai';
import { z } from 'zod';
import * as subsonic from '../../../../../music/subsonic.js';
import { definePickerTool } from '../defs.js';

export default definePickerTool({
  name: 'songsByGenre',
  build: ({ collect, candidateLimit, emptyResult }) => tool({
    description: 'Songs from a library genre tag, fuzzy-matched ("turkish" finds "Turkish Pop"); for language, country or style asks that searchLibrary cannot reach. An error means no genre matches (try a broader word); empty means the genre exists but has nothing fresh.',
    inputSchema: z.object({ genre: z.string().describe('a genre, language, or country word, e.g. "jazz", "turkish", "punjabi"') }),
    execute: async ({ genre }) => {
      try {
        const name = await subsonic.resolveGenreName(genre);
        if (!name) return { error: `no library genre matching "${genre}"` };
        // Sampled: a random page of the genre, not the same server-ordered
        // head every call (see getSongsByGenreSampled).
        const list = await subsonic.getSongsByGenreSampled(name, { count: candidateLimit(50) });
        const out = await collect(list);
        return out.length ? out : emptyResult(list.length, `the "${name}" genre has nothing fresh right now — choose from your other tool results this round`);
      }
      catch (err) { return { error: (err as Error).message }; }
    },
  }),
});
