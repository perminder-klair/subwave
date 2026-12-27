import type { LibrosaTempos } from './analyzer.js';
import { edgeCorrection } from './bpm-trust.js';

type Values = { track: number | null; head: number | null; tail: number | null };

// A measured Track and the opposite edge must agree before adjusting a
// subdivision. Preserve a Tail when the separate exit fit supports it.
export function freshEdgeCorrection(values: Values, result: LibrosaTempos) {
  const correction = edgeCorrection(values);
  if (!correction) return null;
  if (correction.edge === 'tail') {
    const fit = result.exit_pulse?.fit;
    if (fit != null && Number.isFinite(fit) && Math.abs(fit / correction.original - 1) <= .04) return null;
  }
  return correction;
}
