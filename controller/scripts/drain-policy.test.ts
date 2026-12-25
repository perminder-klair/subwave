// Pins the pair-drain policy state machine (broadcast/drain-policy.ts) — the
// pure maths behind WHEN a queued track is handed to Liquidsoap (feature:
// pair-aware transitions, the #749 fix).
// node:assert-via-tsx style, matching scripts/outro-mix.test.ts.

import assert from 'node:assert/strict';
import {
  remainingSec, drainAction, shouldDeadlinePick, introRenderBudgetSec, cueProbeBudgetMs, mountCheckBudgetMs,
  seamOverlapSec, seamWindowSec, unknownLandingAction,
  DRAIN_DEADLINE_SEC, HARD_DEADLINE_SEC, DEADLINE_PICK_COOLDOWN_SEC, STEM_BEATS_PICK_LEAD_SEC, HOT_MIX_PICK_LEAD_SEC, successorPickLeadSec, STEM_BEATS_PICK_AHEAD_SEC, shouldPickAhead,
  DRAIN_COMMIT_RESERVE_SEC, MIN_PRERENDER_BUDGET_SEC, CUE_PROBE_TIMEOUT_MS, MOUNT_CHECK_TIMEOUT_MS,
  MIXER_SEAM_SLACK_SEC, SEAM_HANDOFF_MARGIN_SEC, HOT_MIX_CUE_PROBE_TIMEOUT_MS,
} from '../src/broadcast/drain-policy.js';
import { stemBeatsRenderBudgetMs } from '../src/broadcast/stem-beats-prep-policy.js';

// ── remainingSec ─────────────────────────────────────────────────────────────

const T0 = 1_700_000_000_000; // arbitrary epoch anchor

// 200s track, 60s elapsed → 140s left.
assert.equal(remainingSec(T0 + 60_000, T0, 200), 140, 'plain remaining');
// A stamped cue_out shortens the effective end (length-capped track).
assert.equal(remainingSec(T0 + 60_000, T0, 600, 200), 140, 'cue_out caps the effective end');
// A cue_in shortens the on-air span too: startedAt is stamped when the cued
// audio begins, not at byte zero. Forgetting this delays the deadline by the
// skipped head and can leave too little time to hand the successor over.
assert.equal(remainingSec(T0 + 60_000, T0, 200, null, 30), 110, 'cue_in shortens the effective span');
// Both cues describe absolute offsets in the file, so the playable span is
// cue_out - cue_in rather than either value on its own.
assert.equal(remainingSec(T0 + 60_000, T0, 600, 200, 30), 110, 'cue pair bounds the playable span');
// A cue pair that would invert (a degenerate stamp) floors at zero rather than
// running the clock backwards.
assert.equal(remainingSec(T0, T0, 200, 30, 60), 0, 'an inverted cue pair floors at zero');
// cue_out longer than the track never extends it.
assert.equal(remainingSec(T0 + 60_000, T0, 200, 600), 140, 'duration wins when shorter than the cue');
// Past the end goes negative (stale current) — callers treat it as expired.
assert.equal(remainingSec(T0 + 300_000, T0, 200), -100, 'expired goes negative');
// Unknowable inputs → null, never a guess.
assert.equal(remainingSec(T0, null, 200), null, 'no start stamp → null');
assert.equal(remainingSec(T0, T0, null), null, 'no duration → null');
assert.equal(remainingSec(T0, T0, 0), null, 'zero duration → null');
assert.equal(remainingSec(T0, T0, NaN), null, 'NaN duration → null');

// ── drainAction ──────────────────────────────────────────────────────────────

// Successor known → pair-drain immediately, no reason to wait.
assert.equal(
  drainAction({ pairDrain: true, hasSuccessor: true, remainingSec: 500 }),
  'send-pair',
  'successor known → send-pair',
);
// Feature off → today's eager intrinsic drain, even with a successor
// (pair stamps are the feature; without it nothing changes byte-for-byte).
assert.equal(
  drainAction({ pairDrain: false, hasSuccessor: true, remainingSec: 500 }),
  'send-intrinsic',
  'pairDrain off + successor → intrinsic',
);
assert.equal(
  drainAction({ pairDrain: false, hasSuccessor: false, remainingSec: 500 }),
  'send-intrinsic',
  'pairDrain off → intrinsic',
);
// Unknowable clock (boot, recover, untracked auto play) → intrinsic.
assert.equal(
  drainAction({ pairDrain: true, hasSuccessor: false, remainingSec: null }),
  'send-intrinsic',
  'unknown remaining → intrinsic',
);
// Plenty of time, no successor yet → hold for the deadline pick.
assert.equal(
  drainAction({ pairDrain: true, hasSuccessor: false, remainingSec: 500 }),
  'hold',
  'time to spare → hold',
);
// Still inside the pick window → keep holding.
assert.equal(
  drainAction({ pairDrain: true, hasSuccessor: false, remainingSec: HARD_DEADLINE_SEC + 1 }),
  'hold',
  'above the hard deadline → hold',
);
// Hard deadline passed without a successor → send with intrinsic stamps.
// Never risk dead air for a prettier seam.
assert.equal(
  drainAction({ pairDrain: true, hasSuccessor: false, remainingSec: HARD_DEADLINE_SEC - 1 }),
  'send-intrinsic',
  'past the hard deadline → intrinsic',
);
assert.equal(
  drainAction({ pairDrain: true, hasSuccessor: false, remainingSec: -10 }),
  'send-intrinsic',
  'expired clock → intrinsic',
);

// ── shouldDeadlinePick ───────────────────────────────────────────────────────

// Fires only inside [HARD, DRAIN) — before the window there's nothing to do,
// past the hard deadline the intrinsic fallback owns the endgame.
assert.equal(shouldDeadlinePick(null), false, 'unknown clock → no deadline pick');
assert.equal(shouldDeadlinePick(DRAIN_DEADLINE_SEC + 1), false, 'before the window → no pick');
assert.equal(shouldDeadlinePick(DRAIN_DEADLINE_SEC - 1), true, 'inside the window → pick');
assert.equal(shouldDeadlinePick(HARD_DEADLINE_SEC), true, 'window includes the hard boundary');
assert.equal(shouldDeadlinePick(HARD_DEADLINE_SEC - 1), false, 'past hard deadline → no pick');
assert.equal(shouldDeadlinePick(-5), false, 'expired → no pick');
assert.equal(shouldDeadlinePick(200, STEM_BEATS_PICK_LEAD_SEC), true, 'Stem Beats has time to prepare before the ordinary window');
assert.equal(shouldDeadlinePick(360, STEM_BEATS_PICK_LEAD_SEC), true, 'long tracks give Stem Beats more preparation time');
assert.equal(shouldDeadlinePick(STEM_BEATS_PICK_LEAD_SEC, STEM_BEATS_PICK_LEAD_SEC), false);
assert.equal(shouldDeadlinePick(HARD_DEADLINE_SEC - 1, STEM_BEATS_PICK_LEAD_SEC), false, 'Stem Beats respects the same hard cutoff');
{
  const off = { stemMixes: false, hotMix: false };
  assert.equal(successorPickLeadSec(off), undefined, 'every other station keeps the ordinary window');
  assert.equal(successorPickLeadSec({ ...off, hotMix: true }), HOT_MIX_PICK_LEAD_SEC);
  assert.equal(successorPickLeadSec({ stemMixes: true, hotMix: true }), STEM_BEATS_PICK_LEAD_SEC);
  assert.ok(HOT_MIX_PICK_LEAD_SEC - HARD_DEADLINE_SEC > 93, 'a 93 s pick round still beats the hard deadline');
}

// ── shouldPickAhead ──────────────────────────────────────────────────────────

// The held tail airs in 200s and plays 180s; the look-ahead is 120s, so a show
// change has to be more than 500s away.
const ahead = (over: Partial<Parameters<typeof shouldPickAhead>[0]> = {}) => shouldPickAhead({
  untilTailSec: 200, tailSec: 180, nowMs: T0, boundaryMs: () => null, lookaheadSec: 120, ...over,
});
assert.equal(ahead(), true, 'inside the lead, no show change in sight');
assert.equal(ahead({ untilTailSec: STEM_BEATS_PICK_AHEAD_SEC }), false, 'never sooner than the render needs');
assert.equal(ahead({ untilTailSec: HARD_DEADLINE_SEC - 1 }), false, 'the hard deadline still owns the endgame');
assert.equal(ahead({ untilTailSec: null }), false, 'unknown clock');
assert.equal(ahead({ tailSec: null }), false, 'a tail of unknown length could reach any show change');
assert.equal(ahead({ boundaryMs: () => T0 + 501_000 }), true, 'a show change past the tail and its look-ahead');
assert.equal(ahead({ boundaryMs: () => T0 + 500_000 }), false, 'a show change the pick could reach');
ahead({ untilTailSec: 300, boundaryMs: () => assert.fail('the schedule was walked before it was needed') });
// What the lead is for: the evidence, the longest render seen and the reserve.
assert.ok(stemBeatsRenderBudgetMs(STEM_BEATS_PICK_AHEAD_SEC - 5 - 20) >= 115_000);

// The two deadlines must leave a real pick+render window between them.
assert.ok(DRAIN_DEADLINE_SEC - HARD_DEADLINE_SEC >= 60, 'pick window is at least a minute');

// The failure-retry cooldown must be long enough to matter against the 1.5s
// watcher tick, yet short enough that the pick window still fits at least two
// honest attempts — the deadline routine is a backstop, not a single shot.
assert.ok(DEADLINE_PICK_COOLDOWN_SEC >= 10, 'cooldown actually meters the 1.5s tick');
assert.ok(
  (DRAIN_DEADLINE_SEC - HARD_DEADLINE_SEC) / DEADLINE_PICK_COOLDOWN_SEC >= 2,
  'pick window fits at least two attempts',
);

// ── introRenderBudgetSec ─────────────────────────────────────────────────────
// The drain verdict only decides "send"; the intro pre-render sits between the
// verdict and the next.txt write, and on a slow local TTS engine it can outlast
// the runway (#1409). The budget is what keeps music commitment off the speech
// critical path.

// Unknowable clock → unbounded, exactly today's behaviour. No seam is known to
// be at risk, so there is no basis for cutting a render short.
assert.equal(introRenderBudgetSec(null), null, 'unknown clock → unbounded render');

// Plenty of runway → render freely, minus the commit reserve.
assert.equal(introRenderBudgetSec(300), 300 - DRAIN_COMMIT_RESERVE_SEC, 'long runway → runway minus reserve');

// The boundary: a budget of exactly the minimum still renders.
assert.equal(
  introRenderBudgetSec(DRAIN_COMMIT_RESERVE_SEC + MIN_PRERENDER_BUDGET_SEC),
  MIN_PRERENDER_BUDGET_SEC,
  'exactly the minimum window still renders',
);
// One second under it → skip. A render that cannot finish only delays the music.
assert.equal(
  introRenderBudgetSec(DRAIN_COMMIT_RESERVE_SEC + MIN_PRERENDER_BUDGET_SEC - 1),
  0,
  'below the minimum window → skip the pre-render',
);

// The reserve itself is never spent on speech: at exactly the reserve, and
// anywhere below it, the answer is skip — including an expired clock, where the
// seam has already passed and the only useful act is committing the music.
assert.equal(introRenderBudgetSec(DRAIN_COMMIT_RESERVE_SEC), 0, 'no runway past the reserve → skip');
assert.equal(introRenderBudgetSec(5), 0, 'almost no runway → skip');
assert.equal(introRenderBudgetSec(0), 0, 'seam is now → skip');
assert.equal(introRenderBudgetSec(-30), 0, 'expired clock → skip, never a negative budget');

// A budget is never negative — the call site feeds it to setTimeout.
for (const r of [-100, -1, 0, 1, 11, 12, 17, 18, 60, 600]) {
  const b = introRenderBudgetSec(r);
  assert.ok(b != null && b >= 0, `budget for remaining=${r} is non-negative`);
}

// The hard-deadline drain is the emergency path — the pick did NOT land in time
// and Liquidsoap must have the track resolved before the crossfade. Whatever
// render window survives there must leave the commit reserve intact.
const atHardDeadline = introRenderBudgetSec(HARD_DEADLINE_SEC);
assert.ok(
  atHardDeadline != null && atHardDeadline <= HARD_DEADLINE_SEC - DRAIN_COMMIT_RESERVE_SEC,
  'a hard-deadline drain still reserves the commit tail',
);

// The reserve must cover the commit tail it is named for: two writeHandoff
// waits (5s each) plus slack. Shrinking it below that reintroduces #1409.
assert.ok(DRAIN_COMMIT_RESERVE_SEC >= 10, 'reserve covers both 5s handoff waits');

// ── cueProbeBudgetMs ─────────────────────────────────────────────────────────
// The cue-landing probe (#2003) sits after the intro render, right before Y's
// next.txt write. A render may spend everything down to the commit reserve, so
// a flat probe timeout would come out of the reserve itself.

// Unknown clock → the probe's own ceiling, never unbounded.
assert.equal(cueProbeBudgetMs(null), CUE_PROBE_TIMEOUT_MS, 'unknown clock → the ceiling');

// Plenty of runway (Y drains ~HARD_DEADLINE_SEC ahead) → the ceiling.
assert.equal(cueProbeBudgetMs(HARD_DEADLINE_SEC), CUE_PROBE_TIMEOUT_MS, 'hard-deadline runway → the ceiling');

// Just past the reserve → only what is left past it.
assert.equal(cueProbeBudgetMs(DRAIN_COMMIT_RESERVE_SEC + 0.5), 500, 'half a second past the reserve → 500ms');

// After a render that spent the runway down to the reserve, the probe is skipped.
assert.equal(cueProbeBudgetMs(DRAIN_COMMIT_RESERVE_SEC), 0, 'at the reserve → skip');
assert.equal(cueProbeBudgetMs(DRAIN_COMMIT_RESERVE_SEC - 1), 0, 'inside the reserve → skip');
assert.equal(cueProbeBudgetMs(-30), 0, 'expired clock → skip, never a negative timeout');

// Never negative, never past the ceiling, never past the runway beyond the reserve.
for (const r of [-100, -1, 0, 1, 11, 12, 12.001, 12.5, 13, 14, 17, 45, 600]) {
  const b = cueProbeBudgetMs(r);
  assert.ok(b >= 0 && b <= CUE_PROBE_TIMEOUT_MS, `probe budget for remaining=${r} is within [0, ceiling]`);
  assert.ok(b <= Math.max(0, (r - DRAIN_COMMIT_RESERVE_SEC) * 1000), `probe budget for remaining=${r} leaves the reserve`);
}

// ── mountCheckBudgetMs ───────────────────────────────────────────────────────
// The pick's own path_readable question (#2222) sits in the same pre-commit
// window as the cue probe, so it shares the reserve arithmetic under its own
// ceiling. Zero asks nothing and the pick streams.
assert.equal(mountCheckBudgetMs(null), MOUNT_CHECK_TIMEOUT_MS, 'unknown clock → the ceiling');
assert.equal(mountCheckBudgetMs(HARD_DEADLINE_SEC), MOUNT_CHECK_TIMEOUT_MS, 'hard-deadline runway → the ceiling');
assert.equal(mountCheckBudgetMs(DRAIN_COMMIT_RESERVE_SEC + 0.5), 500, 'half a second past the reserve → 500ms');
assert.equal(mountCheckBudgetMs(DRAIN_COMMIT_RESERVE_SEC), 0, 'at the reserve → stream without asking');
assert.equal(mountCheckBudgetMs(-30), 0, 'expired clock → stream, never a negative timeout');
assert.ok(MOUNT_CHECK_TIMEOUT_MS > 1000, "past radio.liq's own 1 s bound on a hung mount, so its no can arrive");
for (const r of [-100, -1, 0, 1, 11, 12, 12.001, 12.5, 13, 14, 17, 45, 600]) {
  const b = mountCheckBudgetMs(r);
  assert.ok(b >= 0 && b <= MOUNT_CHECK_TIMEOUT_MS, `mount check budget for remaining=${r} is within [0, ceiling]`);
  assert.ok(b <= Math.max(0, (r - DRAIN_COMMIT_RESERVE_SEC) * 1000), `mount check budget for remaining=${r} leaves the reserve`);
}

// ── seamOverlapSec / seamWindowSec ───────────────────────────────────────────
// The mixer asks for the next track when the seam OUT of the track ahead
// begins, which radio.liq's cross_stamps sizes from that track alone. Out of a
// Hot Mix seam that is a whole lead (16-64 s) before its end, so every
// pre-commit wait for the next track is measured to the seam's start.

// What cross_stamps buffers: the Hot Mix lead plus the slack...
assert.equal(seamOverlapSec({ mixOut: { leadSec: 32 } }), 32 + MIXER_SEAM_SLACK_SEC, 'a Hot Mix seam: its lead plus the slack');
// ...or the safe transition's two bars plus its lead plus the slack.
assert.equal(seamOverlapSec({ safeOut: { barSec: 2, leadSec: 2.1 } }), 6.1 + MIXER_SEAM_SLACK_SEC, 'a safe transition: two bars + lead + slack');
// The mix stamps win: the mixer sizes the buffer from them when both ride.
assert.equal(seamOverlapSec({ mixOut: { leadSec: 16 }, safeOut: { barSec: 2, leadSec: 2 } }), 16 + MIXER_SEAM_SLACK_SEC, 'mix lead first');
// A plain crossfade, an unknown track ahead or a degenerate stamp: no overlap.
assert.equal(seamOverlapSec(null), 0, 'nothing known ahead');
assert.equal(seamOverlapSec({}), 0, 'a plain crossfade keeps the end clock');
assert.equal(seamOverlapSec({ mixOut: null, safeOut: null }), 0, 'cleared stamps');
assert.equal(seamOverlapSec({ mixOut: { leadSec: 0 } }), 0, 'a zero lead is no seam');
assert.equal(seamOverlapSec({ mixOut: { leadSec: Number.NaN } }), 0, 'a NaN lead is no seam');
assert.equal(seamOverlapSec({ safeOut: { barSec: 2, leadSec: 0 } }), 0, 'a zero safe lead is no seam');

// The window: the end clock less the overlap and the handoff margin.
assert.equal(seamWindowSec(null, 32), null, 'unknown clock stays unknown');
assert.equal(seamWindowSec(100, 0), 100, 'no overlap → the end clock, unchanged');
assert.equal(seamWindowSec(100, null), 100, 'no overlap known → the end clock');
assert.equal(seamWindowSec(100, 32.1), 100 - 32.1 - SEAM_HANDOFF_MARGIN_SEC, 'a Hot Mix seam ends the window a lead early');
assert.equal(seamWindowSec(20, 32.1), 20 - 32.1 - SEAM_HANDOFF_MARGIN_SEC, 'past the seam start: negative');
// The margin covers the mixer's 1 s next.txt poll and the request's resolution.
assert.ok(SEAM_HANDOFF_MARGIN_SEC > 1, 'the margin is past one next.txt poll');

// Every budget on the window: the on-air case that aired the coast. 104 s to
// the end of the track ahead, a 32 s lead: the render may wait 104 - 12 = 92 s
// on the end clock, past the 72 s at which the mixer reaches for the track.
const incident = seamWindowSec(104, seamOverlapSec({ mixOut: { leadSec: 32 } }))!;
assert.equal(introRenderBudgetSec(104), 92, 'the end clock: a 92 s window');
assert.ok(introRenderBudgetSec(incident)! + DRAIN_COMMIT_RESERVE_SEC <= 104 - 32, 'the seam clock commits before the mixer asks');
// The hold ends on the same clock: past it, the track goes out intrinsic.
assert.equal(drainAction({ pairDrain: true, hasSuccessor: false, remainingSec: seamWindowSec(75, 32.1) }), 'send-intrinsic',
  'a held track goes out once the seam into it is under the hard deadline');
assert.equal(drainAction({ pairDrain: true, hasSuccessor: false, remainingSec: seamWindowSec(85, 32.1) }), 'hold');

// ── unknownLandingAction ─────────────────────────────────────────────────────
// A FLAC's probe took 1.95-2.01 s every time and a 2 s ceiling timed it out:
// a Hot Mix seam's ceiling leaves that read a wide margin, and a stem seam
// keeps its own 2 s.
assert.ok(HOT_MIX_CUE_PROBE_TIMEOUT_MS >= 3 * 2010, 'the Hot Mix ceiling clears the slowest measured probe three times over');
assert.equal(CUE_PROBE_TIMEOUT_MS, 2000, 'a stem seam keeps its ceiling');
assert.equal(cueProbeBudgetMs(600), CUE_PROBE_TIMEOUT_MS, 'the default seam is the stem seam');
assert.equal(cueProbeBudgetMs(600, 'stem seam'), CUE_PROBE_TIMEOUT_MS);
assert.equal(cueProbeBudgetMs(600, 'Hot Mix'), HOT_MIX_CUE_PROBE_TIMEOUT_MS);
assert.equal(cueProbeBudgetMs(600, 'Hot Mix exit'), HOT_MIX_CUE_PROBE_TIMEOUT_MS);
// An unknown landing never leaves a beat-matched seam aligned blind.
assert.equal(unknownLandingAction('Hot Mix'), 'drop-seam-in', 'the seam into the track stands down');
assert.equal(unknownLandingAction('Hot Mix exit'), 'drop-seam-out', 'the seam out of the track stands down');
assert.equal(unknownLandingAction('stem seam'), 'keep', 'a stem seam aligns on its cue, as before');

console.log('drain-policy: all assertions passed');
