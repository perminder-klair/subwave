import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deskReadiness, incomingTint, lanesShown, nextCount, plainChangeWords, recordDissolve, settleTimes, spanZoom, stemChangeWords } from './desk-view';
import { span } from './desk-dial';
import type { StemTransition } from './stem-preview';

const blend: StemTransition = {
  kind: 'stem-blend', durationSec: 20, incomingAtSec: 0, outgoingUntilSec: 20,
  regular: { id: 'x', gainsDb: [-5, -6.6], style: 'rhythm-late', outgoingStartSec: 0, incomingStartSec: 0, vocalSwapSec: 4.6 },
};
const song = 'Standard — Sahib';

test('one sentence follows a stem change from its forecast to its end', () => {
  const say = (at: number | null, sure: boolean) => {
    const { lead, song: name, detail } = stemChangeWords(blend, at, sure, 'Fidaa', song);
    return `${lead} ${name} | ${detail}`;
  };
  assert.equal(say(null, false), 'Stem Blend into Standard — Sahib | Ready, with no start time yet');
  assert.equal(say(-84, false), 'Stem Blend into Standard — Sahib | In about 1:24 · 20 s long · rhythm late');
  assert.equal(say(-3, true), 'Stem Blend into Standard — Sahib | In 3 s · 20 s long · rhythm late');
  // A forecast that has run out is not a change that has started.
  assert.equal(say(2, false), 'Stem Blend into Standard — Sahib | Any moment now · 20 s long · rhythm late');
  assert.equal(say(1, true), 'Blending into Standard — Sahib | Singers swap in 4 s');
  assert.equal(say(7, true), 'Blending into Standard — Sahib | Rhythm enters in 3 s');
  assert.equal(say(12, true), 'Blending into Standard — Sahib | Fidaa is gone in 8 s');
});

test('a Stem Beats change names its own style, once', () => {
  const beats: StemTransition = { ...blend, kind: 'stem-beats', regular: undefined, mixStyle: 'bass-swap' };
  assert.equal(stemChangeWords(beats, -9, false, 'Fidaa', song).detail, 'In about 9 s · 20 s long · bass swap');
});

test('any other change says what the mixer was given, or that it is not decided', () => {
  assert.deepEqual(plainChangeWords('B — Two', 'Normal', 40), { lead: 'Crossfade into', song: 'B — Two', detail: 'In about 40 s' });
  assert.equal(plainChangeWords('B — Two', 'Washout + Sweep', 5).lead, 'Washout + Sweep into');
  assert.equal(plainChangeWords('B — Two', null, 40).detail, 'In about 40 s · the change is not decided yet');
  assert.equal(plainChangeWords('B — Two', null, null).detail, 'The change is not decided yet');
  assert.equal(plainChangeWords(null, null, null).lead, 'Nothing queued');
});

test('a new song keeps the incoming colour, then takes the outgoing one in steps', () => {
  assert.equal(incomingTint(1_999, 2_000), 1);
  assert.equal(incomingTint(3_500, 2_000), 0.5);
  assert.equal(incomingTint(5_000, 2_000), 0);
  const steps = settleTimes(2_000);
  assert.equal(steps.at(-1), 5_000);
  // Woken at each of its times, the colour moves at each of them.
  assert.equal(new Set(steps.map(at => incomingTint(at, 2_000))).size, steps.length);
});

test('the record fades to the incoming look and back, and rests on a whole song', () => {
  assert.equal(recordDissolve(1_000, 1_000, 6, 9_000), 0);
  assert.equal(recordDissolve(4_000, 1_000, 6, 9_000), 0.5);
  assert.equal(recordDissolve(8_000, 1_000, 6, 9_000), 1);
  assert.equal(recordDissolve(12_000, 1_000, 6, 9_000), 0);
  assert.equal(recordDissolve(12_000, 0, 6, 9_000), 0);
});

test('the zoom puts both ends of the change on the ends of the view', () => {
  for (const [left, width] of [[0.6, 1 / 3], [0.1, 0.25], [-0.1, 0.5]] as const) {
    const { scale, origin } = spanZoom(left, width);
    assert.ok(Math.abs(origin + scale * (left - origin)) < 1e-9);
    assert.ok(Math.abs(origin + scale * (left + width - origin) - 1) < 1e-9);
  }
  assert.deepEqual(spanZoom(1.2, 0.3), { scale: 1, origin: 0.5 });
  assert.deepEqual(spanZoom(-0.5, 0.3), { scale: 1, origin: 0.5 });
});

test('the header names the change the pair is ready for', () => {
  assert.equal(deskReadiness('verified', 'unavailable').word, 'Stem Blend ready');
  assert.equal(deskReadiness('unavailable', 'verified').word, 'Stem Beats ready');
  assert.equal(deskReadiness('suitable', 'suitable').word, 'Can Stem Blend');
  assert.equal(deskReadiness('unavailable', 'unavailable').word, 'No stem mix');
  assert.equal(deskReadiness('unavailable', 'unknown').word, 'Checking the pair');
  assert.equal(deskReadiness(undefined, undefined).word, 'Checking the pair');
});

test('the parts open by themselves when they are due, whatever was looked at before', () => {
  const at = (now: number, pick: Parameters<typeof lanesShown>[0] = null, busy = false) => lanesShown(pick, 'a/b', now, 1_000, busy);
  assert.equal(at(999), false);
  assert.equal(at(1_000), true);
  // Opened and closed again ahead of the blend: a look ahead, not a choice about the blend.
  assert.equal(at(500, { pair: 'a/b', lanes: true, early: true }), true);
  assert.equal(at(500, { pair: 'a/b', lanes: false, early: true }), false);
  assert.equal(at(1_000, { pair: 'a/b', lanes: false, early: true }), true);
  // Closed during the blend, they stay closed, for that pair only.
  assert.equal(at(1_500, { pair: 'a/b', lanes: false, early: false }), false);
  assert.equal(at(1_500, { pair: 'x/y', lanes: false, early: false }), true);
  // Never out from under an operator syncing by ear, unless they ask.
  assert.equal(at(1_500, null, true), false);
  assert.equal(at(1_500, { pair: 'a/b', lanes: true, early: false }, true), true);
});

test('the clock turns as a countdown does, so two of them read the same', () => {
  const target = 60_000.4;
  for (const now of [50_000, 50_950.4, 51_234.5, 59_960]) {
    const at = nextCount(now, target);
    assert.ok(at > now && at <= now + 1_000);
    if (at + 1 < target) assert.notEqual(span((target - at - 1) / 1000), span((target - at + 1) / 1000));
  }
});
