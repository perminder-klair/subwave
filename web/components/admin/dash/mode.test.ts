// The Dash's wording of the station mode (dash/mode.ts). The controller decides
// what each mode does; these pin that the Dash says Assist runs as Manual and
// never invents a change record the station did not send.
import assert from 'node:assert/strict';
import test from 'node:test';
import { modeChangedBy, modeNote, modeOptions } from './mode';

const AR = { minutes: 10 };

test('the four modes, in order', () => {
  assert.deepEqual(modeOptions(null).map(o => o.id), ['auto', 'assist', 'manual', 'show-only']);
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

test('Show only names the blocked and allowed surfaces', () => {
  const note = modeNote({ mode: 'show-only', runsAs: 'manual', assistAvailable: false });
  assert.match(note, /jingles and station IDs are off/i);
  assert.match(note, /scheduled speech and TTS continue/i);
  assert.match(note, /listener song requests are closed/i);
});

test('no change record, no attribution', () => {
  assert.equal(modeChangedBy({ mode: 'auto', runsAs: 'auto', assistAvailable: false, autoReturn: AR }), null);
  assert.equal(modeChangedBy({ mode: 'manual', runsAs: 'manual', assistAvailable: false, autoReturn: AR, changedAt: '2026-12-02T21:06:00Z', reason: 'operator', via: 'web-admin' }), 'set from the web admin');
  assert.equal(modeChangedBy({ mode: 'auto', runsAs: 'auto', assistAvailable: false, autoReturn: AR, changedAt: '2026-12-02T21:06:00Z', reason: 'auto-return' }), 'went back by itself');
});

test('outside Auto it says when the station goes back by itself, from the admin read', () => {
  const now = Date.parse('2026-12-02T21:00:00Z');
  const MANUAL = { mode: 'manual', runsAs: 'manual', assistAvailable: false } as const;
  const manual = (autoReturn: { minutes: number; at?: string }) => modeNote(MANUAL, autoReturn, now);
  // A DJ track queued: the rule, not a countdown.
  assert.match(manual({ minutes: 10 }), /nothing of yours queued or playing for 10 min, it goes back to Auto/);
  // The clock runs: counted from the station's deadline, rounded up.
  assert.match(manual({ minutes: 10, at: '2026-12-02T21:05:30Z' }), /Back to Auto in 6 min: queue a track to stay/);
  assert.match(manual({ minutes: 10, at: '2026-12-02T20:59:00Z' }), /Going back to Auto now/);
  // Auto never mentions it; no admin read yet (or an older controller) says nothing.
  assert.doesNotMatch(modeNote({ mode: 'auto', runsAs: 'auto', assistAvailable: false }, AR, now), /back to Auto/i);
  assert.doesNotMatch(modeNote(MANUAL, null, now), /back to Auto/i);
  assert.doesNotMatch(modeNote(MANUAL, undefined, now), /back to Auto/i);
});
