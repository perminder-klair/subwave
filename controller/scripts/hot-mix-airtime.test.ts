// broadcast/hot-mix-airtime.ts + the queue clocks that read it.
//
// A Hot Mix stretch plays a track faster or slower than its file, so its air
// time is its file span replayed through the mixer's tempo profile (radio.liq
// hot_mix_tempo). The start stretch applies only behind the track that names
// its pair id; the end stretch rides the track's own stamps. The seam's own
// overlap is counted apart, by queue/pure.ts seamStartSec, from the planned
// lead (mixOut / safeOut), never from the cross stamp.
//
// Run: `npm test -- hot-mix-airtime`.
import assert from 'node:assert/strict';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const stateDir = createTempDir(path.join(tmpdir(), 'subwave-hotmix-airtime-'));
process.env.STATE_DIR = stateDir;
after(async () => { await removeTempDir(stateDir); });

const settings = await import('../src/settings.js');
await settings.load();
const { airSpanSec, startStretchOf, endStretchOf } = await import('../src/broadcast/hot-mix-airtime.js');
const { queue } = await import('../src/broadcast/queue.js');
const { exitOverlapSec, hotMixLeadSec, seamStartSec } = await import('../src/broadcast/queue/pure.js');

// Output seconds a file span takes under the mixer's factor curve, integrated
// numerically: the factor is a function of output time (radio.liq), so step
// output time and add factor × step of file time until the span is used.
function integrate(fileSpan: number, factorAt: (e: number) => number): number {
  const dt = 0.0005;
  let e = 0;
  let src = 0;
  while (src < fileSpan) { src += factorAt(e) * dt; e += dt; }
  return e;
}
const startFactor = (r: number, hold: number, glide: number) => (e: number) =>
  e <= hold ? r : e >= hold + glide ? 1 : r + (1 - r) * ((e - hold) / glide);

test('no stretch, or tempo 1, leaves the file span', () => {
  assert.equal(airSpanSec(300, null, null), 300);
  assert.equal(airSpanSec(300, { tempo: 1, holdSec: 15, glideSec: 16 }, null), 300);
  assert.equal(airSpanSec(300, null, { tempo: 1, fromSec: 280, rampSec: 8 }), 300);
  assert.equal(airSpanSec(null, { tempo: 1.03, holdSec: 15, glideSec: 16 }, null), null);
  // A malformed tempo is ignored, never a shorter or unknown span.
  assert.equal(airSpanSec(300, { tempo: Number.NaN, holdSec: 15, glideSec: 16 }, null), 300);
  assert.equal(airSpanSec(300, { tempo: 0, holdSec: 15, glideSec: 16 }, null), 300);
});

test('an incoming start stretch: the mixer\'s curve, replayed', () => {
  const r = 1.03;
  const got = airSpanSec(300, { tempo: r, holdSec: 15, glideSec: 16 }, null)!;
  const want = integrate(300, startFactor(r, 15, 16));
  assert.ok(Math.abs(got - want) < 0.01, `${got} vs ${want}`);
  // Faster than its file: shorter on air, by about (r − 1) × (hold + glide / 2).
  assert.ok(got < 300 && 300 - got > 0.6 && 300 - got < 0.75, `${got}`);
  // Slower: longer.
  assert.ok(airSpanSec(300, { tempo: 0.97, holdSec: 15, glideSec: 16 }, null)! > 300);
});

test('an outgoing end ramp counts too', () => {
  const end = { tempo: 1.02, fromSec: 270, rampSec: 8 };
  const got = airSpanSec(300, null, end)!;
  const want = integrate(300, (e) => (e <= 270 ? 1 : e >= 278 ? 1.02 : 1 + 0.02 * ((e - 270) / 8)));
  assert.ok(Math.abs(got - want) < 0.01, `${got} vs ${want}`);
  assert.equal(endStretchOf({ mixOut: { id: 'p1', end } }), end);
});

test('the start stretch applies only behind the track that names the pair', () => {
  const b = { mixIn: { id: 'p1', tempo: 1.03, holdSec: 15, glideSec: 16 } };
  assert.deepEqual(startStretchOf(b, { mixOut: { id: 'p1', end: null } }), { tempo: 1.03, holdSec: 15, glideSec: 16 });
  assert.equal(startStretchOf(b, { mixOut: { id: 'p2', end: null } }), null);
  assert.equal(startStretchOf(b, {}), null);
  assert.equal(startStretchOf(b, null), null);
  assert.equal(startStretchOf({}, { mixOut: { id: 'p1', end: null } }), null);
});

test('queue clocks: the running order and the track on air run on air time', () => {
  const savedCurrent = queue.current;
  const savedUpcoming = queue.upcoming;
  const savedHistory = queue.history;
  try {
    const stretch = { tempo: 1.03, holdSec: 15, glideSec: 16 };
    const startedAt = new Date(Date.now() - 100_000).toISOString();
    const a = {
      // The cross stamp is NOT the overlap the forecast reads: the mix lead is.
      track: { id: 'a', title: 'A', artist: 'X', duration: 300, crossSec: 9 },
      startedAt, sent: true, mixOut: { id: 'p1', leadSec: 15, end: null, outCueSec: 300 },
    } as any;
    const b = {
      track: { id: 'b', title: 'B', artist: 'Y', duration: 300 },
      sent: true, mixIn: { id: 'p1', ...stretch, inCueSec: 0 },
    } as any;
    const c = { track: { id: 'c', title: 'C', artist: 'Z', duration: 200 }, sent: false } as any;
    queue.history = [];
    queue.current = a;
    queue.upcoming = [b, c];
    const bAir = airSpanSec(300, stretch, null)!;
    assert.equal(queue.playableSecOf(b), bAir);
    const rows = queue.upcomingTiming();
    // B fades in at A's end less the mix lead; C behind B's AIR span.
    const aLeft = queue.remainingSecOnAir()!;
    assert.ok(Math.abs(rows[0].airsInSec! - (aLeft - 15)) < 0.05, JSON.stringify(rows));
    assert.equal(rows[0].durationSec, bAir);
    const crossfade = Number(settings.get().crossfadeDuration) || 0;
    assert.ok(Math.abs(rows[1].airsInSec! - (rows[0].airsInSec! + bAir - crossfade)) < 0.05, JSON.stringify(rows));

    // A partner the mixer will not stretch (another pair id): its file span.
    const stranger = { ...b, mixIn: { ...b.mixIn, id: 'p9' } };
    queue.upcoming = [stranger, c];
    assert.equal(queue.playableSecOf(stranger), 300);

    // B on air, stretched behind A (now the last played): its time left is on
    // air time, from its start.
    queue.history = [a];
    queue.current = { ...b, startedAt };
    queue.upcoming = [];
    const left = queue.remainingSecOnAir()!;
    assert.ok(Math.abs(left - (bAir - 100)) < 0.5, `${left} vs ${bAir - 100}`);
  } finally {
    queue.current = savedCurrent;
    queue.upcoming = savedUpcoming;
    queue.history = savedHistory;
  }
});

test('the seam forecast counts a planned Hot Mix overlap: the mix lead, or the safe lead, never the cross stamp', () => {
  const track = { id: 'x', title: 'X', artist: 'Y', duration: 300 } as any;
  // A beat-matched seam: the incoming fades in one lead before the outgoing end.
  const mixed = { track: { ...track, crossSec: 9 }, mixOut: { id: 'p1', leadSec: 15.48, end: null, outCueSec: 290 } } as any;
  assert.equal(hotMixLeadSec(mixed), 15.48);
  assert.equal(exitOverlapSec(mixed, 14), 15.48);
  assert.equal(seamStartSec(100, mixed, {}, 14), 100 - 15.48);
  // The safe transition: its cross stamp is the mixer's buffer (two bars more);
  // the incoming enters one lead before the end.
  const safe = { track: { ...track, crossSec: 6.06 }, safeOut: { id: 's1', barSec: 1.98, leadSec: 2.1, outCueSec: 290 } } as any;
  assert.equal(exitOverlapSec(safe, 14), 2.1);
  assert.equal(seamStartSec(100, safe, {}, 14), 97.9);
  // No plan: the stamp, then the station crossfade, as before.
  assert.equal(hotMixLeadSec({}), null);
  assert.equal(exitOverlapSec({ track: { ...track, crossSec: 9 } } as any, 14), 9);
  assert.equal(exitOverlapSec({ track } as any, 14), 14);
});

// Aired 25 Dec: a track started 67.06 s in, 31.22 s before the one ahead of it
// ended. Both were planned when the link behind it was written, and neither was
// in its forecast, so the seam came 149 s early and the link was dropped.
test('the look-ahead behind a held track counts its planned Hot Mix entry', () => {
  const saved = { current: queue.current, upcoming: queue.upcoming, history: queue.history };
  try {
    const a = {
      track: { id: 'a', title: 'A', artist: 'X', duration: 400 },
      startedAt: new Date(Date.now() - 100_000).toISOString(), sent: true,
      mixOut: { id: 'p1', leadSec: 31.22, end: null, outCueSec: 400 },
    } as any;
    const b = {
      track: { id: 'b', title: 'B', artist: 'Y', duration: 420 }, sent: false,
      mixIn: { id: 'p1', tempo: 1, holdSec: 0, glideSec: 0, inCueSec: 67.06 },
    } as any;
    queue.history = [];
    queue.current = a;
    queue.upcoming = [b];
    assert.equal(queue.heldPlayableSec(b), 420 - 67.06);
    assert.equal(queue.playableSecOf(b), 420 - 67.06);
    const near = (got: number | null, want: number) => assert.ok(got != null && Math.abs(got - want) < 0.5, `${got} vs ${want}`);
    near(queue.pickLeadSecBehind(b), 300 - 31.22 + 420 - 67.06);
    // No anchor: the pick follows the track on air, whose exit is not planned.
    near(queue.pickLeadSecBehind(null), 300);

    // A seam that no longer stands, or none: the whole file, as before.
    b.mixIn.id = 'p9';
    assert.equal(queue.heldPlayableSec(b), 420);
    delete b.mixIn;
    delete a.mixOut;
    near(queue.pickLeadSecBehind(b), 720);

    // The safe transition's entry counts the same way.
    a.safeOut = { id: 's1', barSec: 1.98, leadSec: 2.1, outCueSec: 400 };
    b.safeIn = { id: 's1', inCueSec: 12 };
    near(queue.pickLeadSecBehind(b), 300 - 2.1 + 420 - 12);

    // A pick made ahead: the track waiting before the anchor counts too, less
    // the overlap planned out of it.
    const c = {
      track: { id: 'c', title: 'C', artist: 'Z', duration: 200 }, sent: false,
      mixIn: { id: 'p2', tempo: 1, holdSec: 0, glideSec: 0, inCueSec: 20 },
    } as any;
    b.sent = true;
    b.mixOut = { id: 'p2', leadSec: 30, end: null, outCueSec: 420 };
    queue.upcoming = [b, c];
    near(queue.pickLeadSecBehind(c), (300 - 2.1) + (queue.playableSecOf(b)! - 30) + (200 - 20));
    queue.upcoming = [b];
    delete b.mixOut;
    b.sent = false;

    // An unknown length still means no look-ahead.
    b.track.duration = 0;
    assert.equal(queue.pickLeadSecBehind(b), null);
  } finally {
    Object.assign(queue, saved);
  }
});
