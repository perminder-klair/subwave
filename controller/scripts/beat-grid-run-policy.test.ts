// When a normal library run ends by measuring for DJ Hot Mix, what it takes and
// in which order (music/beat-grid-run-policy.ts).
// Run: npm test -- beat-grid-run-policy
import assert from 'node:assert/strict';
import test from 'node:test';
import { gridJobButton, gridRunDecision, olderLine, planGridRun, runScopeLine, waitingLine, type GridRunItem } from '../src/music/beat-grid-run-policy.js';

const hot = [{ hotMix: { enabled: true } }];
const item = (id: string, subject = 'file 1'): GridRunItem => ({ id, kind: 'grid', subject });
const ids = (p: { items: GridRunItem[] }) => p.items.map((i) => i.id);

test('only a saved show with Hot Mix on and grids switched on measures; a run without Hot Mix says nothing', () => {
  assert.deepEqual(gridRunDecision({ shows: hot, audio: { wholeTrackBeatGrids: true } }), { run: true });
  for (const shows of [undefined, [], [{}], [{ hotMix: { enabled: false } }]]) {
    assert.deepEqual(gridRunDecision({ shows, audio: { wholeTrackBeatGrids: true } }), { run: false });
  }
  assert.deepEqual(gridRunDecision(null), { run: false });
  const off = gridRunDecision({ shows: hot, audio: {} });
  assert.ok(!off.run && /beat grids are off/.test(off.why!));
  const paused = gridRunDecision({ shows: hot, audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: true } });
  assert.ok(!paused.run && /paused/.test(paused.why!));
});

test('the new tracks are taken as they were added, under the limit', () => {
  const due = ['d', 'b', 'a'].map((id) => item(id));
  assert.deepEqual(ids(planGridRun(due, new Map())), ['d', 'b', 'a']);
  const limited = planGridRun(due, new Map(), 2);
  assert.deepEqual([ids(limited), limited.later], [['d', 'b'], 1]);
});

test('a track that failed three times on the same file is left out; a replaced file starts again', () => {
  const failures = new Map([
    ['a', { subject: 'file 1', attempts: 3 }], ['b', { subject: 'file 1', attempts: 2 }], ['c', { subject: 'file 0', attempts: 3 }],
  ]);
  const p = planGridRun(['a', 'b', 'c'].map((id) => item(id)), failures);
  assert.deepEqual([ids(p), p.givenUp], [['b', 'c'], 1]);
});

test('the run says how many new tracks it takes, and how many older ones it leaves to which button', () => {
  const p = planGridRun(Array.from({ length: 1202 }, (_, i) => item(`t${i}`)), new Map(), 1002);
  assert.match(runScopeLine(p), /: 1,002 new tracks, 200 more on later runs\. One track at a time; Stop keeps what is done/);
  assert.match(runScopeLine(planGridRun([item('a')], new Map())), /: 1 new track\. /);
  const button = gridJobButton({});
  assert.equal(olderLine(12_000, button), '12,000 older tracks have no beat grid, so Hot Mix cannot pick them. ' +
    'Library runs measure only new tracks: use “Prepare beat grids” on the Library page to measure them');
  assert.match(olderLine(1, button), /^1 older track has no beat grid, so Hot Mix cannot pick it\./);
  assert.equal(waitingLine('paused', 0), 'Nothing measured for Hot Mix: paused');
  assert.match(waitingLine('paused', 3), /paused\. 3 new tracks wait for a later run$/);
});

test('with New Style Stem Beats or Blends on, the button is the one on the Stems page', () => {
  const stems = { stemsEnabled: true, stemsStyle: 'new-style', newStyleStemBlends: true };
  assert.match(gridJobButton({ transitions: stems }), /“Prepare transition data” on the Stems page/);
  for (const off of [{ stemsEnabled: false }, { stemsStyle: 'legacy' }, { newStyleStemBlends: false }]) {
    assert.match(gridJobButton({ transitions: { ...stems, ...off } }), /“Prepare beat grids” on the Library page/);
  }
});
