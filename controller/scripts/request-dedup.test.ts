// Regression test for the queue dedup guard (issue #619 + the #538 guarantee).
// Run: `npm test -- request-dedup`.
//
// #538 scoped queue.push()'s dedup to aiPicked picks so listener requests
// never got a silent drop. #619 showed two concurrent listener requests
// resolving to the same song over the slow identify/match window both reach
// push() and queue the track twice (back-to-back replay), because each read
// queuedIds() before the other inserted. The fix broadens the guard to all
// pushes (atomic check-and-insert in push() — no await between the .some()
// test and upcoming.push()), with an allowDuplicate opt-out for explicit
// operator actions. These asserts pin every branch of that behaviour.
//

import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { queue } from '../src/broadcast/queue.js';
import { repeatFinder } from '../src/music/request-match.js';

// Neutralise the real side effects of push(): persist() debounces a JSON write
// and drainToLiquidsoap() renders TTS + writes the handoff file Liquidsoap
// polls. Neither is part of the dedup contract under test, and both would
// touch disk / block on a poll timeout in a bare test process.
const originalPersist = queue.persist;
const originalDrain = queue.drainToLiquidsoap;
(queue as any).persist = () => {};
(queue as any).drainToLiquidsoap = async () => {};

function reset() {
  queue.upcoming = [];
  queue.current = null;
  queue._recentPlays = [];
}

const trackX = { id: 'song-X', title: 'Track X', artist: 'Artist X' };
const trackY = { id: 'song-Y', title: 'Track Y', artist: 'Artist Y' };

beforeEach(reset);

await test('two CONCURRENT listener requests for the same track → one queued, second deduped (#619)', async () => {
  // Fire both pushes "in parallel". push() runs its critical section
  // synchronously to the return, so the second observes the first's insert.
  const [a, b] = await Promise.all([
    queue.push({ track: trackX, requestedBy: 'alice' }),
    queue.push({ track: trackX, requestedBy: 'bob' }),
  ]);
  assert.equal(a, 1, 'first request should queue at position 1');
  assert.equal(b, -1, 'second request should be deduped (-1)');
  assert.equal(queue.upcoming.length, 1, 'only one copy should be in the queue');
});

await test('sequential listener requests for the same track also dedup', async () => {
  const a = await queue.push({ track: trackX, requestedBy: 'alice' });
  const b = await queue.push({ track: trackX, requestedBy: 'bob' });
  assert.equal(a, 1);
  assert.equal(b, -1);
  assert.equal(queue.upcoming.length, 1);
});

await test('a request for the CURRENTLY-PLAYING track is deduped', async () => {
  queue.current = { track: trackX };
  const b = await queue.push({ track: trackX, requestedBy: 'bob' });
  assert.equal(b, -1, 'requesting the on-air track should dedup');
  assert.equal(queue.upcoming.length, 0);
});

await test('distinct tracks are NOT deduped', async () => {
  const a = await queue.push({ track: trackX, requestedBy: 'alice' });
  const b = await queue.push({ track: trackY, requestedBy: 'bob' });
  assert.equal(a, 1);
  assert.equal(b, 2);
  assert.equal(queue.upcoming.length, 2);
});

await test('allowDuplicate (operator studio queue-track) bypasses the guard', async () => {
  const a = await queue.push({ track: trackX, requestedBy: 'studio' });
  const b = await queue.push({ track: trackX, requestedBy: 'studio', allowDuplicate: true });
  assert.equal(a, 1);
  assert.equal(b, 2, 'explicit operator action should always queue');
  assert.equal(queue.upcoming.length, 2);
});

await test('aiPicked picks are still deduped (#538 unchanged)', async () => {
  const a = await queue.push({ track: trackX, aiPicked: true });
  const b = await queue.push({ track: trackX, aiPicked: true });
  assert.equal(a, 1);
  assert.equal(b, -1);
});

await test('a track with no id is never deduped (guard requires track.id)', async () => {
  const noId = { title: 'No Id', artist: 'Anon' };
  const a = await queue.push({ track: noId, requestedBy: 'alice' });
  const b = await queue.push({ track: noId, requestedBy: 'bob' });
  assert.equal(a, 1);
  assert.equal(b, 2, 'without an id there is nothing to match on — both queue');
});

await test('dedupAck distinguishes on-air from already-queued', async () => {
  queue.current = { track: trackX };
  queue.upcoming = [{ track: trackY }];
  const onAir = queue.dedupAck('song-X');
  const queued = queue.dedupAck('song-Y');
  assert.match(onAir, /spinning right now/i, 'on-air track should read as playing now');
  assert.match(queued, /already queued|on the way/i, 'queued track should read as on the way');
});

// The same song under another id: a second source, or a second album, holds its
// own copy, tagged its own way.
const oneSource = { id: 'a-1', title: 'Harbour', artist: 'Kite Avenue' };
const otherSource = { id: 'b-9', title: 'Harbour (feat. Kite Avenue & Rosa Lind)', artist: 'KITE AVENUE' };
const agoMin = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

await test('repeatFinder: one song however its copies are tagged, and never a different one', () => {
  const same: Array<[string, string, string, string]> = [
    ['Harbour', 'Kite Avenue', 'Harbour (feat. Rosa Lind)', 'Kite Avenue'],
    ['Lantern', 'Milo & dox', 'LANTERN', 'MILO, Dox'],
    ['Lantern', 'Milo', 'Lantern', 'Milo & dox'],
    ['Harbour', 'Kite Avenue', 'Harbour (Remastered 2011)', 'Kite Avenue'],
    ['Harbour (Remastered 2011)', 'Kite Avenue', 'Harbour', 'Kite Avenue'],
    ['Harbour', 'The Kites', 'Harbour', 'Kites'],
  ];
  const different: Array<[string, string, string, string]> = [
    ['Harbour', 'Kite Avenue', 'Harbour', 'Rosa Lind'],
    ['Harbour', 'Kite Avenue', 'Harbour Lights', 'Kite Avenue'],
    ['Harbour', 'Kite Avenue', 'Harbour (Live)', 'Kite Avenue'],
    ['Harbour', 'Kite Avenue', 'Harbour (Night Remix)', 'Kite Avenue'],
    ['Harbour', 'Various Artists', 'Harbour', 'Various Artists'],
    ['Harbour', 'Unknown Artist', 'Harbour', '[Unknown Artist]'],
    ['Harbour', '', 'Harbour', ''],
  ];
  const hit = ([t1, a1, t2, a2]: string[]) => !!repeatFinder([{ title: t1, artist: a1 }])({ title: t2, artist: a2 });
  for (const row of same) assert.equal(hit(row), true, row.join(' | '));
  for (const row of different) assert.equal(hit(row), false, row.join(' | '));
});

await test("a request for another source's copy of a queued or playing song is deduped", async () => {
  await queue.push({ track: oneSource, aiPicked: true });
  assert.equal(await queue.push({ track: otherSource, requestedBy: 'bob' }), -1, 'queued');
  assert.equal(queue.upcoming.length, 1);
  assert.match(queue.dedupAck(otherSource), /already queued/i);
  reset();
  queue.current = { track: oneSource } as any;
  assert.equal(await queue.push({ track: otherSource, requestedBy: 'bob' }), -1, 'on air');
  assert.match(queue.dedupAck(otherSource), /spinning right now/i);
  assert.match(queue.cooldownAck(otherSource, 'Harbour'), /spinning right now/i);
});

await test('an operator press and an AI pick are judged by id alone, as before', async () => {
  await queue.push({ track: oneSource, aiPicked: true });
  assert.equal(await queue.push({ track: otherSource, requestedBy: 'studio', operator: true }), 2);
  reset();
  await queue.push({ track: oneSource, aiPicked: true });
  assert.equal(await queue.push({ track: otherSource, aiPicked: true }), 2);
});

await test('requestRepeats reads the queue and the plays inside its window', () => {
  queue._recentPlays = [{ id: oneSource.id, title: oneSource.title, artist: oneSource.artist, endedAt: agoMin(54) }];
  assert.equal(queue.requestRepeats(2)(otherSource), 'cooldown');
  assert.equal(queue.requestRepeats(0.5)(otherSource), null, 'outside the window');
  assert.equal(queue.requestRepeats(0)(otherSource), null, 'cooldown off');
  queue.upcoming = [{ track: oneSource }] as any;
  assert.equal(queue.requestRepeats(0)(otherSource), 'already-queued');
});

after(() => {
  queue.persist = originalPersist;
  queue.drainToLiquidsoap = originalDrain;
});
