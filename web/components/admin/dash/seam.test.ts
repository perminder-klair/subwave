// The Dash's seam card (dash/seam.ts). The controller decides every seam; these
// pin which sides the card offers an ask on and how it words the answer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { askBody, askSides, askedByText, currentChoice, dropLines, lapsedText, seamLabel, sideChoices } from './seam';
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

test('the words: label, who asked, drops and a lapse', () => {
  assert.equal(seamLabel(item()), 'Not armed yet');
  assert.equal(seamLabel(item({ seamIn: { label: 'Washout + Sweep', source: 'armed' } })), 'Washout + Sweep');
  assert.equal(askedByText(item({ askedBy: { entry: 'operator', exit: 'dj' } })), 'in: you · out: DJ');
  assert.equal(askedByText(item()), '');
  assert.deepEqual(dropLines(item({ mixDrops: [{ effect: 'sweep', reason: 'pair-fit', label: 'Pair did not suit it' }] })), ['Sweep: Pair did not suit it']);
  assert.match(lapsedText(item({ operatorAskLapsed: { side: 'entry', effect: 'chop', reason: 'predecessor-changed', pressedAfter: null } })) ?? '', /Chop lapsed.*comes back/);
  assert.equal(lapsedText(item()), null);
});
