// music/measured-length-policy.ts + the length ladder (music/track-duration.ts)
// + the queue clocks that read it (queue.playableSecOf, remainingSecOnAir).
//
// A VBR MP3 with no Xing/Info header has its length estimated by the music
// server, sometimes minutes too long (a 5:19 track listed at 31:41). The
// whole-file `edges` facet stores the decoded length; when it is measured and
// more than SOURCE_OVERSTATES_SEC shorter, every length reader takes it. These
// tests go through the DB, because the ladder reads the decoded length there.
import assert from 'node:assert/strict';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const stateDir = createTempDir(path.join(tmpdir(), 'subwave-measured-length-'));
process.env.STATE_DIR = stateDir;

const settings = await import('../src/settings.js');
await settings.load();
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const { believedLengthSec, SOURCE_OVERSTATES_SEC } = await import('../src/music/measured-length-policy.js');
const { knownTrackLengthSeconds, aboveKnownTrackCeiling } = await import('../src/music/track-duration.js');
const { queue } = await import('../src/broadcast/queue.js');

await library.load();

const row = (id: string, duration: number, decodedMs?: number) => {
  db.upsertTrackMeta(id, { title: id, artist: 'A', album: 'Al', duration } as never);
  if (decodedMs != null) db.writeFacetResults(id, { source: 'url', edges: { leadMs: 0, tailMs: 0, durationMs: decodedMs } });
};
row('overstated', 1901, 319_000); // 31:41 listed, 5:19 decoded
row('agrees', 300, 298_500); // within the tolerance: the listed length stays
row('just-past', 300, 296_900); // 3.1 s shorter
row('longer-decoded', 300, 330_000); // decoded longer: left alone
row('unmeasured', 1901);

test('the policy: decoded only when measured and shorter by more than the tolerance', () => {
  assert.equal(SOURCE_OVERSTATES_SEC, 3);
  assert.equal(believedLengthSec(1901, 319_000), 319);
  assert.equal(believedLengthSec(300, 297_000), 300, 'exactly 3 s shorter keeps the listed length');
  assert.equal(believedLengthSec(300, 296_900), 296.9);
  assert.equal(believedLengthSec(300, 330_000), 300);
  assert.equal(believedLengthSec(300, null), 300);
  assert.equal(believedLengthSec(300, 0), 300);
  assert.equal(believedLengthSec(300, Number.NaN), 300);
  assert.equal(believedLengthSec(null, 319_000), null, 'an unknown listed length stays unknown');
  assert.equal(believedLengthSec(0, 319_000), null);
});

test('the ladder takes the decoded length from the library row', () => {
  // A Subsonic pick carries the listed length on the track object.
  assert.equal(knownTrackLengthSeconds({ id: 'overstated', duration: 1901 }), 319);
  // An agent pick carries none: the row's listed length, then the same fix.
  assert.equal(knownTrackLengthSeconds({ id: 'overstated' }), 319);
  assert.equal(knownTrackLengthSeconds({ id: 'agrees', duration: 300 }), 300);
  assert.equal(knownTrackLengthSeconds({ id: 'just-past', duration: 300 }), 296.9);
  assert.equal(knownTrackLengthSeconds({ id: 'longer-decoded', duration: 300 }), 300);
  assert.equal(knownTrackLengthSeconds({ id: 'unmeasured', duration: 1901 }), 1901);
  // No id: nothing to look up, the listed length as before.
  assert.equal(knownTrackLengthSeconds({ duration: 1901 }), 1901);
  // An id the library does not hold.
  assert.equal(knownTrackLengthSeconds({ id: 'nowhere', duration: 1901 }), 1901);
});

test('the length cap judges the decoded length', () => {
  assert.equal(aboveKnownTrackCeiling({ id: 'overstated', duration: 1901 }, 600), false);
  assert.equal(aboveKnownTrackCeiling({ id: 'unmeasured', duration: 1901 }, 600), true);
});

test('the coast pool judges the cap on the decoded length', async () => {
  const { createPoolBuilder } = await import('../src/broadcast/auto-pool.js');
  const b = createPoolBuilder({ recentIds: new Set(), recentKeys: new Set(), targetPool: 10, maxPerArtist: 10, selectionMaxSec: 600 } as any);
  b.take('test', [
    { id: 'overstated', title: 'o', artist: 'O', duration: 1901 },
    { id: 'unmeasured', title: 'u', artist: 'U', duration: 1901 },
  ], 10);
  assert.deepEqual(b.pool.map(t => t.id), ['overstated']);
});

test('queue clocks: a row ahead and the track on air run on the decoded length', () => {
  const item = { track: { id: 'overstated', title: 'o', artist: 'A', duration: 1901 }, sent: true } as any;
  assert.equal(queue.playableSecOf(item), 319);
  assert.equal(queue.playableSecOf({ track: { id: 'unmeasured', title: 'u', artist: 'A', duration: 1901 } } as any), 1901);
  // A cue stamped at the drain still ends it earlier.
  assert.equal(queue.playableSecOf({ ...item, cueOutSec: 300 }), 300);

  const savedCurrent = queue.current;
  try {
    queue.current = { track: item.track, startedAt: new Date(Date.now() - 19_000).toISOString() } as any;
    const left = queue.remainingSecOnAir();
    assert.ok(left != null && Math.abs(left - 300) < 1.5, `about 300 s left of 319, got ${left}`);
  } finally {
    queue.current = savedCurrent;
  }
});

test.after(async () => {
  db.close();
  await removeTempDir(stateDir);
});
