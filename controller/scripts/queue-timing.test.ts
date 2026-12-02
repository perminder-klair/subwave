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
//
// Run: npm test -- queue-timing

import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import * as settings from '../src/settings.js';
import { queue } from '../src/broadcast/queue.js';
import { publicQueueState } from '../src/util/public-feed.js';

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
