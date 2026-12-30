// Where a segment lands on the track on air, and the two rules for a segment
// about that track (broadcast/segment-position-policy.ts, #2756).
//
// The report: a now-playing dig fired on the :35 segment tick, 32s before the
// end of "Hey Boy Hey Girl", aired "And now, … Hey Boy Hey Girl" over its last
// seconds, because the prompt called it a "between-track" segment and said
// "On air now" whatever the placement.
// Run: `npm test -- segment-position-policy`.

import assert from 'node:assert/strict';
import test from 'node:test';

const {
  MAX_WRITE_SEC,
  RENDER_AND_LINE_SEC,
  TRACK_TIED_KINDS,
  aboutTrack,
  isTrackTied,
  segmentLeadSec,
  segmentPosition,
  trackLineOutOfPlace,
  trackTiedStandDown,
} = await import('../src/broadcast/segment-position-policy.js');
const { DEFAULTS } = await import('../src/settings/defaults.js');

const HBHG = { id: 'hbhg', title: 'Hey Boy Hey Girl', artist: 'The Chemical Brothers' };
const BULLET = { id: 'bullet', title: 'Bullet Proof', artist: 'Morcheeba' };

test('the lead is the segment deadline plus the render-and-line allowance, its writing time capped at the default deadline', () => {
  assert.equal(RENDER_AND_LINE_SEC, 20);
  assert.equal(MAX_WRITE_SEC, 45);
  assert.equal(MAX_WRITE_SEC * 1000, DEFAULTS.llm.agentTimeoutMs, 'the cap is the default deadline, so the default lead is unchanged');
  assert.equal(segmentLeadSec(5_000), 25, 'the shortest deadline gives a shorter lead');
  assert.equal(segmentLeadSec(45_000), 65, 'the default 45s deadline');
  // A slow station that raised its deadline: uncapped, 140s and 320s, which
  // told every line in a track's last minutes that the track was ending.
  assert.equal(segmentLeadSec(120_000), 65, 'a 120s deadline is capped');
  assert.equal(segmentLeadSec(300_000), 65, 'the longest deadline is capped');
  for (const broken of [null, undefined, Number.NaN, -1, 0]) {
    assert.equal(segmentLeadSec(broken), 20, `${broken} counts as no writing time`);
  }
});

test('a line waiting for the change out of the track lands after it, however much is left', () => {
  for (const remainingSec of [null, -5, 10, 30, 200]) {
    assert.equal(segmentPosition({ talkAir: 'next-track', remainingSec, leadSec: 65 }), 'after');
  }
});

test('an immediate line lands as the track ends inside the lead, and mid-track otherwise', () => {
  const at = (remainingSec: number | null | undefined) => segmentPosition({ talkAir: 'immediate', remainingSec, leadSec: 65 });
  assert.equal(at(200), 'mid');
  assert.equal(at(65), 'mid', 'exactly the lead still finishes in time');
  assert.equal(at(64.9), 'ending');
  assert.equal(at(32), 'ending', 'the report: the :35 tick with 32s of the track left');
  assert.equal(at(0), 'ending');
  assert.equal(at(-12), 'ending', 'a track running past its known end');
});

test('an unknown remaining time is mid-track, the prompt as it was', () => {
  for (const remainingSec of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(segmentPosition({ talkAir: 'immediate', remainingSec, leadSec: 65 }), 'mid', String(remainingSec));
  }
});

test('the now-playing dig is the track-tied kind', () => {
  assert.ok(TRACK_TIED_KINDS.has('now-playing-dig'));
  assert.equal(isTrackTied('now-playing-dig'), true);
  for (const kind of ['weather', 'news', 'curiosity', 'station-id', '', null, undefined]) {
    assert.equal(isTrackTied(kind), false, String(kind));
  }
});

test('an automatic track-tied run stands down only when its line would land as the track ends', () => {
  const ask = (over: Partial<Parameters<typeof trackTiedStandDown>[0]>) => trackTiedStandDown({
    kind: 'now-playing-dig', position: 'ending', manual: false, remainingSec: 32, title: HBHG.title, ...over,
  });
  assert.equal(ask({}), 'only 32s of "Hey Boy Hey Girl" left, too little to write, render and air a line about it');
  assert.equal(ask({ position: 'mid' }), null, 'mid-track writes');
  assert.equal(ask({ position: 'after' }), null, 'a held line is judged at its change instead');
  assert.equal(ask({ manual: true }), null, 'an operator press is exempt from the automatic gate');
  assert.equal(ask({ kind: 'weather' }), null, 'a skill about no track is never stopped by it');
  assert.match(ask({ remainingSec: -4 }) ?? '', /^only 0s of /, 'an overrun reads as none left');
  assert.match(ask({ remainingSec: null, title: null }) ?? '', /^too little of the track on air left/);
});

test('only a track-tied segment is stamped with the track it is about, and as a copy', () => {
  const track = { ...HBHG, album: 'Surrender' };
  const about = aboutTrack('now-playing-dig', track);
  assert.deepEqual(about, HBHG);
  assert.notEqual(about, track, 'a copy, so a later change to the queue row does not move it');
  assert.equal(aboutTrack('weather', track), null);
  assert.equal(aboutTrack('now-playing-dig', null), null);
  assert.deepEqual(aboutTrack('now-playing-dig', { title: 'Untagged' }), { id: null, title: 'Untagged', artist: null });
});

test('a held segment about a track airs only at the change out of that track', () => {
  assert.equal(trackLineOutOfPlace(HBHG, HBHG), null);
  assert.equal(trackLineOutOfPlace(HBHG, { ...HBHG, title: 'Hey Boy Hey Girl (Edit)' }), null, 'the id decides when both carry one');
  assert.equal(
    trackLineOutOfPlace(HBHG, BULLET),
    'it is about "Hey Boy Hey Girl", and the track ending here is "Bullet Proof"',
  );
  assert.equal(
    trackLineOutOfPlace({ id: null, title: 'Hey Boy Hey Girl' }, { id: null, title: '  hey boy hey girl ' }),
    null,
    'an auto-playlist track with no id matches on its title, as the stale back-announce guard does',
  );
  assert.equal(
    trackLineOutOfPlace(HBHG, null),
    'it is about "Hey Boy Hey Girl", and the track ending here is unknown',
    'an unknown ending track cannot be shown to be it',
  );
});

test('a held segment about no track is never out of place', () => {
  for (const ending of [BULLET, null, undefined]) {
    assert.equal(trackLineOutOfPlace(null, ending), null);
    assert.equal(trackLineOutOfPlace(undefined, ending), null);
  }
});
