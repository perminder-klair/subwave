// The Dash's seam card (dash/seam.ts). The controller decides every seam; these
// pin which sides the card offers an ask on and how it words the answer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { askBody, askSides, currentChoice, dropLines, lapsedText, seamLabel, sideChoices } from './seam';
import type { SeamItem, SeamRead } from '../../../lib/schemas.generated';

const item = (extra: Partial<SeamItem> = {}): SeamItem => ({
  id: 't1', title: 'Song', artist: 'Band', sent: false, armed: null, mixDrops: [],
  seamIn: { label: null, source: 'armed' }, ...extra,
});
const read = (upcoming: SeamItem[], extra: Partial<SeamRead> = {}): SeamRead => ({
  asOf: 0, switchedOff: [], current: null, upcoming, markers: {}, ...extra,
});

test('asks ahead: only rows marked takesAsk, and a taken-back row only on its entry', () => {
  const r = read([item({ sent: true }), item({ takesAsk: true }), item({ takesAsk: true, takesAskSide: 'entry' })], { asksAhead: true });
  assert.deepEqual([0, 1, 2].map(i => askSides(r, i)), [[], ['entry', 'exit'], ['entry']]);
});

test('an older station takes an ask on the first unsent row alone', () => {
  const r = read([item(), item()]);
  assert.deepEqual(askSides(r, 0), ['entry', 'exit']);
  assert.deepEqual(askSides(r, 1), []);
  assert.deepEqual(askSides(read([item({ sent: true })]), 0), []);
});

test('a side offers the DJ\'s, plain, then its gestures less the switched-off ones', () => {
  assert.deepEqual(sideChoices('entry', ['chop']), ['dj', 'normal', 'sweep', 'blend', 'dissolve']);
  assert.deepEqual(sideChoices('exit', []), ['dj', 'normal', 'washout', 'loop']);
});

test('the DJ\'s clears the operator ask; a gesture is sent with its side', () => {
  assert.deepEqual(askBody('t1', 'exit', 'dj'), { expectId: 't1', side: 'exit', effect: null });
  assert.deepEqual(askBody('t1', 'entry', 'sweep'), { expectId: 't1', side: 'entry', effect: 'sweep' });
  assert.equal(currentChoice(item({ operatorAsk: { entry: 'blend' } }), 'entry'), 'blend');
  assert.equal(currentChoice(item({ operatorAsk: { entry: 'blend' } }), 'exit'), 'dj');
});

test('the words: label, drops and a lapse', () => {
  assert.equal(seamLabel(item()), 'Not armed yet');
  assert.equal(seamLabel(item({ seamIn: { label: 'Washout + Sweep', source: 'armed' } })), 'Washout + Sweep');
  assert.deepEqual(dropLines(item({ mixDrops: [{ effect: 'sweep', reason: 'pair-fit', label: 'Pair did not suit it' }] })), ['Sweep: Pair did not suit it']);
  assert.match(lapsedText(item({ operatorAskLapsed: { side: 'entry', effect: 'chop', reason: 'predecessor-changed', pressedAfter: null } })) ?? '', /Chop lapsed.*comes back/);
  assert.equal(lapsedText(item()), null);
});

// ─── The splice tape ────────────────────────────────────────────────────────
import { countdownText, jointAskedBy, jointAsks, jointCrossSec, jointShape, onAirProgress, tempoText } from './seam';

const armedNone = { sweep: false, blend: false, dissolve: false, chop: false, washout: false, loop: false };

test('a join is inked from what the drain armed on its two sides', () => {
  const from = item({ sent: true, armed: { ...armedNone, washout: true } });
  const to = item({ sent: true, armed: { ...armedNone, sweep: true } });
  assert.deepEqual(jointShape(from, to), { exit: 'washout', entry: 'sweep', inked: true });
  assert.deepEqual(jointShape(null, item({ sent: true, armed: armedNone })), { exit: 'plain', entry: 'plain', inked: true });
});

test('a show change takes the exit gesture down, and a stem seam is its own entry', () => {
  const from = item({ sent: true, armed: { ...armedNone, loop: true }, showFade: true });
  const to = item({ sent: true, armed: { ...armedNone, blend: true }, stemSeam: true });
  assert.deepEqual(jointShape(from, to), { exit: 'plain', entry: 'stem', inked: true });
});

test('before the drain a join is a proposal: only what the operator asked', () => {
  const from = item({ sent: true, armed: { ...armedNone, washout: true }, operatorAsk: { exit: 'loop' } });
  const to = item({ operatorAsk: { entry: 'normal' } });
  assert.deepEqual(jointShape(from, to), { exit: 'loop', entry: 'plain', inked: false });
  assert.deepEqual(jointShape(item(), item()), { exit: 'plain', entry: 'plain', inked: false });
});

test('a join gathers the exit of the row before it and the entry of the row after', () => {
  const r = read([item({ sent: true }), item({ takesAsk: true }), item({ takesAsk: true, takesAskSide: 'entry' })], { asksAhead: true });
  assert.deepEqual(jointAsks(r, 0), []);
  assert.deepEqual(jointAsks(r, 1), [{ index: 1, side: 'entry' }]);
  assert.deepEqual(jointAsks(r, 2), [{ index: 1, side: 'exit' }, { index: 2, side: 'entry' }]);
  // Out of the last row: its exit, unless it takes an entry ask alone.
  assert.deepEqual(jointAsks(r, 3), []);
  assert.deepEqual(jointAsks(read([item({ takesAsk: true })], { asksAhead: true }), 1), [{ index: 0, side: 'exit' }]);
});

test('who decided a join reads the exit before it and the entry after it', () => {
  assert.equal(jointAskedBy({ askedBy: { exit: 'dj', entry: 'operator' } }, { askedBy: { entry: 'operator', exit: 'dj' } }), 'out: DJ · in: you');
  assert.equal(jointAskedBy(null, { askedBy: { entry: 'dj' } }), 'in: DJ');
  assert.equal(jointAskedBy({}, {}), '');
});

test('the cross is the outgoing track\'s own, else the station\'s', () => {
  assert.equal(jointCrossSec({ crossfadeSec: 6 }, { crossSec: 2.5 }), 2.5);
  assert.equal(jointCrossSec({ crossfadeSec: 6 }, {}), 6);
  assert.equal(jointCrossSec({}, null), null);
});

test('tempo, progress and countdown say nothing they do not know', () => {
  assert.equal(tempoText({ bpm: 123.6 }, { bpm: 126 }), '124 → 126 BPM');
  assert.equal(tempoText({ bpm: 120 }, { bpm: 120.2 }), '120 BPM');
  assert.equal(tempoText(null, { bpm: 98 }), '98 BPM');
  assert.equal(tempoText({}, {}), '');
  assert.equal(onAirProgress({ startedAt: 1000, durationSec: 200 }, 101_000), 0.5);
  assert.equal(onAirProgress({ startedAt: 1000, heardAt: 51_000, durationSec: 200 }, 101_000), 0.25);
  assert.equal(onAirProgress({ startedAt: 1000, durationSec: 10 }, 999_000), 1);
  assert.equal(onAirProgress({ durationSec: 200 }, 5), null);
  assert.equal(onAirProgress(null, 5), null);
  assert.equal(countdownText(162_000, 60_000), '1:42');
  assert.equal(countdownText(60_000, 60_000), null);
  assert.equal(countdownText(undefined, 60_000), null);
});

test('a rendered arrival names its clip from the track before it, never from stemSeam alone', async () => {
  const { stemArrival } = await import('./seam');
  assert.equal(stemArrival(undefined, true), null);
  assert.equal(stemArrival(true, undefined), 'Stem Blend');
  assert.equal(stemArrival(true, true), 'Stem Beats');
});
