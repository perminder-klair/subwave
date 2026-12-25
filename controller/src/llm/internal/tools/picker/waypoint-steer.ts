// The genre-run guard's extra search during a sonic journey (#2441). Not a
// model tool: the guard (`broadcast/dj-agent/genre-guard.ts`) calls it once,
// only when every candidate is in the run's genre, and hands it its own rule
// for a track that would break the run. `tracksTowardJourney` itself never
// filters by genre; the journey's own read is what the model sees.
//
// The rule is applied to the waypoint's neighbours BEFORE collect()'s cap. A
// journey that starts inside a large, dense genre cluster has that genre all
// around its waypoint, so the whole journey read can share it; a cap before
// the rule left nothing to offer. The read starts at the journey tool's own
// size and widens once, eightfold, when fewer than a full offer of it fall
// outside the run. If the wider read fails, the first read's survivors stand.
// Whatever survives goes through the same collect() as every tool, so recency,
// the show's locks, the blocklist, the explicit filter and the length floors
// all still apply.
import * as library from '../../../../music/library.js';
import type { CandidateLike } from '../../../../music/recency.js';
import { buildPickerContext, pickerScope, type PickerScope } from './scope.js';
import { JOURNEY_OFFER, JOURNEY_READ } from './tools/tracks-toward-journey.js';

const WIDEN = 8;

// What the rule is handed: a library row, with the mirror's own `genres` list.
export type WaypointRow = CandidateLike & { genres?: string[] | null; genre?: string | null };

export async function waypointCandidatesOutside(
  scope: Partial<PickerScope>,
  keep: (song: WaypointRow) => boolean,
): Promise<Map<string, unknown>> {
  const ctx = buildPickerContext(pickerScope(scope));
  const waypoint = ctx.scope.audioWaypoint;
  if (!waypoint?.length || !ctx.hasAudioEmbeddings) return ctx.seen;
  await library.load();
  const k = ctx.candidateLimit(JOURNEY_READ);
  let kept: WaypointRow[] = [];
  for (const read of [k, k * WIDEN]) {
    let rows: WaypointRow[];
    try {
      rows = library.tracksByAudioVector(waypoint, read, { excludeIds: ctx.knnExclude });
    } catch (err) {
      // The first read failing is the caller's to handle; a failed widening
      // keeps what the first read found.
      if (read === k) throw err;
      break;
    }
    kept = rows.filter(keep);
    // Enough to fill the offer. A short read is no proof the index ran out: the
    // blocklist and held rows drop after the walk, so it widens anyway.
    if (kept.length >= JOURNEY_OFFER) break;
  }
  // The nearest outside the run, as many as the journey tool reads, so the
  // freshness shuffle draws from the waypoint's neighbourhood, not its edge.
  await ctx.collect(kept.slice(0, k), JOURNEY_OFFER, { similarity: { kind: 'audio', reference: 'journey waypoint' } });
  return ctx.seen;
}
