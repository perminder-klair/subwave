// The heard delay after a between-tracks jingle, as the watcher stamps it
// (#2519).
//
// The mixer writes the incoming track's now-playing.json as the outgoing
// track's tail is fed, and the jingle's marker ~50 ms after it. A jingle seam
// has no overlap, so the track is first heard the tail and the jingle later.
// What regresses silently here:
//
//  - the delay not stamped when the marker is already down at the track's
//    start, so every forecast behind it reads early by a tail and a jingle;
//  - a marker that lands a tick late being ignored: the watcher looks again on
//    the next two ticks, and then sets the seam label and the delay together;
//  - looking for ever, so a much later marker (the next seam's) moves a
//    track that is long past its start;
//  - an unmeasured jingle guessed at instead of storing nothing;
//  - the delay leaking into the history row, which keeps the raw air time.
//
// Run: npm test -- jingle-seam-heard

import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-jingle-heard-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};

after(() => {
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  library.shutdown();
});

const CROSS = 12;
await settings.load();
await settings.update({ crossfadeDuration: CROSS });

const jingleFile = () => config.liquidsoap.jinglePlayingFile;
// Liquidsoap stamps startedAt as unix SECONDS.
function jingleMarker(atMs: number, extra: Record<string, unknown> = {}) {
  writeFileSync(jingleFile(), JSON.stringify({ filename: '/x/ident.wav', startedAt: atMs / 1000, durationSec: 5.2, queuedSec: 0, ...extra }));
}

beforeEach(() => {
  rmSync(jingleFile(), { force: true });
  q.upcoming = [];
  q.current = null;
  q._jingleSeamRecheck = null;
});

// A song on air for four minutes, then `id` comes on. `prev` is merged into the
// outgoing track (its own crossSec, say).
function trackStarts(id: string, prev: Record<string, unknown> = {}) {
  q.lastSeenKey = null;
  q.current = {
    track: { id: `prev-${id}`, title: `Prev ${id}`, artist: 'A', duration: 240, ...prev },
    startedAt: new Date(Date.now() - 240_000).toISOString(),
  };
  q.upcoming = [{ sent: true, track: { id, title: `Song ${id}`, artist: 'B', duration: 200 } }];
  const autoPick = queue.autoPick;
  queue.autoPick = false;
  try {
    queue.onTrackStarted({ title: `Song ${id}`, artist: 'B', subsonic_id: id } as never);
  } finally {
    queue.autoPick = autoPick;
  }
  return q.current;
}

const stampOf = (item: { startedAt: string }) => Date.parse(item.startedAt);
const seamLabel = () => q._airedSeam?.label ?? null;

test('a jingle marker already down at the start stamps the heard delay on the outgoing tail', () => {
  jingleMarker(Date.now() - 20);
  const cur = trackStarts('h1', { crossSec: 8 });
  assert.equal(seamLabel(), 'After jingle');
  const expected = (Date.now() - 20) + (8 + 5.2) * 1000 - stampOf(cur);
  assert.ok(Math.abs(cur.heardDelayMs - expected) < 100, `${cur.heardDelayMs} vs ${expected}`);
  assert.equal(q._jingleSeamRecheck, null, 'found: nothing left to look for');
});

test('an outgoing track with no cross stamp uses the station crossfade, and a run adds its queued wait', () => {
  jingleMarker(Date.now() - 20, { queuedSec: 3 });
  const cur = trackStarts('h2');
  const expected = (Date.now() - 20) + (3 + CROSS + 5.2) * 1000 - stampOf(cur);
  assert.ok(Math.abs(cur.heardDelayMs - expected) < 100, `${cur.heardDelayMs} vs ${expected}`);
});

test('a marker that lands a tick late sets the label and the delay together', () => {
  const cur = trackStarts('h3', { crossSec: 10 });
  assert.equal(cur.heardDelayMs, undefined);
  assert.notEqual(seamLabel(), 'After jingle');
  // The marker trails now-playing.json; the next tick, 1.5 s on, sees it.
  // Move the stamp back a tick rather than wait one.
  cur.startedAt = new Date(stampOf(cur) - 1_500).toISOString();
  jingleMarker(stampOf(cur) + 40);
  queue.recheckJingleSeam();
  assert.equal(seamLabel(), 'After jingle');
  const expected = 40 + (10 + 5.2) * 1000;
  assert.ok(Math.abs(cur.heardDelayMs - expected) < 100, `${cur.heardDelayMs} vs ${expected}`);
  assert.equal(q._jingleSeamRecheck, null);
});

test('the late look gives up after two ticks', () => {
  const cur = trackStarts('h4', { crossSec: 10 });
  queue.recheckJingleSeam();
  queue.recheckJingleSeam();
  assert.equal(q._jingleSeamRecheck, null, 'two ticks, then done');
  cur.startedAt = new Date(stampOf(cur) - 4_500).toISOString();
  jingleMarker(stampOf(cur) + 40);
  queue.recheckJingleSeam();
  assert.equal(cur.heardDelayMs, undefined, 'a marker after the window moves nothing');
  assert.notEqual(seamLabel(), 'After jingle');
});

test('the late look stands down once another track is on', () => {
  const first = trackStarts('h5', { crossSec: 10 });
  q.current = { track: { id: 'other', title: 'Other' }, startedAt: new Date().toISOString() };
  jingleMarker(Date.now() - 10); // a marker the look would otherwise take
  assert.ok(stampOf(first) > 0);
  queue.recheckJingleSeam();
  assert.equal(first.heardDelayMs, undefined);
  assert.equal(q.current.heardDelayMs, undefined);
  assert.equal(q._jingleSeamRecheck, null);
});

test('an unmeasured jingle labels the seam and stores no delay', () => {
  jingleMarker(Date.now() - 20, { durationSec: 0 });
  const cur = trackStarts('h6', { crossSec: 8 });
  assert.equal(seamLabel(), 'After jingle');
  assert.equal(cur.heardDelayMs, undefined);
});

test("an over-music ID is not between the songs: no delay", () => {
  jingleMarker(Date.now() - 20, { placement: 'over' });
  const cur = trackStarts('h7', { crossSec: 8 });
  queue.recheckJingleSeam();
  assert.equal(cur.heardDelayMs, undefined);
});

test('the history row keeps the raw air time and drops the heard delay', () => {
  jingleMarker(Date.now() - 20);
  const cur = trackStarts('h8', { crossSec: 8 });
  assert.ok(cur.heardDelayMs > 0);
  q.upcoming = [{ sent: true, track: { id: 'h8-next', title: 'Song h8-next', artist: 'B', duration: 200 } }];
  q.lastSeenKey = null;
  const autoPick = queue.autoPick;
  queue.autoPick = false;
  try {
    queue.onTrackStarted({ title: 'Song h8-next', artist: 'B', subsonic_id: 'h8-next' } as never);
  } finally {
    queue.autoPick = autoPick;
  }
  const row = q.history[0];
  assert.equal(row.track.id, 'h8');
  assert.equal(row.startedAt, cur.startedAt);
  assert.equal('heardDelayMs' in row, false);
});
