// The chart instruments are tui's sparkline and chart, tinted by row. The
// promises are the ones every instrument keeps (inside its rect, never blank
// at rest, never an error in a tiny pane), plus the tint: a loud spectrum is
// hot at its top, and a loud trace is hot far from the centre.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChart, createTestApp, type Frame, type Rect } from 'tui';
import { drawScopeTrace, drawSpectrum } from './scopeView';
import { hot } from './term/palette';
import { STILL_SIGNAL, createSignal, type Signal } from './term/signal';
import { TTY_THEME } from './term/tuiScreen';

const RECT: Rect = { x: 5, y: 3, columns: 70, rows: 9 };

function loud(): Signal {
  const sig = { ...STILL_SIGNAL, active: true, bands: new Float32Array(48).fill(0.95), peaks: new Float32Array(48).fill(1) };
  const wave = new Float32Array(192);
  for (let i = 0; i < wave.length; i++) wave[i] = Math.sin((i / wave.length) * Math.PI * 6);
  return { ...sig, wave };
}

function draw(fn: (f: Frame) => void, columns = 80, rows = 15) {
  const app = createTestApp({ view: fn, theme: TTY_THEME, columns, rows });
  app.settle();
  return app;
}

const drawers: [string, (f: Frame, r: Rect, s: Signal) => void][] = [
  ['spectrum', (f, r, s) => drawSpectrum(f, r, s)],
  ['scope', (() => { const chart = createChart(); return (f: Frame, r: Rect, s: Signal) => drawScopeTrace(f, r, s, chart); })()],
];

test('each chart stays inside its rect', () => {
  for (const [name, fn] of drawers) {
    const app = draw(f => fn(f, RECT, loud()));
    let inside = 0;
    app.screen().forEach((line, y) => {
      [...line].forEach((ch, x) => {
        if (ch === ' ') return;
        const within = x >= RECT.x && x < RECT.x + RECT.columns && y >= RECT.y && y < RECT.y + RECT.rows;
        assert.ok(within, `${name} drew at ${x},${y}`);
        inside++;
      });
    });
    assert.ok(inside > 20, `${name} drew almost nothing`);
  }
});

test('silence still shows a resting chart', () => {
  for (const [name, fn] of drawers) {
    const app = draw(f => fn(f, { x: 0, y: 0, columns: 60, rows: 6 }, createSignal()));
    assert.ok(app.screen().some(l => l.trim()), `${name} is blank at rest`);
  }
});

test('a pane too small to hold a chart is not an error', () => {
  for (const [, fn] of drawers) {
    for (const [columns, rows] of [[0, 0], [1, 1], [3, 1], [1, 4]] as const) {
      draw(f => fn(f, { x: 0, y: 0, columns, rows }, STILL_SIGNAL));
    }
  }
});

test('a loud spectrum runs hot at its top', () => {
  const app = draw(f => drawSpectrum(f, RECT, loud()));
  // The top bar row, first bar column past the dB axis.
  assert.equal(app.cell(RECT.x + 4, RECT.y).fg, hot(0.9));
});

test('the spectrum leaves a gap between bars once there is room', () => {
  const app = draw(f => drawSpectrum(f, RECT, loud()));
  const row = app.screen()[RECT.y + RECT.rows - 2]!;
  assert.equal(row[RECT.x + 4 + 2], ' ');
});

test('a loud trace runs hot far from the centre', () => {
  const chart = createChart();
  const app = draw(f => drawScopeTrace(f, RECT, loud(), chart));
  const hotCells = app.screen().flatMap((line, y) =>
    [...line].map((ch, x) => (ch >= '⠀' && ch <= '⣿' && app.cell(x, y).fg === hot(0.95) ? y : -1)).filter(y => y >= 0));
  assert.ok(hotCells.length > 0);
  assert.ok(hotCells.every(y => y === RECT.y || y === RECT.y + RECT.rows - 1 || Math.abs(y - (RECT.y + RECT.rows / 2)) > 2));
});
