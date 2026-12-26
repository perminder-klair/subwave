// Stem Beats preparation decisions (broadcast/stem-beats-prep-policy.ts,
// #2723): the drain, the background start and the renderer all ask here, so
// one pair is never judged two ways.
//
// Run: npm test -- stem-beats-prep-policy

import assert from 'node:assert/strict';
import test from 'node:test';
import { HARD_DEADLINE_SEC, STEM_BEATS_PICK_AHEAD_SEC } from '../src/broadcast/drain-policy.js';
import {
  abandonedRenderWaitable,
  backgroundStartVeto,
  preparedRenderVeto,
  preparedRenderWaitable,
  STEM_BEATS_MIN_BUDGET_SEC,
  STEM_BEATS_MIN_RUNWAY_SEC,
  STEM_BEATS_RENDER_RESERVE_SEC,
  STEM_BEATS_FULL_RENDER_SEC,
  stemBeatsEvidenceBudgetMs,
  stemBeatsGoFirst,
  stemBeatsOccurrence,
  stemBeatsOutCueInSec,
  stemBeatsRenderBudgetMs,
  stemBeatsSeamVeto,
  stemBeatsSpliceConflicts,
  type PreparedStemBeats,
} from '../src/broadcast/stem-beats-prep-policy.js';

test('the render keeps the commitment cutoff plus five seconds, and spends at most four minutes', () => {
  assert.equal(STEM_BEATS_RENDER_RESERVE_SEC, HARD_DEADLINE_SEC + 5);
  assert.equal(STEM_BEATS_MIN_RUNWAY_SEC, HARD_DEADLINE_SEC + 25);
  assert.equal(stemBeatsRenderBudgetMs(100), 50_000);
  assert.equal(stemBeatsRenderBudgetMs(1000), 240_000);
  assert.equal(stemBeatsRenderBudgetMs(STEM_BEATS_MIN_RUNWAY_SEC), STEM_BEATS_MIN_BUDGET_SEC * 1000);
  assert.ok(stemBeatsRenderBudgetMs(STEM_BEATS_MIN_RUNWAY_SEC - 0.5) < STEM_BEATS_MIN_BUDGET_SEC * 1000);
});

test('pair evidence gets at most twenty seconds and keeps the render runway', () => {
  assert.equal(stemBeatsEvidenceBudgetMs(1000), 20_000);
  assert.equal(stemBeatsEvidenceBudgetMs(HARD_DEADLINE_SEC + 45), 10_000);
  assert.ok(stemBeatsEvidenceBudgetMs(HARD_DEADLINE_SEC + 35) <= 0);
  assert.ok(stemBeatsEvidenceBudgetMs(null) <= 0, 'an unknown clock prepares nothing');
});

test('Stem Beats goes first for a pair Stem Blend turns down, and where asked for with a whole render\'s time left', () => {
  const full = STEM_BEATS_RENDER_RESERVE_SEC + STEM_BEATS_FULL_RENDER_SEC;
  const first = (suits: boolean, preferred: boolean, remainingSec: number | null) =>
    stemBeatsGoFirst({ blendSuits: () => suits, preferred, remainingSec });
  assert.equal(first(true, false, 1000), false, 'Stem Blend first by default');
  assert.equal(first(false, false, 80), true, 'the only mix it can have, however little time is left');
  assert.equal(first(true, true, full), true);
  assert.equal(first(true, true, full - 1), false, 'too late for a whole render: the Stem Blend it could have had');
  assert.equal(first(true, true, null), false, 'an unknown clock counts as none left');
  assert.equal(first(false, true, 80), true);
  // A pick made on time leaves enough, with the pick and a full evidence pass taken off.
  assert.ok(STEM_BEATS_PICK_AHEAD_SEC - 25 >= full);
});

test('the occurrence key tells a repeated track\'s plays apart', () => {
  const a = { track: { id: 'A' }, queuedAt: '2026-12-22T10:00:00.000Z' };
  const b = { track: { id: 'B' }, queuedAt: '2026-12-22T10:01:00.000Z' };
  assert.equal(stemBeatsOccurrence(a, b), JSON.stringify(['A', a.queuedAt, 'B', b.queuedAt]));
  assert.notEqual(stemBeatsOccurrence(a, b), stemBeatsOccurrence(a, { ...b, queuedAt: '2026-12-22T11:00:00.000Z' }));
  assert.equal(stemBeatsOccurrence({ track: { id: 'A' } }, b), JSON.stringify(['A', null, 'B', b.queuedAt]));
});

test('the outgoing audio starts at its own clip cue-in or its head trim, whichever is later', () => {
  assert.equal(stemBeatsOutCueInSec({}, { cueInSec: null }), 0);
  assert.equal(stemBeatsOutCueInSec({ stemSeam: true, stemCueInSec: 12 }, { cueInSec: 3 }), 12);
  assert.equal(stemBeatsOutCueInSec({ stemSeam: false, stemCueInSec: 12 }, { cueInSec: 3 }), 3);
  assert.equal(stemBeatsOutCueInSec({ stemSeam: true }, { cueInSec: 4 }), 4);
});

test('a capped or cut exit and a trimmed incoming head veto the seam, in the drain\'s words', () => {
  assert.equal(stemBeatsSeamVeto({ cappedExit: false, incomingTrimmed: false, boundaryCut: false }), null);
  assert.equal(stemBeatsSeamVeto({ cappedExit: true, incomingTrimmed: true, boundaryCut: false }), 'capped-or-cut');
  assert.equal(stemBeatsSeamVeto({ cappedExit: false, incomingTrimmed: false, boundaryCut: true }), 'capped-or-cut');
  assert.equal(stemBeatsSeamVeto({ cappedExit: false, incomingTrimmed: true, boundaryCut: true }), 'capped-or-cut');
  assert.equal(stemBeatsSeamVeto({ cappedExit: false, incomingTrimmed: true, boundaryCut: false }), 'incoming-trim');
});

test('a boundary thunk is asked only when nothing cheaper vetoes', () => {
  let asked = 0;
  const cut = (value: boolean) => () => { asked++; return value; };
  assert.equal(stemBeatsSeamVeto({ cappedExit: true, incomingTrimmed: false, boundaryCut: cut(true) }), 'capped-or-cut');
  assert.equal(stemBeatsSeamVeto({ cappedExit: false, incomingTrimmed: true, boundaryCut: cut(true) }), 'incoming-trim');
  assert.equal(asked, 0);
  assert.equal(stemBeatsSeamVeto({ cappedExit: false, incomingTrimmed: false, boundaryCut: cut(true) }), 'capped-or-cut');
  assert.equal(stemBeatsSeamVeto({ cappedExit: false, incomingTrimmed: false, boundaryCut: cut(false) }), null);
  assert.equal(asked, 2);
});

test('a splice before the outgoing audio, past its trim, or with no incoming head conflicts', () => {
  const ok = { outCueInSec: 0, outTrimEndSec: null };
  assert.equal(stemBeatsSpliceConflicts({ outCueSec: 100, inCueSec: 5 }, ok), false);
  assert.equal(stemBeatsSpliceConflicts({ outCueSec: 10, inCueSec: 5 }, ok), true, 'never in the first ten seconds');
  assert.equal(stemBeatsSpliceConflicts({ outCueSec: 30, inCueSec: 5 }, { outCueInSec: 29, outTrimEndSec: null }), true);
  assert.equal(stemBeatsSpliceConflicts({ outCueSec: 30, inCueSec: 5 }, { outCueInSec: 28.5, outTrimEndSec: null }), false);
  assert.equal(stemBeatsSpliceConflicts({ outCueSec: 100, inCueSec: 5 }, { outCueInSec: 0, outTrimEndSec: 99 }), true);
  assert.equal(stemBeatsSpliceConflicts({ outCueSec: 100, inCueSec: 1 }, ok), true);
});

test('a background start is judged cheapest first, and the queue is read only when it must be', () => {
  let reads = 0;
  const facts = (over: Partial<Parameters<typeof backgroundStartVeto>[0]> = {}) => ({
    enabled: true, sent: false, ids: true, already: false,
    successorIneligible: () => { reads++; return false; },
    remainingSec: () => { reads++; return 300; },
    ...over,
  });
  assert.equal(backgroundStartVeto(facts({ enabled: false })), 'off');
  assert.equal(backgroundStartVeto(facts({ sent: true })), 'sent');
  assert.equal(backgroundStartVeto(facts({ ids: false })), 'no-ids');
  assert.equal(backgroundStartVeto(facts({ already: true })), 'already');
  assert.equal(reads, 0, 'a station with Stem Beats off pays nothing on push');
  assert.equal(backgroundStartVeto(facts({ successorIneligible: () => true })), 'ineligible');
  assert.equal(backgroundStartVeto(facts({ remainingSec: () => null })), 'short-runway');
  assert.equal(backgroundStartVeto(facts({ remainingSec: () => STEM_BEATS_MIN_RUNWAY_SEC - 1 })), 'short-runway');
  assert.equal(backgroundStartVeto(facts({ remainingSec: () => STEM_BEATS_MIN_RUNWAY_SEC })), null);
  assert.equal(backgroundStartVeto(facts()), null);
});

const source = (hex: string) => ({ sha256: hex.repeat(64), bytes: 1000 });
const timing = { sampleRate: 44_100, clipFrames: 441_000 };
const render: PreparedStemBeats = {
  outCueSec: 100, inCueSec: 8,
  beatsPlayback: { timing, style: 'lift', brightness: true, gainsDb: [-2, -3] },
  preview: { outgoing: { source: source('a') }, incoming: { source: source('b') } },
};
const now = (over: Partial<Parameters<typeof preparedRenderVeto>[1]> = {}): Parameters<typeof preparedRenderVeto>[1] => ({
  enabled: true, adjacent: true,
  plan: { timing: { ...timing }, style: 'lift', brightness: true, outgoing: { source: source('a') }, incoming: { source: source('b') } },
  incomingTrimmed: false, outCueInSec: 0, outTrimEndSec: null, gainsDb: [-2, -3],
  ...over,
});

test('a prepared render is armed only while everything it was made from still holds', () => {
  assert.equal(preparedRenderVeto(render, now()), null);
  assert.equal(preparedRenderVeto(render, now({ enabled: false })), 'off');
  assert.equal(preparedRenderVeto(render, now({ adjacent: false })), 'not-adjacent');
  assert.equal(preparedRenderVeto(render, now({ plan: null })), 'plan-changed');
  const plan = now().plan!;
  assert.equal(preparedRenderVeto(render, now({ plan: { ...plan, timing: { ...timing, clipFrames: 1 } } })), 'plan-changed');
  assert.equal(preparedRenderVeto(render, now({ plan: { ...plan, style: 'drop' } })), 'plan-changed');
  assert.equal(preparedRenderVeto(render, now({ plan: { ...plan, brightness: false } })), 'plan-changed');
  assert.equal(preparedRenderVeto(render, now({ plan: { ...plan, outgoing: { source: source('c') } } })), 'source-changed');
  assert.equal(preparedRenderVeto(render, now({ plan: { ...plan, incoming: { source: { ...source('b'), bytes: 1 } } } })), 'source-changed');
  assert.equal(preparedRenderVeto(render, now({ incomingTrimmed: true })), 'incoming-trim');
  assert.equal(preparedRenderVeto(render, now({ outTrimEndSec: 90 })), 'splice-conflict');
  assert.equal(preparedRenderVeto(render, now({ outCueInSec: 99.5 })), 'splice-conflict');
  assert.equal(preparedRenderVeto(render, now({ gainsDb: [-2, -2.5] })), 'gain-changed');
  assert.equal(preparedRenderVeto(render, now({ gainsDb: [0, -3] })), 'gain-changed');
});

test('the drain waits for a prepared render only while the time left now is above its reserve', () => {
  assert.equal(preparedRenderWaitable(null), false, 'an unknown clock waits for nothing');
  assert.equal(preparedRenderWaitable(STEM_BEATS_RENDER_RESERVE_SEC), false);
  assert.equal(preparedRenderWaitable(STEM_BEATS_RENDER_RESERVE_SEC + 0.1), true);
  assert.equal(preparedRenderWaitable(300), true);
});

test('a new render waits for an abandoned one only while it could still have its minimum budget', () => {
  assert.equal(abandonedRenderWaitable(null), false);
  assert.equal(abandonedRenderWaitable(STEM_BEATS_MIN_RUNWAY_SEC), false);
  assert.equal(abandonedRenderWaitable(STEM_BEATS_MIN_RUNWAY_SEC + 0.1), true);
});
