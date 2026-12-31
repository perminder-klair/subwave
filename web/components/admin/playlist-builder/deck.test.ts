import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EMPTY_DECK, applyOrder, commit, dedupe, deckSignature, duplicateIds, flowStats, meanBpm, moveTrack,
  redo, removeAt, sortDeck, startTimes, tracklistText, undo,
} from './deck';
import type { DraftTrack } from './types';

const t = (id: string, o: Partial<DraftTrack> = {}): DraftTrack =>
  ({ id, title: id.toUpperCase(), artist: 'Act', durationSec: 60, ...o });
const ids = (tracks: DraftTrack[]) => tracks.map(x => x.id).join('');

test('every edit is one undo step, and a new edit forgets the redo', () => {
  const a = [t('a'), t('b'), t('c')];
  let s = commit(EMPTY_DECK, a);
  s = commit(s, moveTrack(s.tracks, 0, 2));
  assert.equal(ids(s.tracks), 'bca');
  s = commit(s, removeAt(s.tracks, [1]));
  assert.equal(ids(s.tracks), 'ba');

  s = undo(s);
  assert.equal(ids(s.tracks), 'bca');
  s = undo(s);
  assert.equal(s.tracks, a, 'an undo restores the same objects, so row identity survives it');
  s = redo(s);
  assert.equal(ids(s.tracks), 'bca');
  s = commit(s, [...s.tracks, t('d')]);
  assert.equal(s.future.length, 0);
  assert.equal(redo(s), s);
  assert.equal(undo(EMPTY_DECK), EMPTY_DECK);
});

test('an edit that changes nothing is not an undo step', () => {
  const a = [t('a'), t('b')];
  const s = commit(EMPTY_DECK, a);
  for (const same of [
    moveTrack(a, 0, 0), moveTrack(a, 0, 9), moveTrack(a, -1, 0),
    removeAt(a, []), removeAt(a, [7]),
    dedupe(a),
    applyOrder(a, [0, 1]),
    sortDeck(a, 'artist'),
  ]) {
    assert.equal(same, a);
    assert.equal(commit(s, same), s);
  }
});

test('the history is bounded', () => {
  let s = EMPTY_DECK;
  for (let i = 0; i < 80; i++) s = commit(s, [t(`x${i}`)]);
  assert.equal(s.past.length, 50);
});

test('duplicates are found by track id, and removing them keeps the first', () => {
  const deck = [t('a'), t('b'), t('a'), t('c'), t('b')];
  assert.deepEqual([...duplicateIds(deck)].sort(), ['a', 'b']);
  assert.equal(ids(dedupe(deck)), 'abc');
  assert.equal(dedupe(deck)[0], deck[0]);
});

test('an order from the controller is applied only when it is a permutation of this deck', () => {
  const deck = [t('a'), t('b'), t('c')];
  assert.equal(ids(applyOrder(deck, [2, 0, 1])), 'cab');
  // The deck moved under the read, or the answer is wrong: change nothing.
  for (const bad of [[0, 1], [0, 1, 1], [0, 1, 3], [0, 1, 2.5], [-1, 0, 1], []]) {
    assert.equal(applyOrder(deck, bad), deck, JSON.stringify(bad));
  }
});

test('a sort is ascending and stable, with unmeasured tracks last in their own order', () => {
  const deck = [
    t('a', { bpm: 128, energy: 'high', year: 2001, artist: 'Zed' }),
    t('b', { bpm: null, energy: null, year: null, artist: '' }),
    t('c', { bpm: 96, energy: 'low', year: 1975, artist: 'abba' }),
    t('d', { bpm: 128, energy: 'medium', year: 2001, artist: 'Mid' }),
    t('e', { bpm: 0, energy: 'loud', year: 0, artist: ' ' }),
  ];
  assert.equal(ids(sortDeck(deck, 'bpm')), 'cadbe');
  assert.equal(ids(sortDeck(deck, 'energy')), 'cdabe');
  assert.equal(ids(sortDeck(deck, 'year')), 'cadbe');
  assert.equal(ids(sortDeck(deck, 'artist')), 'cdabe');
  assert.equal(ids(sortDeck([t('a', { durationSec: 300 }), t('b', { durationSec: 0 }), t('c', { durationSec: 90 })], 'duration')), 'cab');
});

test('a shuffle is a permutation', () => {
  const deck = [t('a'), t('b'), t('c'), t('d')];
  let n = 0;
  const shuffled = sortDeck(deck, 'shuffle', () => [0.1, 0.9, 0.5][n++ % 3]!);
  assert.deepEqual(shuffled.map(x => x.id).sort(), ['a', 'b', 'c', 'd']);
  assert.notEqual(shuffled, deck);
});

test('a deck is the same deck while its name and its order are', () => {
  const deck = [t('a'), t('b')];
  assert.equal(deckSignature(' Set ', deck), deckSignature('Set', [t('a', { title: 'other' }), t('b')]));
  assert.notEqual(deckSignature('Set', deck), deckSignature('Set', [t('b'), t('a')]));
  assert.notEqual(deckSignature('Set', deck), deckSignature('Set 2', deck));
  assert.notEqual(deckSignature('Set', deck), deckSignature('Set', [...deck, t('a')]));
});

test('what the deck says about itself', () => {
  const deck = [t('a', { durationSec: 200, bpm: 120 }), t('b', { durationSec: 0 }), t('c', { durationSec: 100, bpm: 125 })];
  assert.deepEqual(startTimes(deck), [0, 200, 200]);
  assert.equal(meanBpm(deck), 123);
  assert.equal(meanBpm([t('a')]), null);
  assert.deepEqual(flowStats([]), { scored: 0, mean: null, rough: 0 });
  assert.deepEqual(flowStats([null, null]), { scored: 0, mean: null, rough: 0 });
  assert.deepEqual(
    flowStats([{ fit: 5, why: '' }, null, { fit: 2, why: '' }, { fit: 4, why: '' }, { fit: 1, why: '' }]),
    { scored: 4, mean: 3, rough: 2 },
  );
});

test('the tracklist is text someone can paste', () => {
  const text = tracklistText('  Late Drive ', [
    t('a', { title: 'One', artist: 'Act', durationSec: 245 }),
    t('b', { title: 'Two', artist: '', durationSec: 60 }),
  ]);
  assert.equal(text, 'Late Drive\n\n01. Act — One  [0:00]\n02. Two  [4:05]');
  assert.ok(tracklistText('', []).startsWith('Untitled set'));
});
