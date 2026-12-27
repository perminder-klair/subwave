import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deskDial, deskDialLine, deskSwaps, leaning, partLine } from './desk-dial';
import { STEM_NAMES, type StemTransition } from './stem-preview';

// Song B enters four seconds into the clip and takes over at twelve.
const beats = (mixStyle: StemTransition['mixStyle']): StemTransition => ({
  kind: 'stem-beats', durationSec: 16, incomingAtSec: 4, outgoingUntilSec: 13, mixStyle, gainsDb: [-6, 3],
  timing: { sampleRate: 1000, outgoingStartSample: 0, incomingEntryFrame: 4000, handoverFrame: 12_000, outgoingEndFrame: 13_000,
    clipFrames: 16_000, incomingRate: 1, releaseStartFrame: 13_000, releaseEndFrame: 13_000, tempoPeriodSeconds: 0.5 },
});
const blend = (vocalSwapSec?: number, bassSwapSec?: number): StemTransition => ({
  kind: 'stem-blend', durationSec: 16, incomingAtSec: 0, outgoingUntilSec: 16, gainsDb: [-6, 3],
  regular: { id: 'x', gainsDb: [-6, 3], style: 'vocals-late', outgoingStartSec: 0, incomingStartSec: 0, vocalSwapSec, bassSwapSec },
});
const CASES = [beats('long-blend'), beats('short-exchange'), beats('bass-swap'), beats('drums-first'), blend(), blend(11), blend(11, 8)];

test('every ring goes once, inside the clip, and no two together', () => {
  for (const change of CASES) {
    const times = Object.values(deskSwaps(change)).sort((a, b) => a - b);
    assert.ok(times[0]! >= 0 && times[3]! <= change.durationSec);
    for (let i = 1; i < 4; i++) assert.ok(times[i]! - times[i - 1]! >= 0.49, `${change.mixStyle}: ${times}`);
  }
});

test('a fader opened at song B’s entry is not a change: nothing goes before the handover', () => {
  for (const change of CASES.slice(0, 4)) {
    for (const stem of STEM_NAMES) assert.ok(deskSwaps(change)[stem] >= 10, `${change.mixStyle} ${stem}`);
    assert.equal(deskDial(change, deskSwaps(change), 8).rings.vocals.share, 0);
  }
});

test('a planned swap is kept to the moment, and a level match moves nothing', () => {
  assert.ok(Math.abs(deskSwaps(blend(11)).vocals - 11) < 0.05);
  assert.ok(Math.abs(deskSwaps(blend(undefined, 8)).bass - 8) < 0.15);
  assert.deepEqual(deskSwaps(blend()), deskSwaps({ ...blend(), gainsDb: [0, 0] }));
});

test('it starts on one whole song and ends on the other', () => {
  for (const change of CASES) {
    const swaps = deskSwaps(change);
    const before = deskDial(change, swaps, -20);
    const after = deskDial(change, swaps, change.durationSec);
    assert.equal(before.waiting, 0);
    assert.equal(after.waiting, 0);
    for (const stem of STEM_NAMES) {
      assert.ok(before.rings[stem].since < -1 && before.rings[stem].share === 0);
      assert.ok(after.rings[stem].since >= 0 && after.rings[stem].share === 1);
    }
  }
  assert.equal(leaning(beats('drums-first'), -5), false);
  assert.equal(leaning(beats('drums-first'), 1), true);
});

test('a picked part says when it changes, and a forecast is only “about”', () => {
  const swaps = deskSwaps(blend(11));
  assert.equal(partLine(swaps, 1, true, 'Late Tram', 'vocals'), 'Vocals change in 10 s');
  assert.equal(partLine(swaps, -80, false, 'Late Tram', 'vocals'), 'Vocals change in about 1:31');
  assert.equal(partLine(swaps, 12, true, 'Late Tram', 'vocals'), 'Vocals: now Late Tram');
});

test('the caption says what the rings show, or what the picked one does', () => {
  const change = blend(11);
  const say = (at: number | null, sure: boolean, hot: 'vocals' | null = null) =>
    deskDialLine(change, deskSwaps(change), at, sure, 'Late Tram', hot);
  assert.equal(say(null, false), 'Stem Blend ready');
  assert.equal(say(-84, false), 'Stem Blend in about 1:24');
  assert.equal(say(1, true), 'Late Tram coming in');
  assert.equal(say(1, true, 'vocals'), 'Vocals change in 10 s');
  assert.match(say(9, true), /^\d of 4 parts on Late Tram$/);
  assert.equal(say(15, true), 'All on Late Tram');
});
