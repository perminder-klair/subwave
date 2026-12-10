// Which whole-track grid timing, if any, a streamed handoff proposes to the
// mixer (queue.ts drain, `uri()`). One decision with a fixed precedence:
//   1. A cutoff (the track-length cap or a show boundary) moves to the
//      downbeat up to half a second before it, never later, and never inside the
//      minimum play (mix.gridEarlyExitSec). It outranks every seam gesture.
//   2. Otherwise the seam's own gesture takes grid timing in this order:
//      washout (echo tap from the measured pulse), loop (a measured bar from
//      a downbeat), chop on the incoming side (the outgoing track's beat
//      phase), then a plain pair crossfade that starts on a downbeat.
// Every branch can only shorten a crossfade or end a track earlier, and any
// timing the grid cannot support returns null, which keeps today's stamps.
// The proposal is conditional: radio.liq applies it only after the
// downloaded bytes' SHA-256 matches the grid's source (liquidsoap/CLAUDE.md).
// The drain decides which seams are eligible at all (streamed only, no stem
// blend, no show fade, no sweep/dissolve/blend on the incoming side); moving
// those exclusions here is a follow-up. Pinned by
// scripts/grid-transition-policy.test.ts.
import * as mix from '../music/mix.js';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import type { GridTransition } from '../music/subsonic.js';

type GridWindow = {
  crossSec: number;
  cueInSec?: number;
  cueOutSec?: number;
  maxSec: number | null;
};

export function gridTransitionPolicy(grid: WholeTrackBeatGrid, options: {
  cutoff?: number;
  minPlaySec?: number;
  window?: GridWindow;
  washout?: boolean;
  loop?: boolean;
  chopPair?: boolean;
  hasPair?: boolean;
  nextIntroMs?: number | null;
}): { transition: GridTransition; baselineSec?: number } | null {
  if (options.cutoff != null) {
    const seconds = mix.gridEarlyExitSec(grid, options.cutoff, options.window?.cueInSec ?? 0, options.minPlaySec ?? 0);
    return seconds == null ? null : {
      transition: { kind: 'exit', source: grid.source, seconds, baselineSec: options.cutoff },
      baselineSec: options.cutoff,
    };
  }
  if (!options.window) return null;
  const { window } = options;
  if (options.washout) {
    const timing = mix.gridWashoutTiming(grid, window);
    return timing ? { transition: { kind: 'washout', source: grid.source, ...timing } } : null;
  }
  if (options.loop) {
    const timing = mix.gridLoopTiming(grid, window);
    return timing ? { transition: { kind: 'loop', source: grid.source, ...timing } } : null;
  }
  if (options.chopPair) {
    const timing = mix.gridChopTiming(grid, window);
    return timing ? { transition: { kind: 'chop', source: grid.source, ...timing } } : null;
  }
  if (!options.hasPair) return null;
  const seconds = mix.downbeatCrossSeconds(grid, { ...window, nextIntroMs: options.nextIntroMs ?? null });
  return seconds == null ? null : { transition: { kind: 'cross', source: grid.source, seconds } };
}
