// A Hot Mix show's phrase-ready preference on its own
// (music/phrase-ready-policy.ts): the three tiers judged on the planner's own
// incoming-side check, the preference that never drops a candidate, and the
// switch, on with Hot Mix unless the show turns it (or its phrase mix) off.
// Run: `npm test -- hot-mix-phrase-ready-policy`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PHRASE_READY_CLAUSE, phraseReadyBarsOf, phraseReadyClause, phraseReadyVerdict, preferPhraseReady, type PhraseReadyTier,
} from '../src/music/phrase-ready-policy.js';
import { planPhraseWindow } from '../src/music/phrase-mix-policy.js';
import { rawFullBars, structurePoints } from '../src/music/structure-policy.js';
import { barsOf } from './test-utils/hot-mix-track.js';

type Bars = ReturnType<typeof barsOf>;
// Bars of 2 s from 0.5 s.
const bars = (first: number, last = 140) => barsOf(120, 150, first, last);
const read = (b: Bars) => ({ ok: true as const, stamp: 's', bars: b });

const INTRO_64 = bars(65);       // a DJ intro: 64 bars before the kick
const INTRO_4 = bars(5);         // 4 bars before the kick
const INTRO_8 = bars(9);         // exactly 8 bars, entry on bar 1 (0.5 s)
// A 12-bar groove on bars 1-12, a breakdown, the main section from bar 41: the
// entry 8 bars before its kick would skip the opening groove.
const SKIPS_FULL = bars(41);
SKIPS_FULL.kick.fill(0, 0, 12);
SKIPS_FULL.kicks.fill(4, 0, 12);
SKIPS_FULL.bass.fill(0, 0, 12);
SKIPS_FULL.mid.fill(0, 0, 12);

test('tier 0: measured bars and an intro the planner enters on', () => {
  assert.deepEqual(phraseReadyVerdict(read(INTRO_64), 8, 0), { tier: 0, why: 'intro fits' });
  assert.equal(phraseReadyVerdict(read(INTRO_64), 32, 0).tier, 0);
  assert.equal(phraseReadyVerdict(read(INTRO_8), 16, 0).tier, 0, 'shortened to the phrase it holds, as on air');
});

test('tier 2: no usable bars, whatever the reason', () => {
  assert.deepEqual(phraseReadyVerdict({ ok: false, reason: 'bar structure not measured' }, 8, 0), { tier: 2, why: 'bar structure not measured' });
});

test('tier 1: a short intro, an entry that would skip full bars, one under the silence trim', () => {
  const why = (b: Bars, cueInSec = 0) => {
    const v = phraseReadyVerdict(read(b), 8, cueInSec);
    assert.equal(v.tier, 1);
    return v.why;
  };
  assert.match(why(INTRO_4), /fewer than 8 bars before its first hard kick/);
  assert.match(why(SKIPS_FULL), /would skip the incoming track's full bars/);
  // Eight bars before the kick fit from the top, not once the trim starts the
  // track 3 s in: the entry would fall before it.
  assert.match(why(INTRO_8, 3), /silence trim leaves fewer than 8 bars/);
  assert.match(why(bars(200, 0)), /no full section/);
});

test('the tier agrees with the planner on every fixture: tier 0 exactly when it places a window', () => {
  const a = bars(20, 100);
  for (const [b, cueInSec] of [[INTRO_64, 0], [INTRO_4, 0], [INTRO_8, 0], [INTRO_8, 3], [SKIPS_FULL, 0]] as const) {
    for (const phraseBars of [8, 16, 32]) {
      const planned = planPhraseWindow({
        bars: phraseBars,
        a: { points: structurePoints(a), runs: a.runs, rawFull: rawFullBars(a), cueInSec: 0, endSec: 0.5 + 2 * 150 },
        b: { points: structurePoints(b), runs: b.runs, cueInSec },
      });
      assert.equal(phraseReadyVerdict(read(b), phraseBars, cueInSec).tier === 0, planned.ok, `${phraseBars} bars, cue-in ${cueInSec}: ${JSON.stringify(planned)}`);
    }
  }
});

test('the preference never drops a candidate, keeps the order within a tier, and returns a fresh array', () => {
  const items = ['a2', 'b0', 'c1', 'd0', 'e2', 'f1'];
  const out = preferPhraseReady(items, (s) => Number(s[1]) as PhraseReadyTier);
  assert.deepEqual(out, ['b0', 'd0', 'c1', 'f1', 'a2', 'e2']);
  assert.deepEqual(items, ['a2', 'b0', 'c1', 'd0', 'e2', 'f1'], 'the input is untouched');
  const same = ['x0', 'y0'];
  assert.deepEqual(preferPhraseReady(same, () => 0), same);
  assert.notEqual(preferPhraseReady(same, () => 0), same, 'never the input array');
});

test('the switch: on with Hot Mix, off with the preference or the phrase mix off', () => {
  assert.equal(phraseReadyBarsOf({ hotMix: { enabled: true } }), 16);
  assert.equal(phraseReadyBarsOf({ hotMix: { enabled: true, phraseBars: 8 } }), 8);
  assert.equal(phraseReadyBarsOf({ hotMix: { enabled: true, preferPhraseReady: false } }), null);
  assert.equal(phraseReadyBarsOf({ hotMix: { enabled: true, phraseMix: false } }), null);
  assert.equal(phraseReadyBarsOf({ hotMix: { enabled: false } }), null);
  assert.equal(phraseReadyBarsOf({}), null);
  assert.equal(phraseReadyBarsOf(null), null);
  assert.equal(phraseReadyClause({ hotMix: { enabled: true } }), PHRASE_READY_CLAUSE);
  assert.equal(phraseReadyClause({ hotMix: { enabled: true, preferPhraseReady: false } }), '');
  // One short clause: under ~40 tokens.
  assert.ok(PHRASE_READY_CLAUSE.trim().split(/\s+/).length <= 25, PHRASE_READY_CLAUSE);
});
