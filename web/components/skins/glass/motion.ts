// Glass's motion, the pure half: what the frame loop (useGlassPulse.ts) works
// out from the music and the room before it writes anything.
//
// The kick is an onset, not a level. A loud track holds its low end high all
// the way through, so a lens driven by the bass itself would only sit swollen;
// the kick is how far the bass has just jumped above its own recent average,
// measured against the biggest such jump of the last few seconds, so a soft
// track's kick fills the lens as a hard one's does.

import { ease, type Levels } from '../levels';
import type { GlassOptics } from '@/components/liquid-glass/glass-layer';

export interface Pulse {
  /** The low end, followed closely. */
  fast: number;
  /** The low end's recent average. */
  slow: number;
  /** The biggest recent jump of `fast` over `slow`: what a kick is on this
   *  track. It fades over a few seconds, so a breakdown finds its own scale. */
  peak: number;
  /** 0..1: a kick just landed. Up at once, gone in a fraction of a beat. */
  kick: number;
  /** 0..1: how loud the passage is, slow enough to breathe with. */
  level: number;
}

export const restPulse = (): Pulse => ({ fast: 0, slow: 0, peak: 0, kick: 0, level: 0 });

/* A jump smaller than this is the analyser's own ripple, never a kick. */
const ONSET_FLOOR = 0.05;

/** One frame of the pulse, in place. */
export function stepPulse(p: Pulse, want: Levels, dt: number): Pulse {
  p.fast = ease(p.fast, want.bass, want.bass > p.fast ? 40 : 9, dt);
  p.slow = ease(p.slow, want.bass, 1.4, dt);
  const onset = Math.max(0, p.fast - p.slow);
  p.peak = Math.max(onset, ease(p.peak, 0, 0.5, dt));
  // Squared, so the ripple between two kicks stays down.
  const hit = Math.min(1, onset / Math.max(p.peak, ONSET_FLOOR)) ** 2;
  p.kick = ease(p.kick, hit, hit > p.kick ? 45 : 7, dt);
  p.level = ease(p.level, want.level, want.level > p.level ? 5 : 1.2, dt);
  return p;
}

/** The lens on a kick: it magnifies a little more, bends harder and splits
 *  the colours wider at its rim. Written into `into`, the one object the lens
 *  was handed, which the engine reads again on every frame. */
export function kickOptics(base: GlassOptics, kick: number, into: GlassOptics): void {
  into.zoom = (base.zoom ?? 1) + 0.08 * kick;
  into.refraction = (base.refraction ?? 2) + 0.7 * kick;
  into.dispersion = (base.dispersion ?? 0.6) + 2.2 * kick;
  into.rimShine = Math.min(1, (base.rimShine ?? 0) + 0.25 * kick);
}

export interface Point { x: number; y: number }

/** The lens's diameter in a dive, from the room's box. Glass.module.css sets
 *  the same figure as `--d` on `.dive`; keep the two in step. */
export function diveLens(w: number, h: number): number {
  return Math.min(0.46 * w, 0.46 * h, 380);
}

/** Where a lens left to itself has wandered to at `t`: a slow figure that
 *  never repeats on a human scale and keeps the whole lens inside the room. */
export function wanderPoint(t: number, w: number, h: number, d: number): Point {
  const ax = Math.max(0, (w - d) / 2 - 8);
  const ay = Math.max(0, (h - d) / 2 - 8);
  return {
    x: w / 2 + ax * Math.sin(t * 0.37) * Math.cos(t * 0.11),
    y: h / 2 + ay * Math.sin(t * 0.29 + 1.3),
  };
}

/** How long a moved pointer keeps hold of the lens. */
export const POINTER_HOLD_MS = 2500;

/** What the lens goes after, and how eagerly (per second): the listener's
 *  pointer while it is moving, then the word being sung, then its own walk. */
export function lensTarget(o: {
  now: number;
  pointer: (Point & { at: number }) | null;
  word: Point | null;
  wander: Point;
}): Point & { rate: number } {
  if (o.pointer && o.now - o.pointer.at < POINTER_HOLD_MS) return { x: o.pointer.x, y: o.pointer.y, rate: 11 };
  if (o.word) return { ...o.word, rate: 8 };
  return { ...o.wander, rate: 2 };
}

/** The word being sung, from how far through the line the singing is. LRC
 *  times lines, not words, so lyricMoment() paces them and this picks one. */
export function sungWord(progress: number, count: number): number {
  if (count <= 0) return -1;
  return Math.min(count - 1, Math.max(0, Math.ceil(progress * count) - 1));
}

/** A dive sets the lyric line as a page of very large type. A long line takes
 *  a smaller size so it still fits the room: × the size a short one gets. */
export function pageFit(chars: number): number {
  return Math.min(1, Math.max(0.5, 26 / Math.max(1, chars)));
}

/** The sleeves a dive hangs in the fog: the last few played, newest first,
 *  and the next few up, none of them the track on air and none twice. */
export function sleeveIds(
  current: string | null | undefined,
  history: Array<{ subsonic_id?: string }>,
  upcoming: Array<{ subsonic_id?: string }>,
  played = 3,
  next = 2,
): { played: string[]; next: string[] } {
  const seen = new Set<string>(current ? [current] : []);
  const take = (rows: Array<{ subsonic_id?: string }>, n: number) => {
    const out: string[] = [];
    for (const row of rows) {
      const id = row.subsonic_id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      if (out.length === n) break;
    }
    return out;
  };
  // Upcoming first: a track about to play again is the future, not the past.
  const nextIds = take(upcoming, next);
  return { played: take(history, played), next: nextIds };
}
