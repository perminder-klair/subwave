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
