// The playlist builder's flow reads (music/playlist-flow.ts): the seam between
// each pair of neighbours in a deck, and the order "Arrange for flow" answers.
// Pins that a seam is the station's own mix score for the pair as it airs, with
// no threshold of its own, and that an arrangement is a permutation that keeps
// what the operator chose.
//
// Run: npm test -- playlist-flow

import assert from 'node:assert/strict';
import test from 'node:test';

const mix = await import('../src/music/mix.js');
const { fitOf } = await import('../src/music/mix-fit.js');
const { arcOf, arcTarget, arrangeForFlow, seamsOf } = await import('../src/music/playlist-flow.js');
type FlowTrack = import('../src/music/playlist-flow.js').FlowTrack;

const t = (id: string, bpm: number | null, key: string | null, o: Partial<FlowTrack> = {}): FlowTrack =>
  ({ id, analysis: { bpm, key }, ...o });

test('a seam is the pick paths\' own score for the pair, in mix-fit\'s words', () => {
  const deck = [t('a', 122, '8A'), t('b', 122, '8A'), t('c', 124, '9A'), t('d', 134, '3B')];
  const seams = seamsOf(deck);
  assert.equal(seams.length, 3, 'one seam per pair of neighbours');
  assert.deepEqual(seams[0], { fit: 5, why: 'same tempo · same key' });
  assert.deepEqual(seams[1], { fit: 4, why: '+2 BPM · 8A to 9A' });
  for (let i = 0; i + 1 < deck.length; i++) {
    assert.equal(seams[i]!.fit, fitOf(mix.mixCompat(deck[i]!.analysis, deck[i + 1]!.analysis)), `pair ${i}`);
  }
});

test('a pair is scored as it airs: out of the key one track ends in, into the key the next opens in', () => {
  const out = { bpm: 122, key: '8A', keyEnd: '9A' };
  const into = { bpm: 122, key: '3B', keyStart: '9A' };
  assert.deepEqual(seamsOf([{ id: 'a', analysis: out }, { id: 'b', analysis: into }]), [{ fit: 5, why: 'same tempo · same key' }]);
  assert.equal(seamsOf([{ id: 'a', analysis: { bpm: 122, key: '8A' } }, { id: 'b', analysis: { bpm: 122, key: '3B' } }])[0]!.fit, 2);
});

test('a pair with an unmeasured side has no seam, never a guessed one', () => {
  assert.deepEqual(seamsOf([t('a', null, '8A'), t('b', 122, '8A')]), [null]);
  assert.deepEqual(seamsOf([t('a', 122, '8A'), t('b', 122, null)]), [null]);
  assert.deepEqual(seamsOf([t('a', 122, 'Am'), t('b', 122, '8A')]), [null], 'a note name is not a Camelot code');
  assert.deepEqual(seamsOf([t('a', 122, '8A')]), []);
  assert.deepEqual(seamsOf([]), []);
});

test('an arrangement is a permutation of the deck, duplicates included', () => {
  const deck = [t('a', 120, '8A'), t('b', 90, '2B'), t('a', 120, '8A'), t('c', 126, '9A'), t('d', null, null)];
  for (const arc of ['flat', 'build', 'peak-then-cool', 'wind-down'] as const) {
    const order = arrangeForFlow(deck, arc);
    assert.deepEqual([...order].sort((x, y) => x - y), [0, 1, 2, 3, 4], arc);
  }
});

test('a flat arc keeps the opener and walks to whatever mixes best next', () => {
  // A tempo ladder, scrambled: each step is locked to the one before it.
  const deck = [t('120', 120, '8A'), t('129', 129, '8A'), t('123', 123, '8A'), t('132', 132, '8A'), t('126', 126, '8A')];
  const order = arrangeForFlow(deck, 'flat');
  assert.deepEqual(order.map(i => deck[i]!.id), ['120', '123', '126', '129', '132']);
  const before = seamsOf(deck).filter(s => s && s.fit >= 4).length;
  const after = seamsOf(order.map(i => deck[i]!)).filter(s => s && s.fit >= 4).length;
  assert.ok(after > before, `more tight seams after (${before} -> ${after})`);
});

test('a tie keeps the operator\'s own order', () => {
  const deck = [t('a', 122, '8A'), t('b', 122, '8A'), t('c', 122, '8A'), t('d', 122, '8A')];
  assert.deepEqual(arrangeForFlow(deck, 'flat'), [0, 1, 2, 3]);
});

test('a shaped arc opens on the energy it wants and moves toward its end', () => {
  const e = (id: string, energy: string) => t(id, 122, '8A', { energy });
  const deck = [e('h1', 'high'), e('l1', 'low'), e('m1', 'medium'), e('h2', 'high'), e('l2', 'low'), e('m2', 'medium')];
  const ids = (arc: Parameters<typeof arrangeForFlow>[1]) => arrangeForFlow(deck, arc).map(i => deck[i]!.energy);
  assert.deepEqual(ids('build'), ['low', 'low', 'medium', 'medium', 'high', 'high']);
  assert.deepEqual(ids('wind-down'), ['high', 'high', 'medium', 'medium', 'low', 'low']);
  const peak = ids('peak-then-cool');
  assert.equal(peak[0], 'low', 'opens low');
  assert.ok(peak.indexOf('high') > 0 && peak.lastIndexOf('high') < peak.length - 1, 'the highs sit inside the set');
});

test('the same artist twice running loses to an equal seam by someone else', () => {
  const deck = [
    t('a1', 122, '8A', { artist: 'Act' }),
    t('a2', 122, '8A', { artist: 'act ' }),
    t('b1', 122, '8A', { artist: 'Other' }),
  ];
  assert.deepEqual(arrangeForFlow(deck, 'flat'), [0, 2, 1]);
});

test('a deck too short to have a choice is left alone', () => {
  assert.deepEqual(arrangeForFlow([], 'build'), []);
  assert.deepEqual(arrangeForFlow([t('a', 1, '1A', { energy: 'high' }), t('b', 1, '1A', { energy: 'low' })], 'build'), [0, 1]);
});

test('an unknown arc reads as flat, and only the shaped arcs want an energy', () => {
  assert.equal(arcOf('sideways'), 'flat');
  assert.equal(arcOf(undefined), 'flat');
  assert.equal(arcOf('build'), 'build');
  assert.equal(arcTarget('flat', 0.5), null);
  assert.equal(arcTarget('build', 0), 0);
  assert.equal(arcTarget('build', 1), 1);
  assert.equal(arcTarget('wind-down', 0), 1);
  assert.equal(arcTarget('peak-then-cool', 0.6), 1);
  assert.ok(Math.abs(arcTarget('peak-then-cool', 1)! - 0.35) < 1e-9);
});
