// The console face's screen: a tui (vercel-labs/tui) app composed headless
// and handed to the one painter as a Grid.
//
// tui is a terminal library: `runApp` takes stdin and stdout over and reads
// `process`. What runs in the browser is `createTestApp`, its own headless
// screen "for tests and agents": it composes a frame of cells and writes no
// escape sequence. Nothing on that path reads a Node global, and the one
// Node import tui's entry pulls in (`node:fs`, for raw mode) is aliased to
// an empty module for the browser in next.config.js. The skin never sends it
// keys: the page's shortcuts stay with useKeyboardShortcuts and the station
// gate (web/CLAUDE.md), and the DOM laid over the grid takes every tap.
//
// Colours cross as palette.ts indices. Its table is exactly 256 entries, so
// a view styles a cell `{ fg: ink(0.6) }` and that number is what tui
// stores; the terminal's default ink and paper become the theme's own. tui's
// attribute bits and colour encoding are internal, so the test pins the
// conversion against `createTestApp().cell()`, its public reading of a cell.

import { createTestApp, defaultTheme, type Frame, type Theme } from 'tui';
import { Grid, SPACE, WIDE_TAIL } from './grid';
import { ACCENT, BOLD_BIT, PAPER, cube, ink, mute } from './palette';

/* tui's attribute bits (cells/style.js), as `cell()` reads them back. */
const BOLD = 1;
const DIM = 2;
const INVERSE = 16;
/** A colour given as #rrggbb carries this bit above its 24 bits. */
const RGB = 0x1000000;
/** A style id at or past this keeps two colours in the id itself
 *  (`styles.rgb`); the face never draws with one. */
const PACKED = 0x80000000;
/** A cell holding a multi-code-point cluster keeps its index under this. */
const CLUSTER = 0x80000000;

/** The ink of a cell tui left at the terminal's default. */
export const DEFAULT_INK = ink(1);

/** The roles tui's own components draw with, in the theme's ramps. */
export const TTY_THEME: Theme = {
  ...defaultTheme,
  primary: { fg: ACCENT, bold: true },
  success: { fg: ACCENT },
  destructive: { fg: ACCENT, bold: true },
  muted: { fg: mute(0.7) },
  highlight: { fg: PAPER, bg: DEFAULT_INK },
  selected: { fg: ACCENT },
  code: { fg: ink(0.8) },
  link: { fg: ACCENT, underline: true },
  heading: { fg: DEFAULT_INK, bold: true },
  border: { fg: ink(0.45) },
  match: { fg: ACCENT, bold: true },
};

/** A tui colour as a palette index, or -1 for the default. */
function paletteOf(raw: number): number {
  if (raw < 0) return -1;
  if (raw >= RGB) return cube((raw >> 16) & 0xff, (raw >> 8) & 0xff, raw & 0xff);
  return raw;
}

/** Copies a tui frame's cells onto `g`, which must be its size. */
export function cellsToGrid(frame: Frame, g: Grid): void {
  const { cells, styles } = frame;
  const n = Math.min(g.chars.length, cells.chars.length);
  for (let i = 0; i < n; i++) {
    let cp = cells.chars[i]!;
    if (cells.widths[i] === 0) cp = WIDE_TAIL;
    else if (cp >= CLUSTER) cp = cells.clusters[cp - CLUSTER]?.codePointAt(0) ?? SPACE;
    else if (cp === 0) cp = SPACE;

    const id = cells.styles[i]! >>> 0;
    let fg = -1;
    let bg = -1;
    let attrs = 0;
    if (id < PACKED) {
      fg = paletteOf(styles.foregrounds[id] ?? -1);
      bg = paletteOf(styles.backgrounds[id] ?? -1);
      attrs = styles.attributes[id] ?? 0;
    }
    if (attrs & INVERSE) {
      const was = fg;
      fg = bg < 0 ? PAPER : bg;
      bg = was < 0 ? DEFAULT_INK : was;
    }
    if (fg < 0) fg = attrs & DIM ? mute(1) : DEFAULT_INK;
    g.chars[i] = cp;
    g.ink[i] = attrs & BOLD ? fg | BOLD_BIT : fg;
    g.paper[i] = bg < 0 ? 0 : bg + 1;
  }
}

export interface TuiScreen {
  /** Draws `view` at `cols` × `rows` and time `t` (seconds) into `g`. */
  draw(g: Grid, t: number): void;
}

export function createTuiScreen(view: (frame: Frame) => void): TuiScreen {
  let app: ReturnType<typeof createTestApp> | null = null;
  let clock = 0;
  return {
    draw(g, t) {
      if (!app) {
        // `fps` only tells the test app to compose on every `advance`.
        app = createTestApp({ view, theme: TTY_THEME, columns: g.cols, rows: g.rows, fps: 60 });
        clock = 0;
      } else if (app.frame.cells.columns !== g.cols || app.frame.cells.rows !== g.rows) {
        app.resize(g.cols, g.rows);
      }
      const ms = Math.max(0, t * 1000 - clock);
      clock += ms;
      app.frame.redraw();
      app.advance(ms);
      cellsToGrid(app.frame, g);
    },
  };
}
