// The drain's clocks and probe rules beside a DJ Hot Mix seam
// (src/broadcast/drain-policy.ts): how early the successor is picked, where the
// wait for the next track ends when the seam out of the one ahead overlaps by a
// whole lead (16-64 s), and what an unknown cue-in landing does to a seam. The
// rules every station runs on are drain-policy.test.ts.
// Run: npm test -- hot-mix-drain-clock
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cueProbeBudgetMs, drainAction, hotMixBufferSec, introRenderBudgetSec, seamWindowSec, successorPickLeadSec, unknownLandingAction,
  CUE_PROBE_TIMEOUT_MS, DRAIN_COMMIT_RESERVE_SEC, HARD_DEADLINE_SEC, HOT_MIX_CUE_PROBE_TIMEOUT_MS, HOT_MIX_PICK_LEAD_SEC,
  MIXER_SEAM_SLACK_SEC, SEAM_HANDOFF_MARGIN_SEC, STEM_BEATS_PICK_LEAD_SEC,
} from '../src/broadcast/drain-policy.js';

test('a Hot Mix show picks the successor earlier; every other station keeps its window', () => {
  const off = { stemMixes: false, hotMix: false };
  assert.equal(successorPickLeadSec(off), undefined, 'every other station keeps the ordinary window');
  assert.equal(successorPickLeadSec({ ...off, hotMix: true }), HOT_MIX_PICK_LEAD_SEC);
  assert.equal(successorPickLeadSec({ stemMixes: true, hotMix: true }), STEM_BEATS_PICK_LEAD_SEC);
  assert.ok(HOT_MIX_PICK_LEAD_SEC - HARD_DEADLINE_SEC > 93, 'a 93 s pick round still beats the hard deadline');
});

test('the buffer is what the mixer sizes from the outgoing stamps: a lead plus the slack', () => {
  assert.equal(hotMixBufferSec({ mixOut: { leadSec: 32 } }), 32 + MIXER_SEAM_SLACK_SEC, 'a beat-matched seam');
  assert.equal(hotMixBufferSec({ safeOut: { barSec: 2, leadSec: 2.1 } }), 6.1 + MIXER_SEAM_SLACK_SEC, 'a safe transition: two bars more');
  assert.equal(hotMixBufferSec({ mixOut: { leadSec: 16 }, safeOut: { barSec: 2, leadSec: 2 } }), 16 + MIXER_SEAM_SLACK_SEC, 'the mix wins');
  // A plain crossfade, an unknown track ahead or a degenerate stamp.
  for (const ahead of [null, undefined, {}, { mixOut: null, safeOut: null }, { mixOut: { leadSec: 0 } }, { mixOut: { leadSec: Number.NaN } },
    { safeOut: { barSec: 2, leadSec: 0 } }]) assert.equal(hotMixBufferSec(ahead), 0, JSON.stringify(ahead));
});

test('the window is the end clock less the buffer and the handoff margin', () => {
  assert.equal(seamWindowSec(null, 32), null, 'an unknown clock stays unknown');
  assert.equal(seamWindowSec(100, 0), 100, 'no Hot Mix seam ahead: the end clock, unchanged');
  assert.equal(seamWindowSec(100, null), 100);
  assert.equal(seamWindowSec(100, 32.1), 100 - 32.1 - SEAM_HANDOFF_MARGIN_SEC);
  assert.ok(seamWindowSec(20, 32.1)! < 0, 'past the start of the seam');
  assert.ok(SEAM_HANDOFF_MARGIN_SEC > 1, 'the margin is past one next.txt poll');
});

test('every wait commits before the mixer asks for the track', () => {
  // 104 s to the end of the track ahead, a 32 s lead: on the end clock the
  // render may wait 92 s, past the 72 s at which the mixer reaches for it.
  const window = seamWindowSec(104, hotMixBufferSec({ mixOut: { leadSec: 32 } }))!;
  assert.equal(introRenderBudgetSec(104), 92);
  assert.ok(introRenderBudgetSec(window)! + DRAIN_COMMIT_RESERVE_SEC <= 104 - 32);
  const held = (remainingSec: number | null) => drainAction({ pairDrain: true, hasSuccessor: false, remainingSec });
  assert.equal(held(seamWindowSec(75, 32.1)), 'send-intrinsic', 'the seam into it is under the hard deadline');
  assert.equal(held(seamWindowSec(85, 32.1)), 'hold');
});

test('an unknown cue-in landing stands a beat-matched seam down, and a stem seam keeps its cue', () => {
  // A FLAC's probe took 1.95-2.01 s every time, and a 2 s ceiling timed it out.
  assert.ok(HOT_MIX_CUE_PROBE_TIMEOUT_MS >= 3 * 2010);
  assert.equal(CUE_PROBE_TIMEOUT_MS, 2000, 'a stem seam keeps its ceiling');
  assert.equal(cueProbeBudgetMs(600), CUE_PROBE_TIMEOUT_MS, 'the default seam is the stem seam');
  assert.equal(cueProbeBudgetMs(600, 'Hot Mix'), HOT_MIX_CUE_PROBE_TIMEOUT_MS);
  assert.equal(cueProbeBudgetMs(600, 'Hot Mix exit'), HOT_MIX_CUE_PROBE_TIMEOUT_MS);
  assert.equal(unknownLandingAction('Hot Mix'), 'drop-seam-in');
  assert.equal(unknownLandingAction('Hot Mix exit'), 'drop-seam-out');
  assert.equal(unknownLandingAction('stem seam'), 'keep');
});
