import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stemChecks, stemHandoffs, stemVerdict, type HandoffItem, type StemStatusFacts } from '../src/broadcast/stem-status.js';
import { findStemPair, type PairCandidate } from '../src/music/stem-pair-finder.js';

const facts = (over: Partial<StemStatusFacts> = {}): StemStatusFacts => ({
  stemsEnabled: true, style: 'new-style', blends: true, beats: false, legacyBlends: false, pairDrain: true,
  wholeTrackGrids: true, stemCache: false, separator: true, quietOnly: false, djMode: true, ...over,
});
const blocked = (over: Partial<StemStatusFacts>) =>
  stemChecks(facts(over)).filter(c => c.state === 'blocked').map(c => c.id);
const verdict = (over: Partial<StemStatusFacts>) => stemVerdict(stemChecks(facts(over)));

test('each condition that stops every stem transition is named on its own', () => {
  assert.equal(verdict({}), 'ready');
  assert.deepEqual(blocked({ blends: false }), ['mix-chosen']);
  assert.deepEqual(blocked({ pairDrain: false }), ['pair-aware']);
  assert.deepEqual(blocked({ wholeTrackGrids: false }), ['beat-grids']);
  assert.deepEqual(blocked({ quietOnly: true }), ['quiet-only']);
  assert.deepEqual(blocked({ separator: false }), ['separator']);
  assert.deepEqual(blocked({ djMode: false }), ['dj-mode']);
});

test('legacy is judged on its own switch and its cache, never on grids or quiet-only', () => {
  const legacy = { style: 'legacy', blends: false, wholeTrackGrids: false, quietOnly: true } as const;
  assert.deepEqual(blocked({ ...legacy }), ['mix-chosen', 'stem-cache']);
  assert.equal(verdict({ ...legacy, legacyBlends: true, stemCache: true }), 'ready');
});

test('off is off whatever else is wrong, and an unprobed analyzer is not a fault', () => {
  assert.equal(verdict({ stemsEnabled: false, pairDrain: false }), 'off');
  assert.equal(verdict({ separator: null }), 'checking');
  assert.equal(verdict({ separator: null, djMode: false }), 'blocked');
});

const item = (id: string, over: Partial<HandoffItem> = {}): HandoffItem => ({ track: { id, title: id }, ...over });

test('a handoff counts as stems only when the clip was made for that pair', () => {
  const read = stemHandoffs({
    current: item('d', { stemSeam: true, startedAt: 'now' }),
    history: [
      item('c', { stemBlend: { kind: 'stem-beats', incomingTrackId: 'd', beatsPlayback: { style: 'bass-swap' } } }),
      item('b', { stemSeam: true, stemBlend: { incomingTrackId: 'other' } }),
      item('a', { stemBlend: { kind: 'stem-blend', incomingTrackId: 'x' } }),
    ],
    upcoming: [item('e'), item('f')],
  });
  assert.equal(read.looked, 3);
  assert.equal(read.stems, 1);
  assert.deepEqual(read.recent[0], {
    kind: 'stem-beats', style: 'bass-swap', airedAt: 'now',
    outgoing: { id: 'c', title: 'c', artist: null }, incoming: { id: 'd', title: 'd', artist: null },
  });
  assert.equal(read.next, null);
});

test('the next armed handoff is found past the track on air, and an idle station reads as none', () => {
  const read = stemHandoffs({
    current: item('a'), history: [],
    upcoming: [item('b', { stemBlend: { incomingTrackId: 'c', regular: { style: 'drums-late' } } }), item('c', { stemSeam: true })],
  });
  assert.equal(read.looked, 0);
  assert.equal(read.next?.incoming.id, 'c');
  assert.equal(read.next?.style, 'drums-late');
  assert.deepEqual(stemHandoffs({ current: null, history: [], upcoming: [] }), { looked: 0, stems: 0, recent: [], next: null });
});

const track = (id: string, bpm: number, over: Partial<PairCandidate> = {}): PairCandidate =>
  ({ id, title: id, artist: '', bpm, incomingReady: true, outgoingReady: true, ...over });

test('the pair finder believes only the planner, and asks about the nearest tempos', async () => {
  const tracks = [track('out', 120, { incomingReady: false }),
    ...Array.from({ length: 60 }, (_, i) => track(`t${i}`, 121 + i, { outgoingReady: false }))];
  const asked: number[] = [];
  const none = await findStemPair({ tracks, seed: 1, plan: (_o, i) => {
    asked.push(tracks.find(t => t.id === i)!.bpm);
    return { outcome: 'tempo-rejected' };
  } });
  assert.equal(none, null);
  assert.equal(asked.length, 20);
  assert.equal(Math.max(...asked), 140);
  const found = await findStemPair({ tracks, seed: 1, plan: (_o, i) => ({ outcome: i === 't3' ? 'ready' : 'no-cues' }) });
  assert.equal(found?.incoming.id, 't3');
});

test('a named start is kept, a new seed can answer differently, and a track never pairs with itself', async () => {
  const tracks = Array.from({ length: 12 }, (_, i) => track(`t${i}`, 120));
  const plan = (o: string, i: string) => { assert.notEqual(o, i); return { outcome: 'ready' }; };
  const picks = new Set<string>();
  for (let seed = 0; seed < 8; seed++) {
    const found = await findStemPair({ tracks, outgoingId: 't4', seed, plan });
    assert.equal(found?.outgoing.id, 't4');
    picks.add(found!.incoming.id);
  }
  assert.ok(picks.size > 1);
  assert.equal(await findStemPair({ tracks, outgoingId: 'missing', seed: 0, plan }), null);
});
