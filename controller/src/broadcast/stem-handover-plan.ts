// What a Stem Blend's handover is chosen from. The renderer is the first to
// hear the singers (stem_beats_audition.py `_plan_handover`), so the controller
// cannot name the bars: it sends a wider stretch of both recordings and every
// bar line in them, each with the steady beat it stands on, and the renderer
// picks where the outgoing song's last line ends and where the incoming singer
// starts. docs/internals/broadcast.md, Stem Blend handover.
import { fitBeatLine } from './stem-tempo-match.js';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';

/** A bar line on the fitted beat, never on one grid beat. `beat` is null where
 *  the four bars it is judged by are not one steady tempo. */
export interface HandoverLine { at: number; beat: number | null }

export interface HandoverWindows {
  outgoing: { startSample: number; endSample: number };
  incoming: { startSample: number; endSample: number };
  outgoingLines: HandoverLine[];
  incomingLines: HandoverLine[];
  /** The outgoing song has more bars than were searched. One still being sung
   *  at the last of them has no last line to hand over after. */
  outgoingGoesOn: boolean;
}

const BEATS = 4;
const FIT_BARS = 4;
// How far from today's windows the singing is looked for, in bars. Over 22
// aired blends the last line ended between 9 bars before the outgoing window's
// end and 4 after it, and the singer started within 8 bars of the incoming one.
const OUT_BEFORE = 9;
const OUT_AFTER = 4;
const IN_AFTER = 8;
// Enough of the incoming song after its singer starts to make an intro from.
const IN_SPARE = 5;
// The first bar line may be the one the clip starts on, give or take a rounding.
const EDGE_SEC = .05;

function lines(
  grid: WholeTrackBeatGrid, anchorMs: number, from: number, to: number, side: 'before' | 'after', sampleRate: number,
): HandoverLine[] {
  const anchor = grid.beatsMs.indexOf(anchorMs);
  const marks = new Set(grid.downbeatsMs);
  const toSample = (ms: number) => Math.round(ms * sampleRate / 1000);
  const found: HandoverLine[] = [];
  for (let bar = from; anchor >= 0 && bar <= to; bar++) {
    const index = anchor + bar * BEATS;
    if (index < 0 || index >= grid.beatsMs.length) continue;
    const first = side === 'before' ? index - FIT_BARS * BEATS : index;
    const last = first + FIT_BARS * BEATS;
    const line = first >= 0 && last < grid.beatsMs.length
      ? fitBeatLine(grid.beatsMs, grid.beatsMs[first], grid.beatsMs[last], FIT_BARS * BEATS) : null;
    // The bars are counted in beats from the anchor, so a beat the grid missed
    // on the way shifts them all: most of these lines must still be marked.
    const marked = Array.from({ length: FIT_BARS + 1 }, (_, i) => grid.beatsMs[first + i * BEATS])
      .filter(ms => marks.has(ms)).length;
    found.push(line && marked > FIT_BARS / 2
      ? { at: toSample(line.startMs + (index - first) * line.beatMs), beat: line.beatMs * sampleRate / 1000 }
      : { at: toSample(grid.beatsMs[index]), beat: null });
  }
  return found;
}

/**
 * The wider windows around a planned blend, or null when a handover cannot be
 * counted there. `outEndMs` and `inStartMs` are the planned windows' own bar
 * lines; `earliestMs` and `latestMs` bound what of the outgoing song may air.
 */
export function handoverWindows(
  outGrid: WholeTrackBeatGrid, inGrid: WholeTrackBeatGrid,
  outEndMs: number, inStartMs: number, earliestMs: number, latestMs: number, sampleRate: number,
): HandoverWindows | null {
  const inside = (line: HandoverLine, endMs: number) => line.at <= endMs * sampleRate / 1000;
  const outgoingLines = lines(outGrid, outEndMs, -OUT_BEFORE - FIT_BARS, OUT_AFTER, 'before', sampleRate)
    .filter(line => line.at > earliestMs * sampleRate / 1000 && inside(line, latestMs));
  const incomingLines = lines(inGrid, inStartMs, 0, IN_AFTER + IN_SPARE, 'after', sampleRate)
    .filter(line => line.at >= 0 && inside(line, inGrid.durationMs));
  if (outgoingLines.length <= FIT_BARS || incomingLines.length < 3) return null;
  return {
    outgoing: { startSample: Math.max(0, outgoingLines[0].at - Math.round(EDGE_SEC * sampleRate)), endSample: outgoingLines.at(-1)!.at },
    incoming: { startSample: incomingLines[0].at, endSample: incomingLines.at(-1)!.at },
    outgoingLines, incomingLines,
    outgoingGoesOn: outgoingLines.length === OUT_BEFORE + FIT_BARS + OUT_AFTER + 1,
  };
}

/** The two spans as one that covers both. */
export function spanning<T extends { startSample: number; endSample: number }>(
  planned: T, wide: { startSample: number; endSample: number },
): T {
  return {
    ...planned,
    startSample: Math.min(planned.startSample, wide.startSample),
    endSample: Math.max(planned.endSample, wide.endSample),
  };
}

// Listening to more of both songs is mostly more separation, which runs at the
// host's own pace, so it is only asked for when a run at that pace leaves room.
// Until this process has measured one, a second of music is taken to cost a
// second: a four-core station takes about 0.4.
const UNMEASURED_COST = 1;
const COST_MARGIN = 1.5;
const RENDER_RESERVE_MS = 25_000;

export function handoverAffordable(budgetMs: number, musicSec: number, costPerSec: number | null): boolean {
  return budgetMs >= musicSec * (costPerSec ?? UNMEASURED_COST) * COST_MARGIN * 1000 + RENDER_RESERVE_MS;
}
