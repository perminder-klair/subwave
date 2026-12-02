// One row per recording in an operator listing (music/recording-dedupe.ts):
// what counts as two copies of one song, which copy stays, and that the
// reissue preference is the Era tab's own rule (album-kind.isReissueTitle).
//
// Run: npm test -- recording-dedupe

import assert from 'node:assert/strict';
import test from 'node:test';
import { DURATION_SLACK_SEC, RecordingSet, onePerRecording, recordingKey, sameRecording, type RecordingFacts } from '../src/music/recording-dedupe.js';
import { isReissueTitle, suggestAlbumKind } from '../src/music/album-kind.js';

type Row = RecordingFacts & { id: string; rank?: number };
const row = (id: string, o: Partial<Row> = {}): Row => ({ id, title: 'Teardrop', artist: 'Massive Attack', album: 'Mezzanine', duration: 330, ...o });
const ids = (rows: Row[]) => rows.map(r => r.id);

test('copies match on title and artist, case and accents aside, and on duration within two seconds', () => {
  assert.equal(DURATION_SLACK_SEC, 2);
  assert.ok(sameRecording(row('a'), row('b', { title: 'TEARDROP', artist: 'massive  attack', duration: 332 })));
  assert.ok(sameRecording(row('a', { artist: 'Björk', title: 'Jóga' }), row('b', { artist: 'Bjork', title: 'joga', duration: 328.5 })));
  assert.ok(sameRecording(row('a', { title: 'Don’t Stop' }), row('b', { title: "Don't Stop" })), 'apostrophes fold as nameKey folds them');
  assert.ok(!sameRecording(row('a'), row('b', { duration: 332.5 })), 'past the slack');
  assert.ok(!sameRecording(row('a'), row('b', { title: 'Teardrop (Live)' })));
  assert.ok(!sameRecording(row('a'), row('b', { artist: 'Elizabeth Fraser' })));
});

test('a row missing its title, its artist or its duration is never a copy of anything', () => {
  for (const o of [{ title: null }, { title: '  ' }, { artist: null }, { duration: null }, { duration: 0 }, { duration: NaN }]) {
    assert.ok(!sameRecording(row('a', o), row('b', o)), JSON.stringify(o));
    assert.deepEqual(ids(onePerRecording([row('a', o), row('b', o)])), ['a', 'b'], JSON.stringify(o));
  }
  assert.equal(recordingKey(row('a', { title: null })), null);
});

test('the better-ranked copy stays, in its place, and different songs are untouched', () => {
  const rows = [row('a'), row('x', { title: 'Angel' }), row('b', { album: 'Mezzanine (Deluxe)', duration: 331 }), row('y', { title: 'Inertia Creeps' })];
  assert.deepEqual(ids(onePerRecording(rows)), ['a', 'x', 'y']);
  // With nothing tied, the reissue that ranks better stays too.
  const reissueFirst = [row('b', { album: 'Mezzanine (Bonus Track Version)' }), row('a')];
  assert.deepEqual(ids(onePerRecording(reissueFirst)), ['b']);
  assert.deepEqual(ids(onePerRecording(reissueFirst, () => false)), ['b']);
});

test('on a tie the plain edition takes the reissue copy\'s place', () => {
  const tied = (a: Row, b: Row) => a.rank === b.rank;
  const rows = [
    row('bonus', { album: 'Mezzanine (Bonus Track Version)', rank: 1 }),
    row('x', { title: 'Angel', rank: 1 }),
    row('plain', { rank: 1 }),
    row('remaster', { album: 'Mezzanine (Remastered)', rank: 1 }),
  ];
  assert.deepEqual(ids(onePerRecording(rows, tied)), ['plain', 'x'], 'in the reissue\'s place, and a later reissue does not take it back');
  // Not tied: the better rank wins whatever the album.
  rows[2].rank = 2;
  assert.deepEqual(ids(onePerRecording(rows, tied)), ['bonus', 'x']);
  // Two reissues, or two plain editions: the first.
  assert.deepEqual(ids(onePerRecording([row('a', { album: 'X (Deluxe)' }), row('b', { album: 'X (Expanded Edition)' })], () => true)), ['a']);
  assert.deepEqual(ids(onePerRecording([row('a', { album: 'X' }), row('b', { album: 'Y' })], () => true)), ['a']);
});

test('a claimed recording is held out without being listed', () => {
  const set = new RecordingSet<Row>(() => true);
  set.claim(row('target', { album: 'Mezzanine (Deluxe)' }));
  set.offer(row('plain', { duration: 331 }));
  set.offer(row('angel', { title: 'Angel' }));
  assert.deepEqual(ids(set.rows), ['angel'], 'not even a plain edition takes a claimed copy\'s place');
});

test('the reissue test is the Era tab\'s reissue rule', () => {
  for (const album of ['Mezzanine (Bonus Track Version)', 'Mezzanine (Deluxe)', 'Mezzanine [2019 Remaster]', 'Expanded Edition', '25th Anniversary Edition']) {
    assert.ok(isReissueTitle(album), album);
    assert.equal(suggestAlbumKind({ album }), 'reissue', album);
  }
  for (const album of ['Mezzanine', 'Bonus', null, undefined, '']) assert.ok(!isReissueTitle(album), String(album));
});
