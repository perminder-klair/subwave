// The Dash's wording of the station mode (dash/mode.ts). The controller decides
// what each mode does; these pin that the Dash says Assist runs as Manual and
// never invents a change record the station did not send.
import assert from 'node:assert/strict';
import test from 'node:test';
import { modeChangedBy, modeNote, modeOptions } from './mode';

test('the three modes, in order', () => {
  assert.deepEqual(modeOptions(null).map(o => o.id), ['auto', 'assist', 'manual']);
});

test('Assist is called missing only while the station says it is', () => {
  const assist = (assistAvailable: boolean) =>
    modeOptions({ mode: 'auto', runsAs: 'auto', assistAvailable }).find(o => o.id === 'assist')?.title;
  assert.match(assist(false) ?? '', /runs as Manual/);
  assert.equal(assist(true), undefined);
});

test('Assist says it runs as Manual', () => {
  const note = modeNote({ mode: 'assist', runsAs: 'manual', assistAvailable: false });
  assert.match(note, /runs as Manual/);
  assert.doesNotMatch(modeNote({ mode: 'manual', runsAs: 'manual', assistAvailable: false }), /Assist/);
  assert.match(modeNote({ mode: 'auto', runsAs: 'auto', assistAvailable: false }), /picks, links and talks/);
});

test('no change record, no attribution', () => {
  assert.equal(modeChangedBy({ mode: 'auto', runsAs: 'auto', assistAvailable: false }), null);
  assert.equal(modeChangedBy({ mode: 'manual', runsAs: 'manual', assistAvailable: false, changedAt: '2026-12-02T21:06:00Z', reason: 'operator', via: 'web-admin' }), 'set from the web admin');
  assert.equal(modeChangedBy({ mode: 'auto', runsAs: 'auto', assistAvailable: false, changedAt: '2026-12-02T21:06:00Z', reason: 'auto-return' }), 'went back by itself');
});
