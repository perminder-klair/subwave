// The feed's copy of /state (#2072). `streamIdleWindow` is published as ages,
// so two polls of a quiet station differ only there. The feed compares each
// poll with the last by JSON and keeps the old object when nothing changed,
// which is what stops a quiet poll re-rendering every feed consumer.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StationState } from '@/lib/types';
import { feedState, HEARD_MAX_AHEAD_MS, measuredStart, onAirTrack, serverTrackStartMs } from './useStationFeed';

const poll = (startedMsAgo: number, endedMsAgo: number | null): StationState => ({
  current: { title: 'Song', startedAt: '2026-10-29T10:00:00.000Z' },
  upcoming: [],
  history: [],
  streamIdle: endedMsAgo === null,
  streamIdleWindow: { startedMsAgo, endedMsAgo },
  timezone: 'Europe/London',
} as StationState);

test('two polls of a quiet station compare equal once the ages are dropped', () => {
  // A live station paused once, five seconds between polls.
  assert.notEqual(JSON.stringify(poll(905_000, 300_000)), JSON.stringify(poll(910_000, 305_000)));
  assert.equal(JSON.stringify(feedState(poll(905_000, 300_000))), JSON.stringify(feedState(poll(910_000, 305_000))));
  // And during a pause.
  assert.equal(JSON.stringify(feedState(poll(60_000, null))), JSON.stringify(feedState(poll(65_000, null))));
});

test('everything else in the payload is kept', () => {
  const st = feedState(poll(905_000, 300_000)) as StationState & { current?: unknown };
  assert.equal('streamIdleWindow' in st, false);
  assert.deepEqual(st.current, { title: 'Song', startedAt: '2026-10-29T10:00:00.000Z' });
  assert.equal(st.streamIdle, false);
  assert.equal(st.timezone, 'Europe/London');
  // An older controller's payload passes through unchanged.
  assert.deepEqual(feedState({ upcoming: [], history: [] }), { upcoming: [], history: [] });
});

// #2519: after a between-tracks jingle the track is stamped as the outgoing
// tail is fed and heard a tail and a jingle later. The feed counts elapsed time
// and progress, and switches the title, from heardAt when /state sends it.
test('the track clock prefers heardAt, even while it sits ahead of now', () => {
  const now = Date.parse('2026-12-08T10:00:00.000Z');
  const iso = (ms: number) => new Date(ms).toISOString();
  const cur = { title: 'Song', startedAt: iso(now - 60_000), heardAt: iso(now - 42_800) };
  assert.equal(serverTrackStartMs('Song', cur, now), now - 42_800);
  // During the jingle: startedAt capped at the server's now, heardAt ahead.
  assert.equal(serverTrackStartMs('Song', { title: 'Song', startedAt: iso(now), heardAt: iso(now + 14_200) }, now), now + 14_200);
});

test('without a usable heardAt the clock is startedAt, as before', () => {
  const now = Date.parse('2026-12-08T10:00:00.000Z');
  const iso = (ms: number) => new Date(ms).toISOString();
  assert.equal(serverTrackStartMs('Song', { title: 'Song', startedAt: iso(now - 5_000) }, now), now - 5_000, 'an older controller');
  assert.equal(serverTrackStartMs('Song', { title: 'Song', startedAt: iso(now - 5_000), heardAt: 'nonsense' }, now), now - 5_000);
  assert.equal(serverTrackStartMs('Song', { title: 'Song', startedAt: iso(now - 5_000), heardAt: iso(now - 9_000) }, now), now - 5_000, 'never before the stamp');
  assert.equal(serverTrackStartMs('Song', { title: 'Song', startedAt: iso(now), heardAt: iso(now + HEARD_MAX_AHEAD_MS + 1) }, now), now, 'too far ahead');
  // The existing guards still hold.
  assert.ok(Number.isNaN(serverTrackStartMs('Other', { title: 'Song', startedAt: iso(now - 5_000) }, now)), 'another track');
  assert.ok(Number.isNaN(serverTrackStartMs('Song', { title: 'Song', startedAt: iso(now + 30_000), heardAt: iso(now + 40_000) }, now)), 'a server clock skewed into the future');
  assert.ok(Number.isNaN(serverTrackStartMs(null, { title: 'Song', startedAt: iso(now) }, now)));
});

test('a stem change: the clock keeps the song\'s own start and runs to all its time on air', () => {
  // Gaddi Kaali, 25 Dec 2026: 27 s of clip, then its own file.
  const np = { title: 'Gaddi Kaali', duration: 142.881, onAirSec: 170.028, outputStartedAt: 1798223079808, outputTrackStartedAt: 1798223052681 };
  assert.equal(measuredStart(np), 1798223052681);
  assert.equal(onAirTrack(np)?.duration, 170.028);
  assert.equal(measuredStart({ outputStartedAt: 5 }), 5, 'an older controller');
  const plain = { title: 'Song', duration: 200 };
  assert.equal(onAirTrack(plain), plain, 'the same object: no re-render');
  assert.equal(onAirTrack(null), null);
});
