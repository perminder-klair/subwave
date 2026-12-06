// tuiScreen reads tui's cells and styles directly, and the attribute bits and
// colour encoding it decodes are tui's internals. These pin the decoding
// against what tui itself reports through `cell()`, so a tui upgrade that
// moves them fails here instead of on the canvas.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTestApp, text, type Frame } from 'tui';
import { Grid, WIDE_TAIL } from './grid';
import { ACCENT, BOLD_BIT, INK_MASK, PAPER, cube, ink } from './palette';
import { DEFAULT_INK, TTY_THEME, cellsToGrid, createTuiScreen } from './tuiScreen';

function drawn(view: (f: Frame) => void, cols = 12, rows = 2) {
  const app = createTestApp({ view, theme: TTY_THEME, columns: cols, rows });
  app.settle();
  const g = new Grid(cols, rows);
  cellsToGrid(app.frame, g);
  return { app, g };
}

test('a palette index crosses unchanged, bold rides the bold bit', () => {
  const { app, g } = drawn(f => text(f, 0, 0, 'ab', { fg: ink(0.5), bold: true }));
  const cell = app.cell(0, 0);
  assert.equal(cell.fg, ink(0.5));
  assert.equal(cell.bold, true);
  assert.equal(g.ink[0]! & INK_MASK, ink(0.5));
  assert.ok(g.ink[0]! & BOLD_BIT);
  assert.equal(String.fromCodePoint(g.chars[1]!), 'b');
});

test('the default ink is the theme ink and the default paper is none', () => {
  const { g } = drawn(f => text(f, 0, 0, 'x'));
  assert.equal(g.ink[0], DEFAULT_INK);
  assert.equal(g.paper[0], 0);
});

test('a background becomes paper, one above its index', () => {
  const { app, g } = drawn(f => text(f, 0, 0, 'x', { fg: PAPER, bg: ACCENT }));
  assert.equal(app.cell(0, 0).bg, ACCENT);
  assert.equal(g.ink[0], PAPER);
  assert.equal(g.paper[0], ACCENT + 1);
});

test('inverse swaps ink and paper, the defaults included', () => {
  const { app, g } = drawn(f => text(f, 0, 0, 'x', { inverse: true }));
  assert.equal(app.cell(0, 0).inverse, true);
  assert.equal(g.ink[0], PAPER);
  assert.equal(g.paper[0], DEFAULT_INK + 1);
});

test('a #rrggbb colour lands on the nearest cube entry', () => {
  const { app, g } = drawn(f => text(f, 0, 0, 'x', { fg: '#ff0000' }));
  assert.equal(app.cell(0, 0).fg, '#ff0000');
  assert.equal(g.ink[0], cube(255, 0, 0));
});

test('a wide glyph keeps its tail', () => {
  const { g } = drawn(f => text(f, 0, 0, '音a'));
  assert.equal(String.fromCodePoint(g.chars[0]!), '音');
  assert.equal(g.chars[1], WIDE_TAIL);
  assert.equal(String.fromCodePoint(g.chars[2]!), 'a');
});

test('the screen follows the grid size and the clock', () => {
  const times: number[] = [];
  const screen = createTuiScreen(f => {
    times.push(f.time);
    text(f, 0, 0, `${f.rect.columns}x${f.rect.rows}`);
  });
  const a = new Grid(10, 2);
  screen.draw(a, 0);
  screen.draw(a, 0.5);
  assert.equal(times.at(-1), 500);
  const b = new Grid(14, 3);
  screen.draw(b, 1);
  assert.equal(String.fromCodePoint(...b.chars.subarray(0, 4)), '14x3');
});
