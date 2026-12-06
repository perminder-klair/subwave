// Now-playing elapsed time and remaining-time forecasts exclude idle-pause
// time (#2403), while keeping the original `startedAt` intact for show-change
// detection, history, and seam lookups.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-idle-elapsed-'));

const { effectiveStartedAtIso, effectiveStartedAtMs } = await import('../src/broadcast/queue/pure.js');
const { queue } = await import('../src/broadcast/queue.js');
const { createStreamIdleMonitor } = await import('../src/broadcast/stream-idle.js');
const { programmeShowKey } = await import('../src/broadcast/resume-show.js');

after(() => {
  if (queue._persistTimer) clearTimeout(queue._persistTimer);
  if (queue._recentPlaysTimer) clearTimeout(queue._recentPlaysTimer);
});

test('effectiveStartedAtMs leaves unpaused tracks unchanged and clamps future skew', () => {
  const start = Date.parse('2026-11-28T20:00:00.000Z');
  const now = start + 120_000;
  assert.equal(effectiveStartedAtMs({ startedAt: new Date(start).toISOString() }, now), start);
  assert.equal(effectiveStartedAtIso({ startedAt: new Date(start).toISOString() }, now), new Date(start).toISOString());

  // Pathological pause larger than wall-clock age clamps at nowMs so clients
  // never treat the shifted start as future clock skew.
  assert.equal(
    effectiveStartedAtMs({ startedAt: new Date(start).toISOString(), pausedMs: 600_000 }, now),
    now,
  );
  assert.equal(effectiveStartedAtMs(null, now), null);
});

test('effectiveStartedAtMs excludes both completed and active idle pauses', () => {
  const start = Date.parse('2026-11-28T20:00:00.000Z');
  const pausedAt = start + 10 * 60_000; // paused 10m into track
  const duringPause = pausedAt + 13 * 60 * 60_000; // 13h later, still paused

  // While actively paused, effective start advances with now so elapsed stays
  // frozen at 10m instead of climbing to 790m.
  const effDuring = effectiveStartedAtMs(
    { startedAt: new Date(start).toISOString(), pausedAt: new Date(pausedAt).toISOString() },
    duringPause,
  );
  assert.equal(duringPause - effDuring!, 10 * 60_000);

  // After resume + 2 more minutes of playback, elapsed is 12m (not 792m).
  const afterResume = duringPause + 2 * 60_000;
  const effAfter = effectiveStartedAtMs(
    { startedAt: new Date(start).toISOString(), pausedMs: 13 * 60 * 60_000 },
    afterResume,
  );
  assert.equal(afterResume - effAfter!, 12 * 60_000);
});

test('queue snapshot and remainingSecOnAir exclude idle pauses while keeping original startedAt', () => {
  const realNow = Date.now;
  let now = Date.parse('2026-11-28T20:00:00.000Z');
  Date.now = () => now;
  const durationSec = 27 * 60 + 3; // 27:03, matching #2403
  try {
    queue.current = {
      track: { id: 'long-track', title: 'Long Mix', artist: 'DJ', duration: durationSec },
      startedAt: new Date(now).toISOString(),
      source: 'ai',
    };
    queue.upcoming = [];
    queue.history = [];

    // 12 minutes of playback, then a 13-hour overnight idle pause.
    now += 12 * 60_000;
    queue.noteIdlePauseStart(now);
    assert.equal(queue.current.pausedAt, new Date(now).toISOString());

    // 6 hours into the pause: elapsed stays frozen at 12:00.
    now += 6 * 60 * 60_000;
    const midSnap = queue.snapshot();
    assert.equal(now - Date.parse(midSnap.current!.startedAt!), 12 * 60_000);
    assert.equal(Math.round(queue.remainingSecOnAir()!), durationSec - 12 * 60);

    // 7 more hours paused (13h total), then resume.
    now += 7 * 60 * 60_000;
    queue.noteIdlePauseEnd(13 * 60 * 60_000, now);
    assert.equal(queue.current.pausedAt, undefined);
    assert.equal(queue.current.pausedMs, 13 * 60 * 60_000);

    // 4 seconds after resume: elapsed is 12:04 (not 792:04) and remaining is ~14:59.
    now += 4_000;
    const resumedSnap = queue.snapshot();
    assert.equal(now - Date.parse(resumedSnap.current!.startedAt!), 12 * 60_000 + 4_000);
    assert.equal(Math.round(queue.remainingSecOnAir()!), durationSec - (12 * 60 + 4));

    // A second pause on the same long track accumulates cleanly.
    queue.noteIdlePauseStart(now);
    now += 30 * 60_000;
    queue.noteIdlePauseEnd(30 * 60_000, now);
    now += 60_000;
    const secondSnap = queue.snapshot();
    assert.equal(now - Date.parse(secondSnap.current!.startedAt!), 13 * 60_000 + 4_000);

    // Raw startedAt is never mutated, so show-change detection still sees the
    // track's true original start time from 13+ hours earlier.
    assert.equal(queue.current.startedAt, '2026-11-28T20:00:00.000Z');
    assert.ok(programmeShowKey(queue.current) !== null);
  } finally {
    Date.now = realNow;
    queue.current = null;
  }
});

test('controller restart mid-pause preserves persisted pausedAt and recovers full downtime on resume', () => {
  const start = Date.parse('2026-11-28T20:00:00.000Z');
  const pausedAt = start + 5 * 60_000;
  const rebootAt = pausedAt + 4 * 60 * 60_000;
  const resumeAt = rebootAt + 10 * 60_000;

  queue.current = {
    track: { id: 'restarted', title: 'Restarted', artist: 'DJ', duration: 1800 },
    startedAt: new Date(start).toISOString(),
    pausedAt: new Date(pausedAt).toISOString(),
    source: 'ai',
  };
  try {
    // Boot adopts idle === true and calls noteIdlePauseStart(rebootAt): must
    // NOT overwrite the pre-restart pausedAt recovered from queue.json.
    queue.noteIdlePauseStart(rebootAt);
    assert.equal(queue.current.pausedAt, new Date(pausedAt).toISOString());

    // Monitor only saw the 10m post-boot slice; wall delta recovers the full 4h10m.
    queue.noteIdlePauseEnd(10 * 60_000, resumeAt);
    assert.equal(queue.current.pausedMs, 4 * 60 * 60_000 + 10 * 60_000);
    assert.equal(queue.current.pausedAt, undefined);

    // Stale pausedAt when boot confirms mixer is already live is cleared cleanly.
    queue.current.pausedAt = new Date(resumeAt).toISOString();
    queue.clearStaleIdlePause();
    assert.equal(queue.current.pausedAt, undefined);
  } finally {
    queue.current = null;
  }
});

test('stream idle monitor fires onPause, onPauseEnd with monotonic ms, and onLiveBoot', async () => {
  let mono = 10_000;
  let count: number | null = 0;
  let pauses = 0;
  let liveBoots = 0;
  const pauseEnds: number[] = [];

  const monitor = createStreamIdleMonitor({
    clock: () => mono,
    idleStatus: async () => false,
    idleOn: async () => { mono += 25; },
    idleOff: async () => { mono += 25; },
    refresh: async () => {},
    mountStart: () => 'mount-1',
    gatedListenerCount: () => count,
    streamSettings: () => ({ idleWhenEmpty: true, idleAfterMinutes: 1 }),
    setStreamIdle: () => {},
    warmHeavy: async () => {},
    log: () => {},
    onPause: () => { pauses += 1; },
    onPauseEnd: (ms) => { pauseEnds.push(ms); },
    onLiveBoot: () => { liveBoots += 1; },
  });

  await monitor.initialize();
  assert.equal(liveBoots, 1);
  assert.equal(pauses, 0);

  // Trigger idle pause after 1 minute empty.
  await monitor.tick();
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try {
    await monitor.tick();
  } finally {
    Date.now = realNow;
  }
  assert.equal(monitor.isIdle(), true);
  assert.equal(pauses, 1);

  // Stay paused for 13 hours, then a listener arrives.
  const thirteenHoursMs = 13 * 60 * 60_000;
  mono += thirteenHoursMs;
  count = 1;
  await monitor.tick();
  assert.equal(monitor.isIdle(), false);
  assert.deepEqual(pauseEnds, [thirteenHoursMs]);
});

test('a mixer restart mid-pause marks the re-asserted pause on the track the restarted mixer froze', async () => {
  let mono = 10_000;
  let mounts = 'mount-1';
  let count: number | null = 0;
  let pauses = 0;
  const pauseEnds: number[] = [];

  const monitor = createStreamIdleMonitor({
    clock: () => mono,
    idleStatus: async () => true, // boot adopts a running pause
    idleOn: async () => {},
    idleOff: async () => {},
    refresh: async () => {},
    mountStart: () => mounts,
    gatedListenerCount: () => count,
    streamSettings: () => ({ idleWhenEmpty: true, idleAfterMinutes: 1 }),
    setStreamIdle: () => {},
    warmHeavy: async () => {},
    log: () => {},
    onPause: () => { pauses += 1; },
    onPauseEnd: (ms) => { pauseEnds.push(ms); },
  });

  await monitor.initialize();
  assert.equal(pauses, 1);

  // A still-empty room re-asserts without a restart: no new pause is marked.
  await monitor.tick();
  assert.equal(pauses, 1);

  // The mixer restarts (new mounts) and boots live; the next tick re-asserts
  // the pause, which freezes whatever track it started.
  mounts = 'mount-2';
  mono += 60_000;
  await monitor.tick();
  assert.equal(monitor.isIdle(), true);
  assert.equal(pauses, 2);

  // The resume settles the re-stamped window.
  mono += 2 * 60 * 60_000;
  count = 1;
  await monitor.tick();
  assert.deepEqual(pauseEnds, [2 * 60 * 60_000]);
});

test('a re-asserted pause stamps the new track, which then reads frozen until resume', () => {
  const realNow = Date.now;
  let now = Date.parse('2026-11-28T22:00:00.000Z');
  Date.now = () => now;
  try {
    // The restarted mixer started a fresh track: no stamp from the old pause.
    queue.current = {
      track: { id: 'after-restart', title: 'After Restart', artist: 'DJ', duration: 600 },
      startedAt: new Date(now).toISOString(),
      source: 'auto',
    };
    now += 30_000;
    queue.noteIdlePauseStart(now); // the re-assert's onPause
    now += 60 * 60_000;
    assert.equal(now - Date.parse(queue.snapshot().current!.startedAt!), 30_000);
    assert.equal(Math.round(queue.remainingSecOnAir()!), 600 - 30);
  } finally {
    Date.now = realNow;
    queue.current = null;
  }
});

test('history rows keep the raw air time and drop the idle-pause fields', () => {
  const start = '2026-11-28T20:00:00.000Z';
  queue.current = {
    track: { id: 'paused-then-played', title: 'Paused', artist: 'DJ', duration: 1800 },
    startedAt: start,
    pausedMs: 3_600_000,
    pausedAt: '2026-11-28T21:30:00.000Z',
    source: 'ai',
  };
  queue.upcoming = [];
  queue.history = [];
  try {
    queue.onTrackStarted({ title: 'Next Up', artist: 'Someone', album: 'LP', subsonic_id: 'next-up' });
    const row = queue.history[0];
    assert.equal(row.track.id, 'paused-then-played');
    assert.equal(row.startedAt, start);
    assert.ok(row.endedAt);
    assert.equal('pausedMs' in row, false);
    assert.equal('pausedAt' in row, false);
  } finally {
    queue.current = null;
    queue.history = [];
  }
});
