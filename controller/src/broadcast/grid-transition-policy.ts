// Which whole-track grid timing, if any, a handoff proposes to the mixer. The
// drain (queue.ts `uri()`) hands over plain facts about the outgoing item and
// its paired successor; every rule about which seams take grid timing lives
// here, and the grid itself is read only once a seam qualifies.
//
// Eligibility, before any grid is read:
//   - streamed only: the mixer proves the grid against the bytes it downloads
//     (radio.liq remember_subhttp_grid), and a track read from the library
//     mount has no such proof, so it keeps today's timing;
//   - no stem blend: the clip seam owns the exit and is aligned on its own cue;
//   - no DJ Hot Mix stamp on the item, at either end: the Hot Mix planner
//     (queue.planHotMixSeam) placed its cut and cue-in on the fitted grid, and
//     the mixer times that seam from those stamps; a second timing on the same
//     seam is the bug;
//   - a cutoff is the track-length cap or the show-boundary cut, when it is
//     the cue the item ends on. Otherwise the seam must be an ordinary one:
//     the track carries a cross stamp, no show fade (a boundary cut is a plain
//     fade on the existing cue, ./CLAUDE.md), no length cap in force, and one
//     of: an operator washout (an automatic washout is the cap's own canvas
//     and is never re-timed), a loop (never under any washout, as the mixer
//     arms it), or a plain pair whose incoming side has no sweep, dissolve or
//     blend.
//
// Precedence, once a grid is read:
//   1. A cutoff moves to the downbeat up to half a second before it, never
//      later, and never inside the minimum play (the show boundary's own floor
//      or the station's minimum track length). It outranks every gesture, and
//      when the grid cannot support it nothing else is proposed.
//   2. Otherwise the seam's gesture takes grid timing in this order: washout
//      (echo tap from the measured pulse), loop (a measured bar from a
//      downbeat), chop on the incoming side (the outgoing track's beat phase),
//      then, only for a plain pair with no gesture armed, a crossfade that
//      starts on a downbeat. A gesture whose timing the grid cannot support
//      keeps its own fallback rather than borrowing the pair crossfade.
//
// Every proposal can only shorten a crossfade or end a track earlier, and any
// timing the grid cannot support returns null, which keeps today's stamps.
// A cross or loop proposal shorter than the stamp is returned as
// `exitOverlapSec`, the overlap the seam forecast reads (queue/pure.ts
// exitOverlapSec). The proposal is conditional: radio.liq applies it only after
// the downloaded bytes' SHA-256 matches the grid's source (liquidsoap/CLAUDE.md).
// Pinned by scripts/grid-transition-policy.test.ts.
import * as mix from '../music/mix.js';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import type { GridTransition } from '../music/subsonic.js';

export interface GridSeamFacts {
  // The drain streams this item (no local path), so the mixer can prove it.
  streamed: boolean;
  stemBlend: boolean;
  // The item carries a DJ Hot Mix stamp (mix or safe, in or out); absent = no.
  hotMix?: boolean;
  showFade: boolean;
  // The length cap's cue when this track runs past it (track-floor capCueOutSec).
  durationCapSec: number | null;
  // The show-boundary cut's cue, when one ends this track.
  boundaryCueSec: number | null;
  // The cue the item ends on and starts from, as the drain resolved them.
  cueOutSec?: number;
  cueInSec?: number;
  // The track's own cross stamp, and the station crossfade that caps it.
  crossSec?: number;
  maxCrossSec: number | null;
  washout: boolean;
  washoutAuto: boolean;
  loop: boolean;
  // The paired incoming track, null when the seam is not a pair handoff.
  successor: { sweep?: boolean; dissolve?: boolean; blend?: boolean; chop?: boolean } | null;
  nextIntroMs: number | null;
  minPlaySec: { cap: number; boundary: number };
}

export interface GridDecision {
  transition: GridTransition;
  // The cutoff an exit replaces, held until the mixer reports its cue.
  baselineSec?: number;
  // A cross or loop that shortens the outgoing's exit overlap.
  exitOverlapSec?: number;
}

// Why a seam gets no grid timing: the first rule that refused it, or the
// grid's own answer. The drain logs it for a streamed handoff, so an operator
// can see why grid timing did not reach air.
export type GridSeamRefusal =
  | 'library-mount' | 'stem-blend' | 'hot-mix' | 'no-cross-stamp' | 'show-fade' | 'length-cap'
  | 'no-pair' | 'incoming-gesture' | 'no-grid' | 'grid-timing';

export function gridSeamDecision(
  facts: GridSeamFacts,
  readGrid: () => WholeTrackBeatGrid | null,
): { decision: GridDecision; refusal: null } | { decision: null; refusal: GridSeamRefusal } {
  const refuse = (refusal: GridSeamRefusal) => ({ decision: null, refusal } as const);
  const accept = (decision: GridDecision | null) => (decision ? { decision, refusal: null } as const : refuse('grid-timing'));
  if (!facts.streamed) return refuse('library-mount');
  if (facts.stemBlend) return refuse('stem-blend');
  if (facts.hotMix) return refuse('hot-mix');
  const cutoff = facts.cueOutSec != null
    && (facts.cueOutSec === facts.durationCapSec || facts.cueOutSec === facts.boundaryCueSec)
    ? facts.cueOutSec : undefined;
  const washout = facts.washout && !facts.washoutAuto;
  const loop = facts.loop && !facts.washout;
  const next = facts.successor;
  const pair = !!next && !(next.sweep || next.dissolve || next.blend);
  const crossSec = facts.crossSec;
  if (cutoff == null) {
    if (crossSec == null) return refuse('no-cross-stamp');
    if (facts.showFade) return refuse('show-fade');
    if (facts.durationCapSec != null) return refuse('length-cap');
    if (!(washout || loop || pair)) return refuse(next ? 'incoming-gesture' : 'no-pair');
  }

  const grid = readGrid();
  if (!grid) return refuse('no-grid');

  if (cutoff != null) {
    const minPlaySec = cutoff === facts.boundaryCueSec ? facts.minPlaySec.boundary : facts.minPlaySec.cap;
    const seconds = mix.gridEarlyExitSec(grid, cutoff, facts.cueInSec ?? 0, minPlaySec);
    return accept(seconds == null ? null : {
      transition: { kind: 'exit', source: grid.source, seconds, baselineSec: cutoff },
      baselineSec: cutoff,
    });
  }
  if (crossSec == null) return refuse('no-cross-stamp');
  const window = { crossSec, cueInSec: facts.cueInSec, cueOutSec: facts.cueOutSec, maxSec: facts.maxCrossSec };
  const shortens = (seconds: number) => (seconds < crossSec ? { exitOverlapSec: seconds } : {});
  if (washout) {
    const timing = mix.gridWashoutTiming(grid, window);
    return accept(timing ? { transition: { kind: 'washout', source: grid.source, ...timing } } : null);
  }
  if (loop) {
    const timing = mix.gridLoopTiming(grid, window);
    return accept(timing ? { transition: { kind: 'loop', source: grid.source, ...timing }, ...shortens(timing.seconds) } : null);
  }
  if (next?.chop) {
    const timing = mix.gridChopTiming(grid, window);
    return accept(timing ? { transition: { kind: 'chop', source: grid.source, ...timing } } : null);
  }
  const seconds = mix.downbeatCrossSeconds(grid, { ...window, nextIntroMs: facts.nextIntroMs });
  return accept(seconds == null ? null : { transition: { kind: 'cross', source: grid.source, seconds }, ...shortens(seconds) });
}
