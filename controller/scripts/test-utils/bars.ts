// Measured bars as the analyzer answers them, for the structure tests.

/** `n` bars from `anchorMs`, the full section on bars first..last, quiet elsewhere. */
export function barsOf(bpm: number, n: number, first: number, last: number, anchorMs = 500) {
  const arr = (on: number, off: number) => Array.from({ length: n }, (_, i) => (i + 1 >= first && i + 1 <= last ? on : off));
  return {
    structure_version: 1 as const, runs: [[anchorMs, Math.round(240e6 / bpm), n]] as Array<[number, number, number]>,
    kick: arr(0, -20), kicks: arr(4, 0), beatKicks: arr(15, 0), bass: arr(0, -30), mid: arr(0, -20),
    high: arr(-6, -20), level: arr(0, -20), melody: arr(10, 10),
  };
}
