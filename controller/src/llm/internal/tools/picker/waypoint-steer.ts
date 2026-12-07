// The genre-run guard's extra search during a sonic journey (#2441). Not a
// model tool: the guard (`broadcast/dj-agent/genre-guard.ts`) calls it once,
// only when every candidate is in the run's genre, and hands it its own rule
// for a track that would break the run. `tracksTowardJourney` itself never
// filters by genre; the journey's own read is what the model sees.
//
// The rule is applied to the waypoint's neighbours BEFORE collect()'s cap of
// eight. A journey that starts inside a large, dense genre cluster has that
// genre all around its waypoint, so the nearest sixty can all share it; a cap
// before the rule left nothing to offer. The read starts at the journey tool's
// own size and widens once, eightfold, when fewer than eight of it fall outside
// the run. Whatever
// survives goes through the same collect() as every tool, so recency, the
// show's locks, the blocklist, the explicit filter and the length floors all
// still apply.
import * as library from '../../../../music/library.js';
import { buildPickerContext, pickerScope, type PickerScope } from './scope.js';

const JOURNEY_K = 60;
const WIDEN = 8;
const CAP = 8;

export async function waypointCandidatesOutside(
  scope: Partial<PickerScope>,
  keep: (song: any) => boolean,
): Promise<Map<string, any>> {
  const ctx = buildPickerContext(pickerScope(scope));
  const waypoint = ctx.scope.audioWaypoint;
  if (!waypoint?.length || !ctx.hasAudioEmbeddings) return ctx.seen;
  await library.load();
  const k = ctx.candidateLimit(JOURNEY_K);
  let kept: any[] = [];
  for (const read of [k, k * WIDEN]) {
    kept = library.tracksByAudioVector(waypoint, read, { excludeIds: ctx.knnExclude }).filter(keep);
    // Enough to fill the cap. A short read is no proof the index ran out: the
    // blocklist and held rows drop after the walk, so it widens anyway.
    if (kept.length >= CAP) break;
  }
  // The nearest outside the run, as many as the journey tool reads, so the
  // freshness shuffle draws from the waypoint's neighbourhood, not its edge.
  ctx.collect(kept.slice(0, k), CAP, { similarity: { kind: 'audio', reference: 'journey waypoint' } });
  return ctx.seen;
}
