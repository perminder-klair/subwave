// How a set flows: the seam between each pair of neighbours in the playlist
// builder's deck, and an order that makes those seams better.
//
// A seam's fit is no rule of its own. It is music/mix-fit.ts, the five bands
// the Library's Mixes list shows, which band mix.mixCompat, the score the pick
// paths and each crossfade read. So the builder calls a pair "tight" exactly
// where the station would beat-blend it, and a change to how the station hears
// a pair moves this with it. The pair is scored as it will air: out of the key
// the first track ENDS in, into the key the next one OPENS in (seamKeys).
//
// arrangeForFlow is a greedy walk, not a search: from each track it takes the
// remaining one that mixes best, away from repeating the artist. A deck is
// tens of tracks, so the n² of it is nothing, and a greedy order is one the
// operator can follow and then reshape by hand.
//
// A shaped arc decides the energy of every position first, and the walk only
// chooses among tracks of that energy. The deck's own energies are dealt out
// to the positions in the order the arc ranks them (its lowest to the position
// the arc wants lowest), so the arc comes out as well as these tracks can make
// it. Weighing energy against the seam instead left the walk holding tracks it
// could never place, and they piled up at the end: three quiet tracks closing
// a "build". A flat arc has no energies to deal, and keeps the operator's
// opener.
//
// Pure: imports only the mix score and the energy rank, so the test drives it
// on plain rows.

import { mixCompat, type Analysis } from './mix.js';
import { mixScorer, whyOf, type Fit } from './mix-fit.js';
import { ARC_SHAPES, energyRank, type ArcShape } from './playlist-gen-pure.js';

export interface FlowTrack {
  id: string;
  artist?: string | null;
  energy?: string | null;
  analysis: Analysis;
}

export interface Seam {
  fit: Fit;
  /** mix-fit's own words for the pair: "+2 BPM · same key". */
  why: string;
}

// The same artist twice running, against a mix score in 0..1: it loses to an
// equal seam by someone else, and to a slightly worse one.
const ARTIST_PENALTY = 0.5;

/** The seam after each track but the last: null where either side is unmeasured. */
export function seamsOf(tracks: readonly FlowTrack[]): Array<Seam | null> {
  const out: Array<Seam | null> = [];
  for (let i = 0; i + 1 < tracks.length; i++) {
    const next = tracks[i + 1]!.analysis;
    const score = mixScorer(tracks[i]!.analysis)?.(next.bpm, next.keyStart ?? next.key) ?? null;
    out.push(score ? { fit: score.fit, why: whyOf(score) } : null);
  }
  return out;
}

export function arcOf(raw: unknown): ArcShape {
  return ARC_SHAPES.includes(raw as ArcShape) ? (raw as ArcShape) : 'flat';
}

/** The energy an arc wants at `p` (0 = first track, 1 = last), 0..1; null when it wants none. */
export function arcTarget(arc: ArcShape, p: number): number | null {
  if (arc === 'build') return p;
  if (arc === 'wind-down') return 1 - p;
  if (arc === 'peak-then-cool') return p < 0.6 ? p / 0.6 : 1 - ((p - 0.6) / 0.4) * 0.65;
  return null;
}

const artistKey = (t: FlowTrack) => (t.artist || '').trim().toLowerCase();

// The energy each position takes under a shaped arc: null (any) under a flat one.
function energyPlan(tracks: readonly FlowTrack[], arc: ArcShape): Array<number | null> {
  const n = tracks.length;
  const targets = tracks.map((_, pos) => arcTarget(arc, pos / (n - 1)));
  if (targets.some((t) => t == null)) return targets.map(() => null);
  const levels = tracks.map((t) => energyRank(t.energy)).sort((a, b) => a - b);
  // Stable: two positions the arc wants alike fill left to right.
  const byWant = targets.map((t, pos) => ({ t: t as number, pos })).sort((a, b) => a.t - b.t || a.pos - b.pos);
  const plan: number[] = new Array(n);
  byWant.forEach(({ pos }, rank) => { plan[pos] = levels[rank]!; });
  return plan;
}

/** The deck's indexes in a better-flowing order. Every index appears exactly once. */
export function arrangeForFlow(tracks: readonly FlowTrack[], arc: ArcShape): number[] {
  const n = tracks.length;
  const identity = tracks.map((_, i) => i);
  if (n < 3) return identity;
  const plan = energyPlan(tracks, arc);
  const fits = (i: number, pos: number) => plan[pos] == null || energyRank(tracks[i]!.energy) === plan[pos];

  const left = new Set(identity);
  const order: number[] = [];
  for (let pos = 0; pos < n; pos++) {
    const cur = pos ? tracks[order[pos - 1]!]! : null;
    let pick = -1;
    let pickScore = -Infinity;
    // Ascending index, strict >: a tie keeps the operator's own order, and the
    // opener is the first track of the energy the arc opens on.
    for (const i of left) {
      if (!fits(i, pos)) continue;
      const cand = tracks[i]!;
      let score = cur ? mixCompat(cur.analysis, cand.analysis) : 0;
      const a = artistKey(cand);
      if (cur && a && a === artistKey(cur)) score -= ARTIST_PENALTY;
      if (score > pickScore) { pickScore = score; pick = i; }
    }
    order.push(pick);
    left.delete(pick);
  }
  return order;
}
