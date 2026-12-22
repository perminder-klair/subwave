// "Find me a pair" on the admin Stems page: two tracks whose saved Stem Beats
// cues really do fit, so an operator can hear one without waiting for the
// station to pick such a pair.
//
// The planner (stem-beats-pair.ts) is the only judge of a fit. This only
// chooses the order pairs are asked about: nearest tempo first, because a far
// one is always refused, then shuffled by `seed` so asking again gives another
// pair. Bounded, since each ask reads two whole-track grids.
import { createHash } from 'node:crypto';

export interface PairCandidate {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  incomingReady: boolean;
  outgoingReady: boolean;
}

const OUTGOING_TRIES = 6;
const INCOMING_TRIES = 20;

const rank = (seed: number, id: string) => createHash('sha256').update(`${seed}:${id}`).digest('hex');
const shuffled = <T extends { id: string }>(rows: readonly T[], seed: number): T[] =>
  rows.map(row => ({ row, key: rank(seed, row.id) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map(({ row }) => row);

export async function findStemPair<Plan extends { outcome: string }>(input: {
  tracks: readonly PairCandidate[];
  /** Start from this track, or from any. */
  outgoingId?: string;
  seed: number;
  plan: (outgoingId: string, incomingId: string) => Plan;
}): Promise<{ outgoing: PairCandidate; incoming: PairCandidate; plan: Plan } | null> {
  const { tracks, outgoingId, seed, plan } = input;
  const starts = tracks.filter(t => t.outgoingReady && (!outgoingId || t.id === outgoingId));
  for (const outgoing of shuffled(starts, seed).slice(0, OUTGOING_TRIES)) {
    const near = tracks.filter(t => t.incomingReady && t.id !== outgoing.id)
      .sort((a, b) => Math.abs(a.bpm / outgoing.bpm - 1) - Math.abs(b.bpm / outgoing.bpm - 1))
      .slice(0, INCOMING_TRIES);
    for (const incoming of shuffled(near, seed)) {
      const answer = plan(outgoing.id, incoming.id);
      if (answer.outcome === 'ready') return { outgoing, incoming, plan: answer };
      // Each plan parses two grids on the main thread: let the station breathe.
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  return null;
}
