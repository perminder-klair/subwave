import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HybridBpmRow, HybridSummary } from './HybridBpmResults';

test('Hybrid suggestions provide playback and flag the pulse direction, with one decision each', () => {
  const controls = {
    snap: { id: null, time: 0, duration: 0, status: null, volume: 1, muted: false },
    player: null, linkFor: () => async () => { throw new Error('unexpected playback'); },
  };
  for (const [disposition, basic, label] of [
    ['increase', 105, 'Increase candidate'], ['largeIncrease', 50, 'More than double, check by ear'], ['aboveCeiling', 129.2, 'Review above 180 BPM'], ['nearDouble', 60, 'Check double time'], ['decrease', 150, 'Check lower tempo'],
  ] as const) {
    const row = { id: 'test', title: 'Song', artist: 'Artist', basic, proposed: disposition === 'aboveCeiling' ? 194.25 : 120, disposition };
    const html = renderToStaticMarkup(createElement(HybridBpmRow, { row, controls, onDecide: () => {} }));
    assert.match(html, /aria-label="Play Song"/);
    assert.equal(html.match(/<button/g)?.length, 2);
    assert.ok(html.includes(`aria-label="Accept ${row.proposed} BPM for Song"`));
    const saved = renderToStaticMarkup(createElement(HybridBpmRow, { row, controls, saved: true, onDecide: () => {} }));
    assert.ok(saved.includes(`${basic} → ${row.proposed} BPM · Saved`));
    assert.match(saved, /aria-label="Undo BPM for Song"/);
    assert.doesNotMatch(saved, /Accept/);
    assert.ok(html.includes(`${basic} → ${row.proposed} BPM · ${label}`));
  }
});

test('Hybrid counts are separated from applied changes and include deferrals', () => {
  const html = renderToStaticMarkup(createElement(HybridSummary, { counts: {
    increase: 100, nearDouble: 20, decrease: 90, agreement: 0, weak: 0, unsupported: 33, deferred: 2, cached: 0,
  } }));
  assert.match(html, /Hybrid preview only · Increases 100 · Near double time 20 · Decreases 90/);
  assert.match(html, /Insufficient support 33 · 2 deferred/);
});

test('an opt-in upgrade distinguishes saved increases and suggestions', () => {
  const html = renderToStaticMarkup(createElement(HybridSummary, { counts: {
    applied: 4, largeIncrease: 7, aboveCeiling: 2, outdated: 3, increase: 1, nearDouble: 2, decrease: 3, agreement: 5, weak: 6, unsupported: 0, deferred: 0, cached: 0,
  } }));
  assert.match(html, /4 increases applied · 1 suggested/);
  assert.match(html, /More than double 7 · Above 180 BPM 2/);
  assert.match(html, /3 not checked: update the analyzer/);
  assert.doesNotMatch(html, /preview only/);
});
