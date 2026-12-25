// Hold the unsent tail until its successor is known or the hard deadline requires intrinsic
// stamps. Pick the successor early enough for selection and a cached stem render. #749,
// scripts/drain-policy.test.ts..
export const DRAIN_DEADLINE_SEC = 120;

// A stem mix's successor needs time for missing evidence, extraction and
// tempo-stretch rendering before the same mixer commitment cutoff.
export const STEM_BEATS_PICK_LEAD_SEC = 480;

// The least time before a held track airs at which its successor should already
// be chosen, so a Stem Beats render has its whole budget: a pick, up to 20 s of
// missing evidence, up to 115 s of render and the 50 s reserve
// (stem-beats-prep-policy.ts). Waiting for the track before it to start gave the
// render only that track's own length, and over two days of a live station 39%
// of songs were too short to leave the 97 s a long render takes.
export const STEM_BEATS_PICK_AHEAD_SEC = 210;

// Past this the held item is sent with track-intrinsic stamps only: Liquidsoap
// needs the next track resolved well before the crossfade. Never risk dead air
// for a prettier seam.
export const HARD_DEADLINE_SEC = 45;

// Minimum gap between deadline-pick ATTEMPTS. The watcher re-enters every 1.5s,
// so without this a fast-failing pick re-fires ~50 times per window. A
// successful pick self-limits, so this only meters failures.
export const DEADLINE_PICK_COOLDOWN_SEC = 25;

// Effective on-air span: [cue_in, min(duration, cue_out)]. Cue values are
// absolute file offsets while startedAt is stamped at cue_in, so the skipped
// head must not count toward the remaining clock.
export function playableDurationSec(
  durationSec: number | null | undefined,
  cueOutSec?: number | null,
  cueInSec?: number | null,
): number | null {
  const dur = typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null;
  if (dur == null) return null;
  const cueOut = typeof cueOutSec === 'number' && Number.isFinite(cueOutSec) && cueOutSec > 0 ? cueOutSec : null;
  const cueIn = typeof cueInSec === 'number' && Number.isFinite(cueInSec) && cueInSec > 0 ? cueInSec : 0;
  return Math.max(0, Math.min(dur, cueOut ?? dur) - cueIn);
}

// Seconds left before the on-air track's EFFECTIVE end (playable span after
// both cue points), so a capped or trimmed track ends when Liquidsoap does.
// Null when unknowable; callers treat null as "cannot schedule" and drain
// eagerly.
export function remainingSec(
  nowMs: number,
  startedAtMs: number | null | undefined,
  durationSec: number | null | undefined,
  cueOutSec?: number | null,
  cueInSec?: number | null,
): number | null {
  if (typeof startedAtMs !== 'number' || !Number.isFinite(startedAtMs)) return null;
  const playable = playableDurationSec(durationSec, cueOutSec, cueInSec);
  if (playable == null) return null;
  return (startedAtMs + playable * 1000 - nowMs) / 1000;
}

// Runway kept for the commit tail after the intro render in one drain pass:
// the bed and track handoff writes (up to 5s each), the loudness lookup and the
// annotate. The pre-render must never eat into it.
export const DRAIN_COMMIT_RESERVE_SEC = 12;

// Below this there is no honest render window left — starting a TTS call that
// cannot finish only delays the music commit for a WAV nobody will use.
export const MIN_PRERENDER_BUDGET_SEC = 5;

// Intro pre-render budget: null is unbounded when air time is unknown; zero skips pre-render;
// positive values bound the wait. airIntro can render the script later without delaying music.
// #1409.
export function introRenderBudgetSec(remaining: number | null): number | null {
  if (remaining == null) return null;
  const budget = remaining - DRAIN_COMMIT_RESERVE_SEC;
  return budget >= MIN_PRERENDER_BUDGET_SEC ? budget : 0;
}

// The cue-landing probe's own ceiling (#2003): one ffprobe read of Y around its cue.
export const CUE_PROBE_TIMEOUT_MS = 2000;

// The mount check's own ceiling (#2222): one `path_readable` round trip about the
// pick's file. radio.liq bounds its own test at 1 s on a hung mount, so this is a
// little over that, and a slow but honest answer still counts.
export const MOUNT_CHECK_TIMEOUT_MS = 1500;

// What a question asked between the intro render and Y's next.txt write may spend,
// in ms: what the commit reserve leaves, capped at the question's own ceiling. An
// unknown clock gets the ceiling, and zero skips the question.
function preCommitBudgetMs(remaining: number | null, ceilingMs: number): number {
  if (remaining == null) return ceilingMs;
  const budgetMs = Math.floor((remaining - DRAIN_COMMIT_RESERVE_SEC) * 1000);
  return budgetMs > 0 ? Math.min(ceilingMs, budgetMs) : 0;
}

// Cue-landing probe budget, in ms. Zero skips the probe: no stamp, and the
// clip -> Y seam aligns on the cue as it did before the probe existed.
export function cueProbeBudgetMs(remaining: number | null): number {
  return preCommitBudgetMs(remaining, CUE_PROBE_TIMEOUT_MS);
}

// Budget for asking the mixer whether it can read the pick's own file, in ms
// (music/library-mount.ts mixerReadablePath). Zero asks nothing and the pick
// streams, the side that never loses the music.
export function mountCheckBudgetMs(remaining: number | null): number {
  return preCommitBudgetMs(remaining, MOUNT_CHECK_TIMEOUT_MS);
}

type DrainAction = 'send-pair' | 'send-intrinsic' | 'hold';

// A successor releases the held item with pair stamps, including a listener request; preserve
// FIFO. Without a successor, hold until the deadline or send intrinsic stamps when timing is
// unavailable.
export function drainAction(opts: {
  pairDrain: boolean;
  hasSuccessor: boolean;
  remainingSec: number | null;
}): DrainAction {
  if (opts.hasSuccessor) return opts.pairDrain ? 'send-pair' : 'send-intrinsic';
  if (!opts.pairDrain) return 'send-intrinsic';
  if (opts.remainingSec == null) return 'send-intrinsic';
  if (opts.remainingSec < HARD_DEADLINE_SEC) return 'send-intrinsic';
  return 'hold';
}

// Whether the deadline routine fires the successor pick this tick: inside the
// deadline window and not past the hard deadline, which owns the endgame.
export function shouldDeadlinePick(remaining: number | null, leadSec = DRAIN_DEADLINE_SEC): boolean {
  return remaining != null && remaining < leadSec && remaining >= HARD_DEADLINE_SEC;
}

// Whether to choose the held tail's successor while the track ahead of the tail
// is with the mixer but not on air yet. It happens as late as the render allows,
// never as soon as the mixer has that track, because a listener request waits
// behind every song already picked.
//
// Never across a show change: a pick made two songs out knows nothing of the
// handoff the change needs, and the final outgoing track has to be the one its
// own cycle confirms (docs/internals/show-boundary-handoffs.md). So a boundary
// before the tail ends, plus the pick's own look-ahead, leaves the pick to the
// ordinary deadline. So does any length that is not known.
export function shouldPickAhead(opts: {
  untilTailSec: number | null;
  tailSec: number | null;
  nowMs: number;
  // The next show change, asked only once everything cheaper has passed: it
  // walks the schedule, and the watcher asks every 1.5 s.
  boundaryMs: () => number | null;
  lookaheadSec: number;
}): boolean {
  const { untilTailSec, tailSec } = opts;
  if (!shouldDeadlinePick(untilTailSec, STEM_BEATS_PICK_AHEAD_SEC) || tailSec == null || tailSec <= 0) return false;
  const boundaryMs = opts.boundaryMs();
  return boundaryMs == null || boundaryMs > opts.nowMs + (untilTailSec! + tailSec + opts.lookaheadSec) * 1000;
}
