import { tool } from 'ai';
import { z } from 'zod';
import * as library from '../../../../../music/library.js';
import { definePickerTool } from '../defs.js';

// How many waypoint neighbours one journey read takes (before a show filter's
// widening), and how many fresh ones it offers. The genre guard's waypoint
// read (`../waypoint-steer.ts`) uses the same two.
export const JOURNEY_READ = 60;
export const JOURNEY_OFFER = 8;

// Only registered while a sonic journey is active (the event message tells the
// agent when that is). Closes over the journey's current waypoint, so calling it
// returns the tracks that carry the sound one step along the arc toward the
// destination vibe. The description says "prefer when it fits", not "strongly
// prefer" (#1911): a waypoint between the current track and the destination
// can sit outside a soft show's lane, and the tool must never outrank the
// show brief in the system prompt.
export default definePickerTool({
  name: 'tracksTowardJourney',
  available: ({ scope, hasAudioEmbeddings }) =>
    !!(scope.audioWaypoint && scope.audioWaypoint.length && hasAudioEmbeddings),
  build: ({ collect, candidateLimit, emptyResult, scope, knnExclude }) => tool({
    description: 'Tracks nearest the active sonic journey\'s CURRENT waypoint — the station is mid-arc, drifting its sound toward a destination vibe over the next few picks. When the event says a journey is active, call this and prefer one of its tracks that fits the moment and, when a show is on, the show\'s brief: each one moves the sound a step along the arc. Takes no input.',
    inputSchema: z.object({}),
    // Pull a wide KNN (60) around the waypoint: the nearest neighbours cluster
    // tightly and many will be recently-played, so a small k left the agent with
    // ~1 candidate. collect() still caps to 8 fresh ones.
    execute: async () => {
      try {
        await library.load();
        const list = library.tracksByAudioVector(scope.audioWaypoint as number[], candidateLimit(JOURNEY_READ), { excludeIds: knnExclude });
        const out = await collect(list, JOURNEY_OFFER, { similarity: { kind: 'audio', reference: 'journey waypoint' } });
        return out.length ? out : emptyResult(list.length, 'the journey has no fresh tracks near this waypoint — pick via the library mood/genre/audio tools and keep the energy heading the same way');
      }
      catch (err) { return { error: (err as Error).message }; }
    },
  }),
});
