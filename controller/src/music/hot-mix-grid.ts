// What a DJ Hot Mix seam reads of one track's beat grid: the stored
// whole-track grid (whole_track_beat_grids, music/whole-beat-grid.ts), fitted
// on read (music/fitted-grid.ts) and trusted only as far as
// music/fitted-grid-policy.ts allows. The planner (music/hot-mix-seam.ts) and
// the safe transition (music/safe-out-policy.ts) read nothing else.
//
// The rule, one side at a time:
//   - no stored grid, no fit, or a tempo the policy holds: the side has no
//     beat to match, and the seam takes the safe transition (`ok: false`);
//   - a trusted tempo with held bars: the segments come without their
//     downbeats, so no bar line is matched (hot-mix-seam.ts trustedSegments
//     needs one) and the safe transition times its bar from the fitted tempo;
//   - both trusted: the fitted segments, on a bar of three or four beats,
//     each bar line moved by the kicks' accepted shift when they placed it
//     (fitted-grid-policy.ts kickShiftedSegments). A fit that settles on
//     two-beat bars and was not folded to 4/4 (grid-fit.ts, THE TWO-BEAT
//     FOLD) would have half its bar lines mid-bar: its bars are held here.
// A held part is never guessed back: a wrong bar line is worse than none (a
// seam two beats off, where the safe transition was fine). A grid in the
// half-bar case has its bar line placed by its stored drop, or by its kicks;
// with neither its bars stay held and its seams take the safe transition
// until the drop-only Backfill run measures them.
//
// Hot Mix decides with every policy option on (HOT_MIX_GRID_OPTIONS): the
// bar line on the main segment and the bar line from the kicks. Those options
// exist for this reader (kickEvidenceDue already measures the kicks for a
// reader with both on), and a show that turns Hot Mix on gets the whole rule
// set, never a weaker subset behind further switches. Every other reader (the
// report, the grid-timed transitions) keeps the policy's defaults.
//
// The stored grid is read through the same gate as every other on-air use of
// it (whole-beat-grid.ts cachedWholeBeatGridEvidence: the operator's
// whole-track grid switch, a ready grid of this very recording), and fitted
// through fitted-grid.ts fittedGridForRow, whose memo checks the stored bytes:
// a drop or kicks written onto a row keep its revision and are read at once.
//
// The picks read the same side. A Hot Mix show's tempo window judges each
// candidate on the tempo this module trusts (hot-mix-policy.ts mixTempoOf of
// hotMixSideOf), never on the stored head tempo, so a pick and the seam into
// it read one number. `hotMixTempoFor` is that read per candidate, memoised on
// everything the side depends on (the row's revision, a digest of its stored
// bytes, the recording's sizes, the head tempo), so a pool of a few hundred
// candidates costs one small row read each once fitted; `hotMixTempoCensus`
// is the same read over the whole library, for the show editor's count, paged
// and yielding between pages, kept as a snapshot.

import { setImmediate as yieldToLoop } from 'node:timers/promises';
import {
  cachedWholeBeatGridEvidence, gridEvidenceOf, gridEvidenceRowFor, storedGridEvidencePage, wholeBeatGridEnabled,
  type GridEvidenceRow, type WholeBeatGridEvidence,
} from './whole-beat-grid.js';
import { fitStoredGrid, fittedGridForRow, storedBytes, type FittedGridResult } from './fitted-grid.js';
import { mixTempoOf } from './hot-mix-policy.js';
import { fittedGridDecision, kickShiftedSegments, type FittedGridPolicyOptions } from './fitted-grid-policy.js';
import type { SeamSide } from './hot-mix-seam.js';

// The fewest beats a bar Hot Mix plans on (header: a two-beat bar is held).
export const MIN_BEATS_PER_BAR = 3;

// The policy options every Hot Mix decision passes (header).
export const HOT_MIX_GRID_OPTIONS: Readonly<Required<FittedGridPolicyOptions>> = Object.freeze({
  barsOnMainSegment: true,
  barsFromKicks: true,
});

export type HotMixGridSide =
  | { ok: true; side: SeamSide; bars: boolean; held: string[] }
  | { ok: false; reason: string };

// One side from its fit (null: no stored grid) and its head tempo
// (tracks.bpm, the policy's optional reference). Pure.
export function hotMixSideOf(fit: FittedGridResult | null, headBpm?: number | null): HotMixGridSide {
  if (!fit) return { ok: false, reason: 'no beat grid measured' };
  if (!fit.ok) return { ok: false, reason: `no beat grid fitted (${fit.reason})` };
  const d = fittedGridDecision(fit.grid, headBpm, HOT_MIX_GRID_OPTIONS);
  if (!d.bpm) return { ok: false, reason: `beat grid tempo not trusted (${d.held.join('; ')})` };
  const g = fit.grid;
  const wholeBar = g.beatsPerBar != null && g.beatsPerBar >= MIN_BEATS_PER_BAR;
  const bars = d.bars && wholeBar;
  const held = d.bars && !wholeBar ? [...d.held, `bars: ${g.beatsPerBar} beats a bar, a half-bar reading`] : d.held;
  const placed = bars ? kickShiftedSegments(g.segments, d.kick?.shift ?? 0) : g.segments;
  return {
    ok: true,
    bars,
    held,
    side: {
      bpm: g.bpm,
      beatsPerBar: g.beatsPerBar,
      residualMs: g.residualMs,
      segments: placed.map((s) => (bars ? { ...s } : { ...s, downbeatMs: null })),
    },
  };
}

// What the safe transition times a side's bar from (music/safe-out-policy.ts):
// the trusted side, else only the track's own stored tempo, which the safe
// transition folds into one bar and never matches against anything.
export function safeSideOf(g: HotMixGridSide, trackBpm: unknown): SeamSide | { bpm: number | null } {
  return g.ok ? g.side : { bpm: Number(trackBpm) || null };
}

// The head tempo a side is judged against: the library row's stored tempo,
// else the track's own. One rule for the planner and the picks.
export function hotMixHeadBpm(recordBpm: unknown, trackBpm?: unknown): number | null {
  return Number(recordBpm ?? trackBpm) || null;
}

// The side of a track's grid evidence (null: no ready grid).
function sideOfEvidence(evidence: WholeBeatGridEvidence | null, headBpm?: number | null): HotMixGridSide {
  if (!evidence) return hotMixSideOf(null, headBpm);
  const fit = evidence.stored ? fittedGridForRow(evidence.stored) : fitStoredGrid(evidence.grid);
  return hotMixSideOf(fit, headBpm);
}

// The side for a library track, read now. Never throws.
export function hotMixGridFor(trackId: string, headBpm?: number | null): HotMixGridSide {
  if (!wholeBeatGridEnabled()) return { ok: false, reason: 'no beat grid measured (whole-track beat grids are off)' };
  let evidence: ReturnType<typeof cachedWholeBeatGridEvidence> = null;
  try {
    evidence = cachedWholeBeatGridEvidence(trackId);
  } catch {
    evidence = null;
  }
  return sideOfEvidence(evidence, headBpm);
}

// The tempo memo (header): track id -> the key it was decided on and the
// tempo, or null for unknown. Bounded, oldest first out.
export const TEMPO_MEMO_MAX = 100_000;
const tempoMemo = new Map<string, { key: string; bpm: number | null }>();

function tempoKey(row: GridEvidenceRow, headBpm: number | null): string {
  return [row.revision ?? '', row.bytes ?? '', row.sourceBytes ?? '', headBpm ?? '', storedBytes(row)].join('\u0000');
}

function memoTempo(trackId: string, row: GridEvidenceRow | undefined, headBpm: number | null): number | null {
  if (!row?.revision) return null;
  const key = tempoKey(row, headBpm);
  const hit = tempoMemo.get(trackId);
  if (hit && hit.key === key) return hit.bpm;
  let bpm: number | null = null;
  try {
    bpm = mixTempoOf(sideOfEvidence(gridEvidenceOf(trackId, row), headBpm));
  } catch {
    bpm = null;
  }
  tempoMemo.delete(trackId);
  tempoMemo.set(trackId, { key, bpm });
  if (tempoMemo.size > TEMPO_MEMO_MAX) tempoMemo.delete(tempoMemo.keys().next().value!);
  return bpm;
}

// The tempo a Hot Mix pick judges this library track on (hot-mix-policy.ts
// mixTempoOf of hotMixGridFor's side, memoised), or null for unknown. Never
// throws.
export function hotMixTempoFor(trackId: string, headBpm: number | null): number | null {
  try {
    return memoTempo(trackId, gridEvidenceRowFor(trackId), headBpm);
  } catch {
    return null;
  }
}

// The whole library's Hot Mix tempos (track id -> tempo, trusted ones only),
// as of `at`. `tracks` counts the grids read.
export interface HotMixTempoCensus { at: number; tracks: number; tempos: Map<string, number> }
const CENSUS_PAGE = 200;
// A census this old is counted again on the next ask.
export const CENSUS_MAX_AGE_MS = 10 * 60_000;
let census: HotMixTempoCensus | null = null;
let counting: Promise<HotMixTempoCensus> | null = null;

// Count every stored grid once, a page at a time, yielding between pages so a
// first count over a large library never holds the event loop.
export async function countHotMixTempos(): Promise<HotMixTempoCensus> {
  const tempos = new Map<string, number>();
  let tracks = 0;
  let after = '';
  for (;;) {
    const page = storedGridEvidencePage(after, CENSUS_PAGE);
    if (!page.length) break;
    for (const row of page) {
      tracks++;
      const bpm = memoTempo(row.trackId, row, hotMixHeadBpm(row.headBpm));
      if (bpm != null) tempos.set(row.trackId, bpm);
    }
    after = page[page.length - 1].trackId;
    await yieldToLoop();
  }
  census = { at: Date.now(), tracks, tempos };
  return census;
}

// The last census, counting a new one first when there is none or it is
// stale. One count at a time; a failed count leaves the last one.
export async function hotMixTempoCensus(now = Date.now()): Promise<HotMixTempoCensus> {
  if (census && now - census.at < CENSUS_MAX_AGE_MS) return census;
  if (!counting) counting = countHotMixTempos().finally(() => { counting = null; });
  return counting;
}

// For tests: empty the memo and the census.
export function clearHotMixTempoMemo(): void {
  tempoMemo.clear();
  census = null;
}
