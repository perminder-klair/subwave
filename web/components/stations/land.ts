// The land, as one short path of dots. Server only: piri carries the country
// outlines, which the browser has no use for once the dots are placed.
//
// A run of neighbouring dots is one line drawn with a dash of no length and a
// round cap, so the whole world is a few kilobytes in one element, not three
// thousand circles.

import { createMap } from 'piri';
import { MAP_H, MAP_W, REGION } from './world';

export interface Land {
  path: string;
  /** From one dot to the next, in map units. */
  step: number;
}

function draw(): Land {
  const { points } = createMap({ width: MAP_W, height: MAP_H, region: REGION, mapSamples: 9000 });
  const rows = new Map<number, number[]>();
  for (const p of points) rows.set(p.y, [...(rows.get(p.y) ?? []), p.x]);

  let step = Infinity;
  for (const xs of rows.values()) {
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) step = Math.min(step, xs[i]! - xs[i - 1]!);
  }

  let path = '';
  for (const [y, xs] of rows) {
    let from = 0;
    for (let i = 1; i <= xs.length; i++) {
      if (i < xs.length && xs[i]! - xs[i - 1]! < step * 1.5) continue;
      // A little past the last dot, so rounding never drops it.
      const run = (i - 1 - from) * step + step * 0.2;
      path += `M${xs[from]!.toFixed(2)} ${y.toFixed(2)}h${run.toFixed(2)}`;
      from = i;
    }
  }
  return { path, step };
}

/** Drawn once per server process; the coastline does not change. */
export const LAND: Land = draw();
