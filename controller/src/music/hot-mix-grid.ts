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
//     needs one). The safe transition alone still cuts and enters on the
//     fitted line (safeSideOf): it matches no bar against another, and a line
//     that may be half a bar off is on a beat, where a cut counted back from
//     the track's end is on none;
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

import {
  cachedWholeBeatGridEvidence, evidenceWanted, gridEvidenceOf, gridEvidenceRowFor, storedGridEvidencePage, wholeBeatGridEnabled,
  type GridEvidenceRow, type WholeBeatGridEvidence,
} from './whole-beat-grid.js';
import { fitStoredGrid, fittedGridForRow, storedBytes } from './fitted-grid.js';
import { mixTempoOf } from './hot-mix-policy.js';
import { MIN_BEATS_PER_BAR, hotMixSideOf, type HotMixGridSide } from './hot-mix-side.js';
import { trustedSegments, type SeamSide } from './hot-mix-seam.js';
import { barStructureOwed, readBarStructure, trustedBarLine, type BarStructureRead } from './bar-structure.js';
import { barStructureRow } from './library-db/bar-structure.js';
import { getDbNonce } from './library-db/handle.js';
import { backgroundYielder } from '../util/slice-yielder.js';

export { HOT_MIX_GRID_OPTIONS, MIN_BEATS_PER_BAR, hotMixSideOf, type HotMixGridSide } from './hot-mix-side.js';

// What the safe transition times a side's bar from (music/safe-out-policy.ts):
// the fitted bar line wherever the tempo is trusted, held bars included
// (header), a two-beat bar read as the half of a 4/4 one it is; else only the
// track's own stored tempo, which the safe transition folds into one bar and
// never matches against anything. A held tempo times nothing.
export function safeSideOf(g: HotMixGridSide, trackBpm: unknown): SeamSide | { bpm: number | null } {
  if (!g.ok) return { bpm: Number(trackBpm) || null };
  const { beatsPerBar } = g.side;
  return { ...g.side, segments: g.line, beatsPerBar: beatsPerBar != null && beatsPerBar < MIN_BEATS_PER_BAR ? 4 : beatsPerBar };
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

function evidenceFor(trackId: string): WholeBeatGridEvidence | null {
  try {
    return cachedWholeBeatGridEvidence(trackId);
  } catch {
    return null;
  }
}

const GRIDS_OFF = { ok: false as const, reason: 'no beat grid measured (whole-track beat grids are off)' };

// The side for a library track, read now. Never throws.
export function hotMixGridFor(trackId: string, headBpm?: number | null): HotMixGridSide {
  return wholeBeatGridEnabled() ? sideOfEvidence(evidenceFor(trackId), headBpm) : GRIDS_OFF;
}

// The same side with the bar structure measured on it (bar-structure.ts), from
// one read of the grid row, so the bars are always counted from the side's own
// bar line. What the queue plans a seam on, phrase placement included
// (phrase-mix-policy.ts). Never throws.
export interface HotMixTrack { side: HotMixGridSide; structure: BarStructureRead }
export function hotMixStructureFor(trackId: string, headBpm?: number | null): HotMixTrack {
  if (!wholeBeatGridEnabled()) return { side: GRIDS_OFF, structure: GRIDS_OFF };
  const evidence = evidenceFor(trackId);
  const side = sideOfEvidence(evidence, headBpm);
  return { side, structure: readBarStructure(trackId, evidence?.revision ?? '', side) };
}

// Everything hotMixStructureFor's answer depends on, from two small row reads,
// or null while the track has no grid or no measured bars at all: the key a
// reader of many tracks remembers its own answer on.
export function hotMixStructureKey(trackId: string, headBpm: number | null): string | null {
  const row = gridEvidenceRowFor(trackId);
  const bars = row?.revision ? barStructureRow(trackId) : undefined;
  return row && bars ? `${tempoKey(row, headBpm)}\u0000${bars.stamp}\u0000${bars.status}` : null;
}

// What a pick judges a track on: its tempo (null for unknown), and whether the
// seam planner can match its bars at all (hot-mix-seam.ts trustedSegments). A
// track with a tempo and no such bars airs a safe transition on both its sides.
export interface HotMixPickFacts { bpm: number | null; synced: boolean }
const UNKNOWN: HotMixPickFacts = Object.freeze({ bpm: null, synced: false });

// The tempo memo (header): track id -> the key it was decided on and its
// facts. Bounded, oldest first out.
export const TEMPO_MEMO_MAX = 100_000;
const tempoMemo = new Map<string, { key: string; facts: HotMixPickFacts; wants?: { evidence: boolean; stamp: string | null } }>();

function tempoKey(row: GridEvidenceRow, headBpm: number | null): string {
  return [row.revision ?? '', row.bytes ?? '', row.sourceBytes ?? '', headBpm ?? '', storedBytes(row)].join('\u0000');
}

function memoFacts(trackId: string, row: GridEvidenceRow | undefined, headBpm: number | null): HotMixPickFacts {
  if (!row?.revision) return UNKNOWN;
  const key = tempoKey(row, headBpm);
  const hit = tempoMemo.get(trackId);
  if (hit && hit.key === key) return hit.facts;
  let facts = UNKNOWN;
  try {
    const side = sideOfEvidence(gridEvidenceOf(trackId, row), headBpm);
    facts = { bpm: mixTempoOf(side), synced: side.ok && trustedSegments(side.side).length > 0 };
  } catch {
    facts = UNKNOWN;
  }
  tempoMemo.delete(trackId);
  tempoMemo.set(trackId, { key, facts });
  if (tempoMemo.size > TEMPO_MEMO_MAX) tempoMemo.delete(tempoMemo.keys().next().value!);
  return facts;
}

// What a Hot Mix pick judges this library track on (hotMixGridFor's side,
// memoised). Never throws.
export function hotMixPickFactsFor(trackId: string, headBpm: number | null): HotMixPickFacts {
  try {
    return memoFacts(trackId, gridEvidenceRowFor(trackId), headBpm);
  } catch {
    return UNKNOWN;
  }
}

// Its tempo alone (hot-mix-policy.ts mixTempoOf), or null for unknown.
export function hotMixTempoFor(trackId: string, headBpm: number | null): number | null {
  return hotMixPickFactsFor(trackId, headBpm).bpm;
}

// Whether a stored grid still wants the bar-line job (whole-beat-grid.ts
// gridEvidenceDue with structures, the same answer): its drop or kicks, or the
// structure and phase of the line it is trusted on. What the grid alone
// decides is kept with its tempo, so only a first count fits it.
function barLinesOwed(trackId: string, row: GridEvidenceRow, headBpm: number | null): boolean {
  const entry = tempoMemo.get(trackId);
  if (!entry) return false;
  if (!entry.wants) {
    const evidence = gridEvidenceOf(trackId, row);
    const fit = evidence && (evidence.stored ? fittedGridForRow(evidence.stored) : fitStoredGrid(evidence.grid));
    const { drop, kicks } = fit ? evidenceWanted(evidence.grid, headBpm, fit) : { drop: false, kicks: false };
    entry.wants = { evidence: drop || kicks, stamp: trustedBarLine(row.revision ?? '', hotMixSideOf(fit, headBpm))?.stamp ?? null };
  }
  return entry.wants.evidence || (entry.wants.stamp !== null && barStructureOwed(trackId, entry.wants.stamp));
}

// The whole library's Hot Mix tempos (track id -> tempo, trusted ones only),
// as of `at`. `tracks` counts the grids read, `barLinesOwed` those that still
// want the bar-line job, `library` names the open library.
export interface HotMixTempoCensus { at: number; library: string; tracks: number; barLinesOwed: number; tempos: Map<string, number> }
const CENSUS_PAGE = 50;
// A census this old is counted again on the next ask.
export const CENSUS_MAX_AGE_MS = 10 * 60_000;
let census: HotMixTempoCensus | null = null;
let counting: Promise<HotMixTempoCensus> | null = null;
let expired = 0;

// The last count's figure for the open library, or null before one. A pure read.
export function countedBarLinesOwed(): number | null {
  return census?.library === getDbNonce() ? census.barLinesOwed : null;
}

// A job that measured grids ended: the next ask counts again, and a count
// under way is not kept.
export function expireHotMixCensus(): void {
  census = null;
  expired++;
}

// Count every stored grid once, a page at a time, yielding by elapsed time (a
// first count fits every grid) so it never holds the event loop. A row is
// judged as its page read it, and its memo entry is keyed on that row, so one
// that changed meanwhile is judged again by its next reader.
export async function countHotMixTempos(): Promise<HotMixTempoCensus> {
  const library = getDbNonce();
  const asked = expired;
  const tempos = new Map<string, number>();
  let tracks = 0;
  let owed = 0;
  let after = '';
  const pause = backgroundYielder();
  // Another library opened meanwhile: the pages left would be its own.
  while (library === getDbNonce()) {
    const page = storedGridEvidencePage(after, CENSUS_PAGE);
    if (!page.length) break;
    for (const row of page) {
      tracks++;
      const head = hotMixHeadBpm(row.headBpm);
      const { bpm } = memoFacts(row.trackId, row, head);
      if (bpm != null) tempos.set(row.trackId, bpm);
      if (pause.due()) await pause.now();
      if (barLinesOwed(row.trackId, row, head)) owed++;
      if (pause.due()) await pause.now();
    }
    after = page[page.length - 1].trackId;
  }
  const counted = { at: Date.now(), library, tracks, barLinesOwed: owed, tempos };
  if (asked === expired && library === getDbNonce()) census = counted;
  return counted;
}

// The last census, counting a new one first when there is none or it is
// stale. One count at a time; a failed count leaves the last one.
export async function hotMixTempoCensus(now = Date.now()): Promise<HotMixTempoCensus> {
  if (census && census.library === getDbNonce() && now - census.at < CENSUS_MAX_AGE_MS) return census;
  if (!counting) counting = countHotMixTempos().finally(() => { counting = null; });
  return counting;
}

// For tests: empty the memo and the census.
export function clearHotMixTempoMemo(): void {
  tempoMemo.clear();
  census = null;
}
