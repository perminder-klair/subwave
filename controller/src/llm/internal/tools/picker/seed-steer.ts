// The genre-run guard's extra search outside a sonic journey: the pick
// anchor's sound-alikes that would break the run. Not a model tool. It is the
// counterpart of `waypoint-steer.ts`, and applies the guard's rule at the same
// point: BEFORE collect()'s cap. An anchor inside a dense genre has that genre
// all around it, so eight sound-alikes capped first can all share the run.
//
// The read starts at the sound-alike tool's own size and widens once,
// eightfold, when it does not fill the offer. Everything goes through
// collect(), so the show's locks, exclusions, the explicit filter, the length
// limits and recency all still apply. A sound-alike row lacks the Last.fm and
// Discogs tags a never-play rule can name, so each one is checked again
// against its full library record. This search reaches farther than the
// sound-alike tool, and its pick may air under another show or season, so a
// track that any rule names is left out, whether that rule is in force or not.
import * as blocklist from '../../../../music/blocklist.js';
import * as library from '../../../../music/library.js';
import { trackKey } from '../../../../music/recency.js';
import { buildPickerContext, pickerScope, type PickerScope } from './scope.js';
import type { WaypointRow } from './waypoint-steer.js';

const SEED_READ = 60;
const SEED_OFFER = 8;
const WIDEN = 8;

export async function seedCandidatesOutside(
  scope: Partial<PickerScope>,
  seedId: string,
  keep: (song: WaypointRow) => boolean,
): Promise<Map<string, unknown>> {
  const ctx = buildPickerContext(pickerScope(scope));
  if (!ctx.hasAudioEmbeddings && !ctx.hasTextEmbeddings) return ctx.seen;
  await library.load();
  const { recentIds, recentKeys } = ctx.scope;
  // A recent track never comes back through this search. collect() relaxes
  // recency for a list with nothing fresh in it, and this list has already
  // lost the run's fresh tracks to `keep`.
  const usable = (song: WaypointRow) =>
    !recentIds.has(song.id as string) && !recentKeys.has(trackKey(song)) && keep(song);
  const ruledOut = (id: string) => blocklist.namedByAnyRule({ ...library.get(id), id });
  const artistCounts = new Map<string, number>();
  const read = (k: number): { rows: WaypointRow[]; kind: 'audio' | 'text' } => {
    const opts = { excludeIds: ctx.knnExclude };
    const audio = ctx.hasAudioEmbeddings ? library.tracksLikeThisAudio(seedId, k, opts) : [];
    if (audio.length || !ctx.hasTextEmbeddings) return { rows: audio, kind: 'audio' };
    return { rows: library.tracksLikeThis(seedId, k, opts), kind: 'text' };
  };
  const k = ctx.candidateLimit(SEED_READ);
  for (const size of [k, k * WIDEN]) {
    let found: ReturnType<typeof read>;
    try {
      found = read(size);
    } catch (err) {
      if (size === k) throw err;
      break;
    }
    // Nearest neighbourhood first. A farther one is offered only while the
    // nearer ones, once the show's locks have had their say, leave room.
    const kept = found.rows.filter(usable);
    for (let i = 0; i < kept.length && ctx.seen.size < SEED_OFFER; i += k) {
      const near = kept.slice(i, i + k).filter(song => !ruledOut(song.id as string));
      ctx.collect(near, SEED_OFFER - ctx.seen.size, {
        artistCounts,
        similarity: { kind: found.kind, reference: 'pick anchor' },
      });
    }
    if (ctx.seen.size >= SEED_OFFER) break;
  }
  return ctx.seen;
}
