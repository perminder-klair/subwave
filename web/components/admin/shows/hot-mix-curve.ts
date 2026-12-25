// The rules behind the Hot Mix tempo curve editor (HotMixCurveEditor.tsx): which
// points can be drawn, how one moves, where a new one lands, and what the graph
// shows. Pure, so the gestures are tested without a browser.
//
// The form holds what was typed, half-typed text included, in the order it was
// typed; the save sorts it (lib.ts hotMixPayload). So every rule here reads the
// drawable points and names each by its index in the form's own list.

import {
  HOT_MIX_BPM_MAX,
  HOT_MIX_BPM_MIN,
  HOT_MIX_CURVE_POINTS_MAX,
} from '@/lib/schemas.generated';

export type CurvePoint = { at: number | string; bpm: number | string };
export type PlotPoint = { i: number; at: number; bpm: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Number('') is 0, so an emptied box is ruled out before it reads as "0 %".
const typed = (v: number | string): number => (typeof v === 'string' && v.trim() === '' ? NaN : Number(v));

export const validAt = (v: number | string): boolean => typed(v) >= 0 && typed(v) <= 100;
export const validBpm = (v: number | string): boolean => typed(v) >= HOT_MIX_BPM_MIN && typed(v) <= HOT_MIX_BPM_MAX;

/** The points the graph can draw, in show order. */
export function plotPoints(curve: readonly CurvePoint[]): PlotPoint[] {
  return curve
    .map((p, i) => ({ i, at: typed(p.at), bpm: typed(p.bpm), ok: validAt(p.at) && validBpm(p.bpm) }))
    .filter(p => p.ok)
    .map(({ i, at, bpm }) => ({ i, at, bpm }))
    .sort((a, b) => a.at - b.at);
}

/** The list in show order, half-typed points last. */
export function orderPoints(curve: readonly CurvePoint[]): CurvePoint[] {
  const plotted = plotPoints(curve);
  const rank = new Map(plotted.map((p, n) => [p.i, n]));
  return curve
    .map((p, i) => ({ p, rank: rank.get(i) ?? plotted.length }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ p }) => p);
}

/** The tempo at `at` % of the show: the controller's curveBpmAt
 *  (music/hot-mix-policy.ts), which is flat before the first point and after
 *  the last. */
export function curveTempoAt(points: readonly PlotPoint[], at: number): number | null {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  if (at <= first.at) return first.bpm;
  if (at >= last.at) return last.bpm;
  let a = first;
  for (const b of points) {
    if (at <= b.at) return b.at === a.at ? b.bpm : a.bpm + ((b.bpm - a.bpm) * (at - a.at)) / (b.at - a.at);
    a = b;
  }
  return last.bpm;
}

/** Point `i` moved to a whole % and BPM, kept between its neighbours: two
 *  points on one position are one point once saved. */
export function movePoint(curve: readonly CurvePoint[], i: number, at: number, bpm: number): CurvePoint[] {
  const points = plotPoints(curve);
  const pos = points.findIndex(p => p.i === i);
  const own = points[pos];
  if (!own) return [...curve];
  const prev = points[pos - 1];
  const next = points[pos + 1];
  const lo = prev ? Math.ceil(prev.at + 1) : 0;
  const hi = next ? Math.floor(next.at - 1) : 100;
  const moved = {
    at: lo > hi ? own.at : clamp(Math.round(at), lo, hi),
    bpm: clamp(Math.round(bpm), HOT_MIX_BPM_MIN, HOT_MIX_BPM_MAX),
  };
  return curve.map((p, j) => (j === i ? moved : p));
}

/** A point added where the graph was pressed, and its index; null when the
 *  curve is full or that position is taken. */
export function addPoint(curve: readonly CurvePoint[], at: number, bpm: number): { curve: CurvePoint[]; index: number } | null {
  if (curve.length >= HOT_MIX_CURVE_POINTS_MAX) return null;
  const point = {
    at: clamp(Math.round(at), 0, 100),
    bpm: clamp(Math.round(bpm), HOT_MIX_BPM_MIN, HOT_MIX_BPM_MAX),
  };
  if (plotPoints(curve).some(p => p.at === point.at)) return null;
  const next = orderPoints([...curve, point]);
  return { curve: next, index: next.indexOf(point) };
}

/** Where the Add point button puts one: halfway from the last point to the end
 *  at its tempo, or in the widest gap once the last point is at the end. */
export function nextCurvePoint(curve: readonly CurvePoint[]): { at: number; bpm: number } {
  const points = plotPoints(curve);
  const last = points.at(-1);
  if (!last) return { at: 0, bpm: 124 };
  if (last.at < 99) return { at: Math.round(last.at + (100 - last.at) / 2), bpm: last.bpm };
  let from = 0;
  let to = 0;
  let prev = 0;
  for (const p of points) {
    if (p.at - prev > to - from) [from, to] = [prev, p.at];
    prev = p.at;
  }
  const at = Math.round((from + to) / 2);
  return { at, bpm: Math.round(curveTempoAt(points, at) ?? last.bpm) };
}

/** The BPM the graph spans: the curve and its step band, with room to drag. */
export function tempoSpan(points: readonly PlotPoint[], stepPct: number): [number, number] {
  const f = stepPct / 100;
  let lo = points.length ? Math.min(...points.map(p => p.bpm)) * (1 - f) : 112;
  let hi = points.length ? Math.max(...points.map(p => p.bpm)) * (1 + f) : 132;
  const pad = Math.max(2, (hi - lo) * 0.18);
  lo -= pad;
  hi += pad;
  if (hi - lo < 16) {
    const mid = (lo + hi) / 2;
    lo = mid - 8;
    hi = mid + 8;
  }
  return [Math.max(HOT_MIX_BPM_MIN, lo), Math.min(HOT_MIX_BPM_MAX, hi)];
}

/** The BPM lines to draw across the graph, at a round interval. */
export function tempoTicks([lo, hi]: readonly [number, number]): number[] {
  const gap = [1, 2, 5, 10, 20, 50].find(s => (hi - lo) / s <= 6) ?? 50;
  const ticks: number[] = [];
  for (let b = Math.ceil(lo / gap) * gap; b <= hi; b += gap) ticks.push(b);
  return ticks;
}

/** One decimal, dropped when it is zero. */
export const bpmText = (bpm: number): string => String(Math.round(bpm * 10) / 10);

/** Shapes to start from while there is no curve. */
export const CURVE_PRESETS: ReadonlyArray<{ label: string; curve: ReadonlyArray<{ at: number; bpm: number }> }> = [
  { label: 'Steady', curve: [{ at: 0, bpm: 122 }, { at: 100, bpm: 122 }] },
  { label: 'Climb', curve: [{ at: 0, bpm: 118 }, { at: 100, bpm: 126 }] },
  { label: 'Peak, then ease off', curve: [{ at: 0, bpm: 118 }, { at: 65, bpm: 126 }, { at: 100, bpm: 120 }] },
];
