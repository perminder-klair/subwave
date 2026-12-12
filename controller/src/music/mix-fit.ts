// What plays well after a track: the five-step fit the operator Library's
// Mixes list shows, and the reason beside it ("+2 BPM · same key").
//
// The fit is no rule of its own. It is mix.mixCompat, the station's one tempo
// and key score (the pool's soft rank, the shortlist's order and each
// crossfade's length all read it), cut into five bands, so a change to how the
// station hears a pair moves this list with it. mixCompat is 0.6 × tempo +
// 0.4 × key, and each part has three tiers above nothing, so only twelve
// scores exist. The floors sit between them, never on one, so a rounding
// error in the sum cannot move a pair across a band:
//
//   5  1.00        tempo locked (under 3 %) and the same key
//   4  0.92        tempo locked and one key step
//   3  0.76, 0.68  tempo near (under 6 %), the same key or one step
//   2  0.60        tempo locked, the keys unrelated
//      0.58, 0.50  tempo loose (under 12 %), the same key or one step
//   1  the rest    0.40 and below
//
// Tempo counts a track at half or double time as the tempo it plays at
// (mix.tempoMatch). One key step is a neighbour on the Camelot wheel or the
// relative major/minor (mix.camelotSteps). The line between 3 and 4 is the one
// crossSecondsFor already draws: at 0.8 and above it beat-blends the pair.
//
// The score is built from mixCompat's own parts (tempoCompat, stepsCompat,
// weighCompat) rather than by calling it, because the list scores every track
// within reach of a tempo, tens of thousands in a large library, on the
// controller's only thread: mixScorer reads the outgoing track once and each
// distinct key once. scripts/library-mixes.test.ts holds the two equal.
//
// Pure, and importing only mix.ts, so a pick path can ask the same question.

import {
  TEMPO_LOOSE_SHARE, camelotSteps, parseCamelot, seamKeys, stepsCompat, tempoCompat, tempoMatch, weighCompat,
  type Analysis, type TempoMatch,
} from './mix.js';

export type Fit = 1 | 2 | 3 | 4 | 5;

// The lowest mixCompat of each fit above 1, best first.
export const FIT_FLOORS: ReadonlyArray<readonly [fit: Fit, floor: number]> = [
  [5, 0.95],
  [4, 0.8],
  [3, 0.65],
  [2, 0.45],
];

// A list with nothing at this fit or better has nothing close enough to mix.
// The one place the line is drawn: each Mixes row answers it as `closeEnough`,
// so a client never copies the number.
export const CLOSE_ENOUGH_FIT: Fit = 3;

export function isCloseEnough(fit: Fit): boolean {
  return fit >= CLOSE_ENOUGH_FIT;
}

export function fitOf(compat: number): Fit {
  for (const [fit, floor] of FIT_FLOORS) if (compat >= floor) return fit;
  return 1;
}

export interface MixScore {
  fit: Fit;
  /** mix.mixCompat for the pair, to two places: the score `fit` bands. */
  compat: number;
  /** Tempo difference in BPM as the candidate plays, to 0.1: positive is faster. */
  deltaBpm: number;
  /** What the candidate's tempo was multiplied by: 2 is a half-time track, 0.5 a double-time one. */
  factor: TempoMatch['factor'];
  /** The tempo the candidate plays at: its own, doubled or halved. */
  playsAs: number;
  /** The tempo difference as a share of the outgoing tempo. */
  tempoShare: number;
  /** Camelot steps between the two keys compared. */
  keySteps: number;
  /** The two keys compared, as Camelot codes. */
  keyFrom: string;
  keyTo: string;
}

export interface MixFit extends MixScore {
  why: string;
}

const camelot = (key: string | null): string | null => {
  const k = parseCamelot(key);
  return k ? `${k.n}${k.letter}` : null;
};

const hasTempo = (bpm: number | null): bpm is number =>
  typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0;

/** The key a track is mixed out of, as a Camelot code: the one it ends in. null when it has none. */
export function outgoingKey(cur: Analysis): string | null {
  return camelot(seamKeys(cur, cur).from);
}

/** What a track lacks to be mixed out of: a tempo, a Camelot key for its ending, both or neither. */
export function mixMissing(cur: Analysis): Array<'bpm' | 'key'> {
  const missing: Array<'bpm' | 'key'> = [];
  if (!hasTempo(cur.bpm)) missing.push('bpm');
  if (!outgoingKey(cur)) missing.push('key');
  return missing;
}

/**
 * Scores candidates against one outgoing track: give it a candidate's tempo
 * and the key it comes in on, and it answers the score, or null for a
 * candidate with no tempo or no Camelot key. null when the outgoing track
 * itself cannot be mixed out of (mixMissing says why).
 */
export function mixScorer(cur: Analysis): ((bpm: number | null, key: string | null) => MixScore | null) | null {
  const from = outgoingKey(cur);
  const curBpm = cur.bpm;
  if (!hasTempo(curBpm) || !from) return null;
  const keys = new Map<string | null, { to: string; steps: number; compat: number } | null>();
  const keyOf = (key: string | null) => {
    let known = keys.get(key);
    if (known === undefined) {
      const to = camelot(key);
      const steps = camelotSteps(from, to);
      known = to && steps !== null ? { to, steps, compat: stepsCompat(steps) } : null;
      keys.set(key, known);
    }
    return known;
  };
  return (bpm, key) => {
    const k = keyOf(key);
    const tempo = hasTempo(bpm) ? tempoMatch(curBpm, bpm) : null;
    if (!k || !tempo) return null;
    const compat = weighCompat(tempoCompat(tempo), k.compat);
    return {
      fit: fitOf(compat),
      compat: Math.round(compat * 100) / 100,
      deltaBpm: Math.round((tempo.playsAs - curBpm) * 10) / 10,
      factor: tempo.factor,
      playsAs: tempo.playsAs,
      tempoShare: tempo.share,
      keySteps: k.steps,
      keyFrom: from,
      keyTo: k.to,
    };
  };
}

/** How `next` plays after `cur`, with the reason. null when either lacks a tempo or a Camelot key. */
export function mixFit(cur: Analysis, next: Analysis): MixFit | null {
  const score = mixScorer(cur)?.(next.bpm, seamKeys(cur, next).to) ?? null;
  return score && { ...score, why: whyOf(score) };
}

/** The reason in words: the tempo as it plays, then the two keys. */
export function whyOf(score: MixScore): string {
  return `${tempoWords(score)} · ${keyWords(score)}`;
}

function tempoWords(s: MixScore): string {
  if (s.factor !== 1) {
    return `${s.factor === 2 ? 'half-time' : 'double-time'}, plays as ${Math.round(s.playsAs)}`;
  }
  const d = Math.round(s.deltaBpm);
  if (d === 0) return 'same tempo';
  return `${d > 0 ? '+' : '−'}${Math.abs(d)} BPM`;
}

function keyWords(s: MixScore): string {
  if (s.keySteps === 0) return 'same key';
  // The same number with the other letter is the relative major or minor.
  const relative = s.keyFrom.slice(0, -1) === s.keyTo.slice(0, -1);
  return `${s.keyFrom} to ${s.keyTo}${relative ? `, relative ${s.keyTo.endsWith('B') ? 'major' : 'minor'}` : ''}`;
}

/** Whether the tempos are related at all: inside the loosest tier bpmCompat scores. */
export function tempoInReach(score: Pick<MixScore, 'tempoShare'>): boolean {
  return score.tempoShare < TEMPO_LOOSE_SHARE;
}

/**
 * The stored tempos that can be in reach of `bpm`: as written, half-time
 * tracks and double-time ones. Bounds for a read to narrow by; they are
 * inclusive, so the answer is a superset and tempoInReach still decides.
 */
export function tempoWindows(bpm: number): Array<{ min: number; max: number }> {
  return ([1, 2, 0.5] as const).map((factor) => ({
    min: (bpm * (1 - TEMPO_LOOSE_SHARE)) / factor,
    max: (bpm * (1 + TEMPO_LOOSE_SHARE)) / factor,
  }));
}

/** Best first: the fit, then the score inside it, the nearer tempo, the nearer key. */
export function byFit(a: MixScore, b: MixScore): number {
  return b.fit - a.fit || b.compat - a.compat || a.tempoShare - b.tempoShare || a.keySteps - b.keySteps;
}
