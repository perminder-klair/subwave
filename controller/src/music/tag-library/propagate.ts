// Phases 3 and 4's vote: a track with no tag takes the moods and energy its
// nearest tagged neighbours agree on. The maths is ../tag-propagator.ts, the
// neighbour search ./neighbours.ts. See ../tag-library.ts for when each pass runs.

import * as db from '../library-db.js';
import { vote, type VoteResult } from '../tag-propagator.js';
import type { KnnHit } from '../library-db.js';
import { neighboursInOrder, neighboursOf, readerCount, type NeighbourQuery } from './neighbours.js';

// The three damping weights all exist because a text embedding clusters by
// artist/album, so an undamped vote lets one mistagged seed sweep a whole album
// or catalogue, and a propagated voter feeding the next round is an undamped
// feedback loop.
const SAME_ALBUM_WEIGHT = 0.5;
const SAME_ARTIST_WEIGHT = 0.6;
const PROPAGATED_VOTE_WEIGHT = 0.7;

export interface SpreadConfig extends NeighbourQuery {
  moodVoteThreshold: number;
  confidenceThreshold: number;
  // The stamp a propagated row is written with.
  promptHash: string;
  model: string;
  // Tests pin the thread count; a run works out its own.
  readers?: number;
}

function voteOver(id: string, hits: KnnHit[], cfg: SpreadConfig): VoteResult {
  const target = db.getVoteFacts(id);
  // Read at the vote, not with the neighbours: a track tagged a moment ago by
  // this same pass is a voter for the next one.
  const voters = new Map(hits.map(h => [h.id, db.getVoteFacts(h.id)]));
  return vote(
    hits,
    (nId) => {
      const t = voters.get(nId);
      return t && t.moods.length > 0 ? { moods: t.moods, energy: t.energy } : null;
    },
    {
      moodVoteThreshold: cfg.moodVoteThreshold,
      k: cfg.k,
      weightOf: (nId) => {
        const n = voters.get(nId);
        let w = 1;
        if (target?.artist && n?.artist === target.artist) {
          w = target.album && n?.album === target.album ? SAME_ALBUM_WEIGHT : SAME_ARTIST_WEIGHT;
        }
        // Multiplied, not min-ed: a same-artist propagated voter is both
        // relations at once.
        if (n?.source === 'propagated') w *= PROPAGATED_VOTE_WEIGHT;
        return w;
      },
    },
  );
}

// One track's vote, for the post-run self-check.
export function voteForTrack(id: string, cfg: SpreadConfig): VoteResult {
  return voteOver(id, neighboursOf(id, cfg), cfg);
}

// Vote on `ids` in order and store every vote that clears the bar. `wants` is
// asked again right before each vote, since the library can change under a long
// pass. Returns the ids stored and the ids whose vote fell short.
async function votePass(
  ids: readonly string[],
  cfg: SpreadConfig,
  wants: (id: string) => boolean,
  onVoted?: (done: number) => void,
): Promise<{ stored: string[]; short: string[] }> {
  const stored: string[] = [];
  const short: string[] = [];
  const readers = cfg.readers ?? readerCount(ids.length, db.vectorCount());
  let done = 0;
  for await (const chunk of neighboursInOrder(ids, cfg, { readers })) {
    // One commit per chunk; `immediate` because it reads before it writes.
    db.requireDb().transaction(() => {
      for (const { id, hits } of chunk) {
        if (!wants(id)) continue;
        const result = voteOver(id, hits, cfg);
        if (result.votingNeighbours < 1 || result.confidence < cfg.confidenceThreshold || result.moods.length === 0) {
          short.push(id);
          continue;
        }
        db.upsertTrackTags(id, {
          moods: result.moods,
          energy: result.energy,
          source: 'propagated',
          confidence: result.confidence,
          promptHash: cfg.promptHash,
          model: cfg.model,
        });
        stored.push(id);
      }
    }).immediate();
    done += chunk.length;
    onVoted?.(done);
  }
  return { stored, short };
}

// Spread tags over the tracks of `ids` that have a vector and no tag yet. A track
// with no vector has no neighbours and would only burn the phase-4 budget.
// `uncertain` leaves out `noLlm`: an untaggable track may take its neighbours'
// vote, but asking the LLM again would get the same empty answer.
export async function spreadTags(
  ids: readonly string[],
  cfg: SpreadConfig,
  noLlm: ReadonlySet<string>,
  onVoted?: (done: number, total: number) => void,
): Promise<{ propagated: string[]; uncertain: string[] }> {
  const open = ids.filter(id => !db.hasTags(id) && db.hasVector(id));
  const { stored, short } = await votePass(open, cfg, id => !db.hasTags(id), done => onVoted?.(done, open.length));
  return { propagated: stored, uncertain: short.filter(id => !noLlm.has(id)) };
}

// Vote again for tracks that hold a propagated tag. Never an llm or manual row,
// and a vote that no longer clears the bar keeps the first one.
export async function revotePropagated(ids: readonly string[], cfg: SpreadConfig): Promise<string[]> {
  return (await votePass(ids, cfg, id => db.getVoteFacts(id)?.source === 'propagated')).stored;
}
