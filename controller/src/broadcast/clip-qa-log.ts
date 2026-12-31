// The clip verifier's reading as words on the booth `mix` line that arms a
// rendered stem seam (#2636 step 1). Log only: this formats, it judges
// nothing, and no number here has a threshold yet. The full reading rides the
// line's meta (`clipQa`) and the seam read; the words carry the few an
// operator reads at a glance. A metric the worker did not measure is left out
// of the words, never printed as 0. The kick drift is B − A (incoming minus
// outgoing; positive: the incoming kick is late), schemas/transitions.ts clipQaSchema.
import type { ClipQa } from '../schemas/transitions.js';

const signed = (v: number, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}`;

export function clipQaSummary(qa: ClipQa | undefined): string {
  if (!qa) return 'QA not measured';
  const parts: string[] = [];
  if (qa.kickDriftMedianMs != null) {
    const worst = qa.kickDriftMs != null ? `, worst ${signed(qa.kickDriftMs)}` : '';
    parts.push(`kick ${signed(qa.kickDriftMedianMs)} ms (B−A median${worst})`);
  }
  if (qa.kickDriftUnmatchedSegments) parts.push(`${qa.kickDriftUnmatchedSegments} beats unmatched`);
  if (qa.vocalOverlapSec != null) parts.push(`vocals overlap ${qa.vocalOverlapSec.toFixed(1)}s`);
  if (qa.bassOverlapSec != null) parts.push(`bass overlap ${qa.bassOverlapSec.toFixed(1)}s`);
  if (qa.levelStepDb != null) parts.push(`level step ${signed(qa.levelStepDb)} dB`);
  if (qa.energyDipDb != null) parts.push(`dip ${qa.energyDipDb.toFixed(1)} dB`);
  if (qa.peakDbfs != null) parts.push(`peak ${signed(qa.peakDbfs)} dBFS`);
  if (qa.samplesOverFullScale) parts.push(`${qa.samplesOverFullScale} samples over full scale`);
  if (qa.loopDuckDb) parts.push(`loop ducked ${signed(qa.loopDuckDb)} dB`);
  if (qa.limitDb) parts.push(`limited ${signed(qa.limitDb)} dB`);
  if (qa.outVocalAtBlendStart) parts.push('outgoing vocal at the cut');
  if (!parts.length) return 'QA measured nothing';
  return `QA ${parts.join(', ')}`;
}
