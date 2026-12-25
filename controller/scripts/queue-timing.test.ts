// Running-order timing on GET /state: each queue item's playable
// `duration` and each upcoming item's `airsAt` forecast.
//
// What this pins:
//   * `airsAt` is airForecastSec, row for row. They are one walk
//     (queue.upcomingTiming), so the Dash and the listener wait notice can
//     never disagree about when a request airs.
//   * `airsAt` is the FADE-START, the instant later stamped as startedAt: each
//     seam takes off the outgoing track's own cross stamp, else the station
//     crossfade, so row n is not n crossfades late (measured on air: a 12 s
//     crossfade put each row 11-12.4 s after its real start, cumulatively).
//   * a bed or pause-and-talk silence replaces its seam: its stored delay is
//     already net of both overlaps, so nothing more comes off.
//   * a stem-blend clip airs under the incoming track's own title, so that
//     track starts at the ordinary overlap and its span grows by the clip.
//   * an unknown length makes every LATER forecast absent, never short, and
//     the unknown item's own `duration` absent, never 0.
//   * a sent item's bed pushes back everything behind it.
//   * no start stamp on the on-air track (boot, recover, an untracked auto
//     play) leaves durations in place and every `airsAt` absent.
//   * after a between-tracks jingle the clock counts from when the track was
//     first heard (#2519): every forecast holds the jingle's wait, the
//     published startedAt is capped at now, and heardAt says when.
//
// Run: npm test -- queue-timing

import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import * as settings from '../src/settings.js';
import { queue } from '../src/broadcast/queue.js';
import { publicQueueState } from '../src/util/public-feed.js';
import {
  effectiveStartedAtIso,
  effectiveStartedAtMs,
  HEARD_DELAY_MAX_MS,
  HEARD_MARKER_SKEW_MS,
  heardAtMs,
  heardDelayMs,
} from '../src/broadcast/queue/pure.js';

// Same neutralisation the other queue tests use: persist() writes JSON and
// drainToLiquidsoap() renders TTS and blocks on a mixer poll.
(queue as any).persist = () => {};
(queue as any).drainToLiquidsoap = async () => {};

function onAir(duration: number, elapsedSec = 0) {
  queue.current = {
    track: { id: 'onair', title: 'On air', duration },
    startedAt: new Date(Date.now() - elapsedSec * 1000).toISOString(),
  } as any;
}

async function push(id: string, duration?: number) {
  await queue.push({
    track: { id, title: id, artist: 'A', ...(duration ? { duration } : {}) },
    requestedBy: 'studio', operator: true, allowDuplicate: true,
  });
}

const CROSS = 12;
await settings.load();
await settings.update({ crossfadeDuration: CROSS });

const upcomingRows = () => queue.snapshot().upcoming as Array<{ duration?: number; airsAt?: string }>;
const airsInSec = (iso: string | undefined) => (iso ? (Date.parse(iso) - Date.now()) / 1000 : null);

beforeEach(() => {
  queue.upcoming = [];
  queue.current = null;
});

test('every upcoming row carries its length and a forecast that matches airForecastSec', async () => {
  onAir(200, 50);
  await push('one', 180);
  await push('two', 240);
  await push('three', 120);

  const rows = upcomingRows();
  assert.deepEqual(rows.map((r) => r.duration), [180, 240, 120]);
  rows.forEach((row, n) => {
    const forecast = queue.airForecastSec(queue.upcoming[n])!;
    assert.ok(Math.abs(airsInSec(row.airsAt)! - forecast) < 2, `row ${n}: ${row.airsAt} vs ${forecast}s`);
  });
  // ~150s left on air, then 180s and 240s ahead of the third, less the three
  // seams' overlaps (one crossfade each).
  assert.ok(Math.abs(airsInSec(rows[2].airsAt)! - (570 - 3 * CROSS)) < 2);
  assert.equal((queue.snapshot().current as { duration?: number }).duration, 200);
});

test('an unknown length leaves its own duration and every later forecast absent', async () => {
  onAir(200);
  await push('known', 180);
  await push('unknown');
  await push('after', 120);

  const [known, unknown, after] = upcomingRows();
  assert.equal(known.duration, 180);
  assert.ok(known.airsAt, 'the first row still has a forecast');
  assert.ok(unknown.airsAt, 'the unknown row starts after known lengths, so it still has one');
  assert.equal(unknown.duration, undefined);
  assert.equal(after.duration, 120);
  assert.equal(after.airsAt, undefined, 'nothing after an unknown length is forecast');
  assert.equal(queue.airForecastSec(queue.upcoming[2]), null);
});

test("a sent item's bed pushes back everything behind it", async () => {
  onAir(100);
  await push('linked', 200);
  await push('next', 200);
  const before = airsInSec(upcomingRows()[1].airsAt)!;
  queue.upcoming[0].sent = true;
  queue.upcoming[0].bedded = true;
  queue.upcoming[0].bedDelaySec = 24;
  const after = airsInSec(upcomingRows()[1].airsAt)!;
  // The bed's 24 s, plus the crossfade it replaced on the seam into `linked`:
  // its delay is already net of both overlaps.
  assert.ok(Math.abs(after - before - (24 + CROSS)) < 1, `moved ${after - before}s`);
});

test('no start stamp on air: durations stay, forecasts are absent', async () => {
  queue.current = { track: { id: 'onair', title: 'On air', duration: 200 } } as any;
  await push('one', 180);
  const [row] = upcomingRows();
  assert.equal(row.duration, 180);
  assert.equal(row.airsAt, undefined);
});

test('the public /state projection passes the timing through', async () => {
  onAir(200);
  await push('one', 180);
  const pub = publicQueueState(queue.snapshot()) as { upcoming: Array<{ duration?: number; airsAt?: string }> };
  assert.equal(pub.upcoming[0].duration, 180);
  assert.ok(pub.upcoming[0].airsAt);
  // A client that reads only /state can tell the fade-start from the old
  // previous-end meaning without asking the admin seam read.
  assert.equal((pub as { airsAtIs?: string }).airsAtIs, 'fade-start');
});

// The on-air track is inside its own exit overlap and the next item has not
// reached the mixer: it cannot have started, so nothing is forecast in the
// past, and the row behind it is measured from now, not from the missed seam.
test('an unsent item inside the on-air overlap is never forecast in the past', async () => {
  onAir(200, 195);
  await push('late', 180);
  await push('behind', 120);

  assert.equal(queue.airForecastSec(queue.upcoming[0]), 0);
  assert.equal(queue.airForecastSec(queue.upcoming[1]), 180 - CROSS);
  const [late] = upcomingRows();
  assert.ok(airsInSec(late.airsAt)! > -1, `published ${late.airsAt}`);

  // Sent, it is on the mixer's timeline: its start is the seam's, already past.
  queue.upcoming[0].sent = true;
  const sentStart = queue.airForecastSec(queue.upcoming[0])!;
  assert.ok(Math.abs(sentStart - (5 - CROSS)) < 1, `sent start ${sentStart}`);
});

// Three tracks queued behind one on air: row n starts at the sum of the
// playable spans ahead, less one overlap per seam. The old clock put row n
// (n+1) crossfades late, which is the drift seen on air.
test('a run of tracks: each seam takes one overlap, so the forecast never drifts', async () => {
  onAir(350, 0);
  await push('a', 251);
  await push('b', 300);
  await push('c', 200);
  await push('d', 180);
  const rows = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  const spans = [350, 251, 300, 200];
  let end = 0;
  rows.forEach((at, n) => {
    end += spans[n];
    const want = end - (n + 1) * CROSS;
    assert.ok(Math.abs(at - want) < 2, `row ${n}: ${at}s, want ${want}s`);
  });
  // Row by row, the gap is the previous span less one crossfade.
  for (let n = 1; n < rows.length; n++) {
    assert.ok(Math.abs(rows[n] - rows[n - 1] - (spans[n] - CROSS)) < 0.5);
  }
});

test("a seam overlaps by the outgoing track's own cross stamp", async () => {
  onAir(200);
  (queue.current as any).track.crossSec = 4;
  await push('one', 180);
  await push('two', 180);
  queue.upcoming[0].sent = true;
  queue.upcoming[0].track.crossSec = 7;
  const [one, two] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(one - (200 - 4)) < 2, `one at ${one}s`);
  assert.ok(Math.abs(two - (200 - 4 + 180 - 7)) < 2, `two at ${two}s`);
});

test('a show-change cut is a plain fade on the same stamp, from its cue out', async () => {
  onAir(200);
  await push('cut', 300);
  await push('next', 180);
  Object.assign(queue.upcoming[0], { sent: true, cueOutSec: 120 });
  queue.upcoming[0].track.showFade = true;
  const [, next] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(next - (200 - CROSS + 120 - CROSS)) < 2, `next at ${next}s`);
});

test('a pause-and-talk break replaces its seam: its delay is net of both overlaps', async () => {
  onAir(200);
  await push('after-break', 180);
  queue.upcoming[0].sent = true;
  queue.upcoming[0].pauseDelaySec = 20;
  const [row] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(row - (200 + 20)) < 2, `at ${row}s`);
});

test('a stem-blend clip: the incoming starts at the clip lead, and its span grows by the clip', async () => {
  onAir(200);
  await push('x', 180);
  await push('y', 240);
  await push('z', 180);
  const [x, y] = queue.upcoming;
  Object.assign(x, { sent: true, stemBlend: { clipPath: '/c.wav', outCueSec: 170, inCueSec: 20, clipSec: 16 } });
  x.track.crossSec = 0.3;
  x.cueOutSec = 170;
  Object.assign(y, { sent: true, stemSeam: true, cueInSec: 20 });
  const [, yAt, zAt] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  const xAt = 200 - CROSS;
  assert.ok(Math.abs(yAt - (xAt + 170 - 0.3)) < 2, `y at ${yAt}s`);
  // y's file fades in over the clip's last 0.3 s, then plays 220 s.
  assert.ok(Math.abs(zAt - (yAt + (16 - 0.3) + 220 - CROSS)) < 2, `z at ${zAt}s`);
});

// Between the pair's drain arming a blend (stemSeam, stemCueInSec on the
// incoming) and the incoming's own drain folding that into cueInSec, the
// incoming's playable span still counts the head the clip plays. The clock
// must not add the clip on top of it: the forecast behind it is the same
// before and after that drain.
test('a stem-blend clip armed ahead of the incoming drain is not counted twice', async () => {
  onAir(200);
  await push('x', 180);
  await push('y', 240);
  await push('z', 180);
  const [x, y] = queue.upcoming;
  Object.assign(x, { sent: true, stemBlend: { clipPath: '/c.wav', outCueSec: 170, inCueSec: 20, clipSec: 16 } });
  x.track.crossSec = 0.3;
  x.cueOutSec = 170;
  Object.assign(y, { stemSeam: true, stemCueInSec: 20 });
  const [, yBefore, zBefore] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(zBefore - (yBefore + (16 - 0.3) + 220 - CROSS)) < 2, `z at ${zBefore}s before y's drain`);
  Object.assign(y, { sent: true, cueInSec: 20 });
  const [, yAfter, zAfter] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(yAfter - yBefore) < 0.5 && Math.abs(zAfter - zBefore) < 0.5, `moved ${zAfter - zBefore}s at y's drain`);
});

// A silence trim that cuts deeper than the clip's cue wins at the drain
// (cueInSec is the larger of the two); the pending clip head is then spent.
test('a stamped cue in replaces the pending clip head', async () => {
  onAir(200);
  await push('x', 180);
  await push('y', 240);
  await push('z', 180);
  const [x, y] = queue.upcoming;
  Object.assign(x, { sent: true, stemBlend: { clipPath: '/c.wav', outCueSec: 170, inCueSec: 20, clipSec: 16 } });
  x.track.crossSec = 0.3;
  x.cueOutSec = 170;
  Object.assign(y, { sent: true, stemSeam: true, stemCueInSec: 20, cueInSec: 25 });
  const [, yAt, zAt] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(zAt - (yAt + (16 - 0.3) + 215 - CROSS)) < 2, `z at ${zAt}s`);
});

// The clip's lead is the outgoing's exit overlap, the same figure the seam
// takes off, so a missing stamp falls back to the station crossfade on both.
test("a stem clip's lead falls back to the station crossfade, like the seam", async () => {
  onAir(200);
  await push('x', 180);
  await push('y', 240);
  await push('z', 180);
  const [x, y] = queue.upcoming;
  Object.assign(x, { sent: true, stemBlend: { clipPath: '/c.wav', outCueSec: 170, inCueSec: 20, clipSec: 16 } });
  x.cueOutSec = 170;
  Object.assign(y, { sent: true, stemSeam: true, cueInSec: 20 });
  const [xAt, yAt, zAt] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(yAt - (xAt + 170 - CROSS)) < 2, `y at ${yAt}s`);
  assert.ok(Math.abs(zAt - (yAt + (16 - CROSS) + 220 - CROSS)) < 2, `z at ${zAt}s`);
});

// An unsent item's bed is decided at its own drain, so it delays that item
// alone; behind it the clock carries on from the plain seam start, with the
// overlap the bed would have replaced, not just the delay taken off.
test("an unsent item's bed delays it alone, and the seam behind it keeps its overlap", async () => {
  onAir(200);
  await push('linked', 180);
  await push('next', 200);
  const [plainLinked, plainNext] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  Object.assign(queue.upcoming[0], { bedded: true, bedDelaySec: 24 });
  const [linked, next] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(linked - (plainLinked + 24 + CROSS)) < 1, `linked moved ${linked - plainLinked}s`);
  assert.ok(Math.abs(next - plainNext) < 0.5, `next moved ${next - plainNext}s`);
});

// The silence is sized on the station crossfade (a safe upper bound), and its
// delay nets that figure, but the mixer overlaps the silence by the outgoing's
// own stamp: the difference is time the incoming waits.
test("a pause-and-talk break after a short cross stamp adds back what the stamp didn't overlap", async () => {
  onAir(200);
  (queue.current as any).track.crossSec = 4;
  await push('after-break', 180);
  await push('then', 180);
  Object.assign(queue.upcoming[0], { sent: true, pauseDelaySec: 20 });
  const [row, then] = upcomingRows().map((r) => airsInSec(r.airsAt)!);
  assert.ok(Math.abs(row - (200 + 20 + (CROSS - 4))) < 2, `at ${row}s`);
  assert.ok(Math.abs(then - (row + 180 - CROSS)) < 2, `then at ${then}s`);
});

test('the seam rule, directly', async () => {
  const { seamStartSec, exitOverlapSec, stemClipExtraSec, pendingStemCueInSec } = await import('../src/broadcast/queue/pure.js');
  const stamped = (crossSec?: number) => ({ track: { id: 't', title: 't', ...(crossSec == null ? {} : { crossSec }) } }) as any;
  assert.equal(exitOverlapSec(stamped(6), 12), 6);
  assert.equal(exitOverlapSec(stamped(0), 12), 0, 'a zero stamp is a hard cut, not a missing one');
  assert.equal(exitOverlapSec(stamped(), 12), 12);
  assert.equal(exitOverlapSec(null, 12), 12, 'an untracked play overlaps by the station crossfade');
  assert.equal(exitOverlapSec(stamped(), NaN), 0);
  assert.equal(seamStartSec(100, stamped(6), {}, 12), 94);
  assert.equal(seamStartSec(100, stamped(6), { bedded: true, bedDelaySec: 10 }, 12), 110);
  assert.equal(seamStartSec(100, stamped(6), { pauseDelaySec: 10 }, 12), 116);
  assert.equal(seamStartSec(100, stamped(15), { pauseDelaySec: 10 }, 12), 110, 'a stamp above the station figure never pulls a break earlier');
  assert.equal(seamStartSec(100, stamped(), { pauseDelaySec: 0 }, 12), 100, 'a zero-delay break still replaces the seam');
  const blend = (clipSec: unknown, crossSec?: number) => ({ ...stamped(crossSec), stemBlend: { clipSec } }) as any;
  assert.equal(stemClipExtraSec(blend(16, 0.3), { stemSeam: true }, 12), 15.7);
  assert.equal(stemClipExtraSec(blend(16), { stemSeam: true }, 12), 4);
  assert.equal(stemClipExtraSec(blend(8), { stemSeam: true }, 12), 0, 'never negative');
  assert.equal(stemClipExtraSec(blend(16, 0.3), {}, 12), 0, 'only into a stem seam');
  assert.equal(stemClipExtraSec(blend(undefined, 0.3), { stemSeam: true }, 12), 0, 'no measured clip, nothing added');
  assert.equal(pendingStemCueInSec({ stemSeam: true, stemCueInSec: 20 }), 20);
  assert.equal(pendingStemCueInSec({ stemSeam: true, stemCueInSec: 20, cueInSec: 0 }), 0, 'any stamped cue in, even 0, has spent it');
  assert.equal(pendingStemCueInSec({ stemCueInSec: 20 }), 0);
  assert.equal(pendingStemCueInSec({ stemSeam: true }), 0);
});

// A whole-track grid cross shortens the outgoing's exit to start on a
// downbeat; the mixer takes the shorter of it and the stamp (cross_stamps).
test('a grid cross shortens the seam overlap, and only a cross the mixer took is kept', async () => {
  const { seamStartSec, exitOverlapSec, keptGridCrossSec } = await import('../src/broadcast/queue/pure.js');
  const stamped = (crossSec?: number, gridCrossSec?: number) =>
    ({ track: { id: 't', title: 't', ...(crossSec == null ? {} : { crossSec }) }, gridCrossSec }) as Parameters<typeof exitOverlapSec>[0];
  assert.equal(exitOverlapSec(stamped(9, 8.6), 12), 8.6);
  assert.equal(exitOverlapSec(stamped(undefined, 8.6), 12), 8.6, 'shorter than the station crossfade too');
  assert.equal(exitOverlapSec(stamped(6, 8.6), 12), 6, 'never longer than the stamp');
  assert.equal(exitOverlapSec(stamped(9, 0), 12), 9, 'zero is no proposal');
  assert.equal(seamStartSec(100, stamped(9, 8.6), {}, 12), 91.4);
  assert.equal(seamStartSec(100, stamped(9, 8.6), { bedded: true, bedDelaySec: 10 }, 12), 110, 'a bed replaces the seam');
  assert.equal(keptGridCrossSec(8.6, 8.6), 8.6);
  assert.equal(keptGridCrossSec(8.6, 8.6004), 8.6, 'the mixer reads three decimals');
  assert.equal(keptGridCrossSec(8.6, 0), undefined, 'a refused proof');
  assert.equal(keptGridCrossSec(8.6, undefined), undefined, 'an older mixer reports nothing');
  assert.equal(keptGridCrossSec(undefined, 8.6), undefined);
});

test('the forecast walk reads the shortened grid cross', async () => {
  onAir(200, 50);
  await push('a', 180);
  await push('b', 240);
  queue.upcoming[0].track.crossSec = 6;
  const plain = airsInSec(upcomingRows()[1].airsAt)!;
  queue.upcoming[0].gridCrossSec = 4.5;
  const shortened = airsInSec(upcomingRows()[1].airsAt)!;
  assert.ok(Math.abs(shortened - plain - 1.5) < 0.5, `b moved ${shortened - plain}s`);
});

// The steer's lead is the same walk as airsAt: a track queued behind the tail
// is forecast where the lead said it would start.
test("a steer's lead is where a track queued behind the tail is forecast", async () => {
  onAir(200, 50);
  await push('a', 180);
  await push('b', 240);
  queue.upcoming[0].track.crossSec = 6;
  const lead = queue.secondsUntilQueuedTail(false)!;
  assert.ok(Math.abs(lead - (150 - CROSS + 180 - 6 + 240 - CROSS)) < 2, `lead ${lead}s`);
  await push('c', 200);
  const c = airsInSec(upcomingRows()[2].airsAt)!;
  assert.ok(Math.abs(c - lead) < 1, `c at ${c}s, lead ${lead}s`);
});

test("a steer's lead: nothing queued, inside the on-air overlap, and idle", async () => {
  onAir(200, 50);
  assert.ok(Math.abs(queue.secondsUntilQueuedTail(false)! - (150 - CROSS)) < 2);
  onAir(200, 195);
  assert.equal(queue.secondsUntilQueuedTail(false), 0, 'already inside the exit overlap: it starts as soon as it is handed over');
  queue.current = null;
  assert.equal(queue.secondsUntilQueuedTail(false), 0);
  await push('a', 100);
  await push('b', 60);
  // Nothing on air: the first starts now with no seam to overlap.
  assert.ok(Math.abs(queue.secondsUntilQueuedTail(false)! - (100 + 60 - CROSS - CROSS)) < 0.5);
});

// --- after a between-tracks jingle (#2519) ------------------------------------
//
// The mixer stamps the incoming track as the outgoing track's tail is fed, but
// a jingle seam has no overlap: the track is heard a tail and a jingle later.
// The queue stores that wait as `heardDelayMs`, and every forecast counts it.

test('heardDelayMs: marker stamp plus queued wait, the outgoing tail and the jingle, less the track stamp', () => {
  const t = 1_800_000_000_000;
  const m = (over: Record<string, unknown> = {}) => ({ startedAtMs: t + 50, durationSec: 5.2, placement: 'between' as const, ...over });
  // The issue's own case: 12 s crossfade, 5.2 s ident, marker ~50 ms after the stamp.
  assert.equal(heardDelayMs(t, m(), 12), 17_250);
  // A run of jingles: the last marker's queuedSec carries the wait behind the others.
  assert.equal(heardDelayMs(t, m({ queuedSec: 3 }), 12), 20_250);
  // The outgoing track's own cross stamp is its tail.
  assert.equal(heardDelayMs(t, m(), 4), 9_250);
  // A marker landing a little before the stamp (the watcher ticked late).
  assert.equal(heardDelayMs(t, m({ startedAtMs: t - 1_400 }), 12), 15_800);
  assert.equal(heardDelayMs(t, m({ durationSec: 0 }), 12), null, 'an unmeasured jingle stores nothing');
  assert.equal(heardDelayMs(t, m({ durationSec: null }), 12), null);
  assert.equal(heardDelayMs(t, m({ placement: 'over' }), 12), null, 'an over-music ID is not on the music timeline');
  assert.equal(heardDelayMs(t, m({ startedAtMs: t - HEARD_MARKER_SKEW_MS - 1 }), 12), null, "another seam's marker");
  assert.equal(heardDelayMs(t, m({ startedAtMs: t + HEARD_MARKER_SKEW_MS + 1 }), 12), null);
  assert.equal(heardDelayMs(t, m({ durationSec: HEARD_DELAY_MAX_MS / 1000 }), 12), null, 'past the ceiling');
  assert.equal(heardDelayMs(t, null, 12), null);
  assert.equal(heardDelayMs(t, m(), null), null, 'no tail figure, no guess');
  assert.equal(heardDelayMs(NaN, m(), 12), null);
});

test('a heard delay pushes every forecast back by the wait, counted from the heard time', async () => {
  onAir(240, 60);
  await push('next', 180);
  await push('after', 200);
  const plain = upcomingRows().map(r => airsInSec(r.airsAt)!);

  queue.current!.heardDelayMs = 17_200;
  const rows = upcomingRows();
  rows.forEach((row, n) => {
    const shifted = airsInSec(row.airsAt)!;
    assert.ok(Math.abs(shifted - plain[n] - 17.2) < 0.5, `row ${n}: ${shifted}s vs ${plain[n]}s`);
    assert.ok(Math.abs(shifted - queue.airForecastSec(queue.upcoming[n])!) < 1, 'still one walk with airForecastSec');
  });
  // B heard 42.8 s ago: 197.2 s left, less the seam's crossfade.
  assert.ok(Math.abs(airsInSec(rows[0].airsAt)! - (240 - 42.8 - CROSS)) < 1);
  assert.ok(Math.abs(queue.remainingSecOnAir()! - (240 - 42.8)) < 1);

  const snap = queue.snapshot() as { current: { startedAt: string; heardAt?: string }; airsAtFrom?: string };
  const stamp = Date.now() - 60_000;
  assert.ok(Math.abs(Date.parse(snap.current.startedAt) - (stamp + 17_200)) < 500, 'published start is the heard time once it has passed');
  assert.equal(snap.current.heardAt, snap.current.startedAt);
  assert.equal(snap.airsAtFrom, 'heard');
});

test('while the jingle plays, startedAt is capped at now and heardAt sits ahead', async () => {
  onAir(240, 3); // stamped 3 s ago: the outgoing tail is still playing
  await push('next', 180);
  queue.current!.heardDelayMs = 17_200;
  const now = Date.now();
  const snap = queue.snapshot() as { current: { startedAt: string; heardAt?: string } };
  assert.ok(Date.parse(snap.current.startedAt) <= Date.now(), 'never published in the future');
  assert.ok(Math.abs(Date.parse(snap.current.startedAt) - now) < 500);
  assert.ok(Math.abs(Date.parse(snap.current.heardAt!) - (now + 14_200)) < 500, 'heardAt is 14.2 s out');
  // The forecast counts the whole wait still ahead: 14.2 s of jingle, then 240 s, less the seam.
  assert.ok(Math.abs(queue.remainingSecOnAir()! - (240 + 14.2)) < 1);
  assert.ok(Math.abs(airsInSec(upcomingRows()[0].airsAt)! - (240 + 14.2 - CROSS)) < 1);
});

test('no heard delay: heardAt absent and startedAt the stamp, as before', async () => {
  onAir(200, 50);
  const snap = queue.snapshot() as { current: { startedAt: string; heardAt?: string } };
  assert.equal(snap.current.heardAt, undefined);
  assert.equal(snap.current.startedAt, queue.current!.startedAt);
  assert.ok(!('heardAt' in JSON.parse(JSON.stringify(snap.current))));
});

test('the public /state keeps airsAtFrom and current.heardAt', async () => {
  onAir(240, 3);
  queue.current!.heardDelayMs = 17_200;
  const pub = publicQueueState(queue.snapshot() as Record<string, unknown>) as { airsAtFrom?: string; current?: { heardAt?: string } };
  assert.equal(pub.airsAtFrom, 'heard');
  assert.ok(pub.current?.heardAt);
});

test('effectiveStartedAtMs folds the heard delay beside an idle pause', () => {
  const now = 1_800_000_000_000;
  const item = { startedAt: new Date(now - 100_000).toISOString(), pausedMs: 30_000, heardDelayMs: 17_000 };
  assert.equal(effectiveStartedAtMs(item, now), now - 53_000);
  assert.equal(effectiveStartedAtMs(item, now, { uncapped: true }), now - 53_000);
  const fresh = { startedAt: new Date(now - 5_000).toISOString(), heardDelayMs: 17_000 };
  assert.equal(effectiveStartedAtMs(fresh, now), now, 'capped');
  assert.equal(effectiveStartedAtMs(fresh, now, { uncapped: true }), now + 12_000);
  assert.equal(heardAtMs(fresh, now), now + 12_000);
  assert.equal(heardAtMs({ startedAt: fresh.startedAt }, now), null);
  // Pause behaviour unchanged with no heard delay.
  const paused = { startedAt: new Date(now - 100_000).toISOString(), pausedMs: 30_000 };
  assert.equal(effectiveStartedAtMs(paused, now), now - 70_000);
  assert.equal(effectiveStartedAtIso({ startedAt: paused.startedAt }, now), paused.startedAt);
});

// The on-air track's published length. `duration` stays its own file's span:
// consoles add the clips to it themselves, and would count them twice.
test('onAirSec: a track in or out of a stem clip is on air for longer than its duration', async () => {
  const current = () => publicQueueState(queue.snapshot()).current as { duration?: number; onAirSec?: number };
  onAir(240);
  queue.history = [];
  assert.equal(current().onAirSec, undefined, 'no clip: absent');

  // In by a 16 s clip whose first 0.3 s overlaps the track before it.
  queue.history = [{ track: { id: 'before', title: 'Before', crossSec: 0.3 }, stemBlend: { clipPath: '/c.wav', clipSec: 16 } }] as any;
  Object.assign(queue.current as any, { stemSeam: true, cueInSec: 20 });
  assert.equal(current().duration, 220);
  assert.equal(current().onAirSec, 235.7);
  assert.equal(queue.seamRead().current?.onAirSec, 235.7);
  assert.ok(Math.abs(queue.remainingSecOnAir()! - 235.7) < 0.5, 'the forecasts count from the same end');

  // And out by a split one, which plays 4 s of it before the next song enters.
  Object.assign(queue.current as any, { cueOutSec: 200, stemBlend: {
    clipPath: '/d.wav', leadPath: '/lead.wav', entryPath: '/entry.wav', clipSec: 30,
    beatsPlayback: { timing: { incomingEntryFrame: 176_400, sampleRate: 44_100 } },
  } });
  assert.equal(current().duration, 180);
  assert.equal(current().onAirSec, 199.7);
  queue.history = [];
});
