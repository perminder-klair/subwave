// The TTY's console face, drawn with tui (vercel-labs/tui) into one grid of
// cells: the status line, the panes, the key bar, the request prompt and
// the boot screen. Pure: it reads a TtyModel, draws into a tui Frame and
// returns a TtyLayout, so tests compose it headless and read the screen
// back as text.
//
// The view draws; it never acts. Everything a listener can press is
// returned as a Target, a cell rect the skin covers with a real <button>,
// so taps, Tab, screen readers and the station gate's `inert` all work as
// they do on any other skin. The same goes for the request prompt's two
// text fields (`request`), which are real <input>s laid over the cells
// left blank for them, and the theme switcher's slot (`theme`). Rects the
// skin paints a picture into (the cover, the scope, focus mode's scene) are
// left blank here and returned too.
//
// Colours are palette.ts ramps (term/tuiScreen.ts says why that works).
//
// What moves is tui's too, kept between frames in a TtyMotion: a new title
// prints in on a linear transition stepped by character, and the progress
// and volume meters glide on springs. A calm face (lite mode, reduced
// motion) puts each one at its target at once.

import {
  ScrollArea, createChart, createSpring, createTransition, drawBox, drawMeter, inset, linear, setCell, split, text, truncate,
  widthOf, wrap, type Chart, type Frame, type Rect, type Spring, type StyleInput, type Transition,
} from 'tui';
import { isChart, type InstrumentId } from './instruments';
import { drawScopeTrace, drawSpectrum } from './scopeView';
import { QUADS, type BannerMask } from './term/banner';
import { clamp } from './term/noise';
import type { Signal } from './term/signal';
import { ACCENT, PAPER, hot, ink, mute } from './term/palette';
import { DEFAULT_INK } from './term/tuiScreen';

export type TargetId =
  | 'boot' | 'focus' | 'tune' | 'mute' | 'like' | 'request' | 'scope' | 'log' | 'scene-prev' | 'scene-next'
  | 'vol-down' | 'vol-up' | 'cover' | 'req-close';

export interface Target {
  id: TargetId;
  rect: Rect;
  /** The accessible name. */
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  /** The tooltip, where the label alone doesn't say what the key does. */
  title?: string;
}

export type ScrollId = 'booth' | 'history';

export interface ScrollRegion {
  id: ScrollId;
  rect: Rect;
  total: number;
  rows: number;
  /** Where the view rests when the listener hasn't scrolled: a log's end, or
   *  a list's start. */
  rest: 'end' | 'start';
}

export interface TtyLayout {
  targets: Target[];
  scrolls: ScrollRegion[];
  /** Where the theme switcher sits. */
  theme: Rect | null;
  cover: Rect | null;
  scope: Rect | null;
  /** The volume meter's cells, which the skin lays a slider over. */
  volume: Rect | null;
  scene: Rect | null;
  /** The request prompt's fields, while it's open and asking. */
  request: { text: Rect; name: Rect } | null;
}

export interface BoothRow {
  time: string;
  text: string;
  kind: 'voice' | 'dj' | 'system' | string;
  speaker: string;
  carried?: boolean;
  boundary?: boolean;
}

export interface TtyModel {
  /** Seconds, the painter's clock. */
  t: number;
  /** Lite mode or reduced motion: everything drawn at rest. */
  calm: boolean;
  /** A cell's width over its height, to keep the cover square. */
  aspect: number;
  /** The tallest half-block banner of `text` within the bounds, or null. */
  banner: (text: string, maxCols: number, maxRows: number) => BannerMask | null;

  station: string;
  show: string | null;
  dj: string;
  /** Weather · clock, already joined. */
  context: string;
  offline: boolean;
  tunedIn: boolean;
  playing: boolean;
  /** "on air", "tuning", "standby", "off air". */
  status: string;
  /** The tune-in screen covers everything. */
  boot: boolean;
  focus: boolean;

  track: {
    title: string | null;
    artist: string | null;
    /** "Album · 2023". */
    album: string;
    facts: string[];
    moods: string[];
    elapsed: string;
    duration: string;
    ratio: number | null;
  };
  booth: BoothRow[];
  upNext: { title: string; artist: string | null; requestedBy: string | null } | null;
  history: { time: string; title: string; artist: string | null }[];
  logDeep: boolean;

  instrument: InstrumentId;
  /** What the chart instruments draw. */
  signal: Signal;
  /** Whether the cover pane is drawn at all: it waits for stored prefs. */
  coverShown: boolean;
  coverAvailable: boolean;
  rawCover: boolean;
  scene: { file: string; hint: string };

  keys: {
    tuneLabel: string;
    tunePressed: boolean;
    tuneDisabled: boolean;
    tuneName: string;
    muted: boolean;
    like: { available: boolean; liked: boolean; count: number; pending: boolean };
    /** 0–1. */
    volume: number;
    listeners: number | null;
    /** "sig 42ms · good", or null. */
    signal: string | null;
  };
  /** `closed`: the ack is the station's "requests are closed" line, which
   *  wraps rather than being cut, since it is all the box says. */
  request: { open: boolean; prompt: string; ack: string | null; sending: boolean; closed: boolean };
  /** A scroll region's first row, or null for its resting place. */
  scroll: Record<ScrollId, number | null>;
  hover: TargetId | null;
}

/* ── styles ─────────────────────────────────────────────────────────── */

const S = {
  ink: { fg: DEFAULT_INK },
  bold: { fg: DEFAULT_INK, bold: true },
  soft: { fg: ink(0.8) },
  muted: { fg: mute(0.85) },
  faint: { fg: mute(0.5) },
  accent: { fg: ACCENT },
  accentBold: { fg: ACCENT, bold: true },
  line: { fg: ink(0.3) },
  frame: { fg: DEFAULT_INK },
} satisfies Record<string, StyleInput>;

/** The scope pane's height inside now playing: its box and four rows. */
const SCOPE_ROWS = 6;
/** A stacked now-playing pane's natural height. */
const NOW_PLAYING_ROWS = 20;
const PRINT_STEP = 0.014;
const PRINT_CAP = 0.45;
const BLINK = 1.1;

/** At most `w` cells of `s`, with an ellipsis when cut. */
const fit = (s: string, w: number): string => (w <= 0 ? '' : widthOf(s) <= w ? s : truncate(s, w, '…'));

/** The artist line starts printing this long after the title. */
const ARTIST_DELAY = 0.12;
/** A meter jumps rather than glides when its target falls further than
 *  this: a new track's progress starts again at zero, it doesn't rewind. */
const METER_JUMP = 0.05;

/** What the face keeps between frames: tui's motion, and the scope's chart. */
export interface TtyMotion {
  chart: Chart;
  /** The title the transitions were started for; null before the first. */
  printing: string | null;
  title: Transition;
  artist: Transition;
  progress: Spring;
  volume: Spring;
}

export function createTtyMotion(): TtyMotion {
  return {
    chart: createChart(),
    printing: null,
    title: createTransition(1),
    artist: createTransition(1),
    progress: createSpring(0, { stiffness: 120, damping: 24 }),
    volume: createSpring(0, { stiffness: 260, damping: 30 }),
  };
}

/** How long a line of `chars` characters takes to print, seconds. */
const printSeconds = (chars: number): number => Math.min(Math.max(chars, 1) * PRINT_STEP, PRINT_CAP);

/** Restarts the print-in for a new title. The first title after mount is
 *  just there (the boot screen already animated), and so is every one on a
 *  calm face. */
function printIn(f: Frame, m: TtyModel, mo: TtyMotion, title: string, artist: string): void {
  if (mo.printing === title) return;
  const first = mo.printing === null;
  mo.printing = title;
  if (first || m.calm) {
    mo.title = createTransition(1);
    mo.artist = createTransition(1);
    return;
  }
  const t = printSeconds(title.length);
  mo.title = createTransition(0, { duration: t * 1000, easing: linear });
  mo.title.to(1);
  // A transition has no delay, so the artist line's holds at 0 for it.
  const a = printSeconds(artist.length);
  const total = ARTIST_DELAY + a;
  mo.artist = createTransition(0, { duration: total * 1000, easing: p => clamp((p * total - ARTIST_DELAY) / a) });
  mo.artist.to(1);
  f.animate();
}

/** A meter's spring, sent to `target` (or put there: calm, or a fall). */
function glide(f: Frame, m: TtyModel, spring: Spring, target: number): number {
  if (m.calm || target < spring.value - METER_JUMP) spring.set(target);
  else if (spring.target !== target) spring.to(target);
  return clamp(spring.update(f));
}

const blinkOn = (m: TtyModel): boolean => m.calm || m.t % BLINK < BLINK * 0.55;

/** A run of styled text; returns the column after it. */
type Span = [string, StyleInput];
function spans(f: Frame, x: number, y: number, parts: Span[], right: number): number {
  for (const [s, st] of parts) {
    if (x >= right) break;
    x = text(f, x, y, fit(s, right - x), st);
  }
  return x;
}

/** A ruled window with its title set into the top border; returns its
 *  inside. `right` items sit in the border's right end, when they fit, and
 *  `placed` is told the column each one starts at, so a target over one is
 *  laid from where it was drawn. */
function pane(
  f: Frame, r: Rect, title: string, hint: string | null, right: Span[] = [],
  placed?: (starts: number[]) => void,
): Rect {
  drawBox(f.cells, r, { border: 'single', style: f.styles.style(S.line) });
  let x = r.x + 2;
  const end = r.x + r.columns - 2;
  x = text(f, x, r.y, ' ', S.ink);
  x = text(f, x, r.y, fit(title.toUpperCase(), end - x), S.bold);
  if (hint && x + 3 < end) {
    x = text(f, x, r.y, ' ', S.ink);
    x = text(f, x, r.y, fit(hint, end - x - 1), S.muted);
  }
  text(f, x, r.y, ' ', S.ink);
  const rightW = right.reduce((n, [s]) => n + widthOf(s), 0);
  if (rightW && r.x + r.columns - 3 - rightW > x + 1) {
    const rx = r.x + r.columns - 3 - rightW;
    text(f, rx - 1, r.y, ' ', S.ink);
    spans(f, rx, r.y, right, rx + rightW);
    text(f, rx + rightW, r.y, ' ', S.ink);
    const starts: number[] = [];
    let at = rx;
    for (const [str] of right) { starts.push(at); at += widthOf(str); }
    placed?.(starts);
  }
  return inset(r, 1);
}

/** The hover/press style of a bracketed text control. */
const textKey = (m: TtyModel, id: TargetId, on = false): StyleInput =>
  on ? S.accentBold : m.hover === id ? S.ink : S.muted;

/* ── the key bar ─────────────────────────────────────────────────────── */

interface FnKey {
  id: TargetId;
  k: string;
  label: string;
  name?: string;
  pressed?: boolean;
  disabled?: boolean;
}

const fnWidth = (key: FnKey): number => widthOf(key.k) + 1 + widthOf(key.label) + 2;

/** One htop-style key: the key, then its action on a filled label. */
function drawFnKey(f: Frame, m: TtyModel, x: number, y: number, key: FnKey, out: Target[]): number {
  const start = x;
  x = text(f, x, y, key.k, S.bold) + 1;
  const hovered = m.hover === key.id && !key.disabled;
  const paper = key.pressed || hovered ? DEFAULT_INK : ACCENT;
  x = text(f, x, y, ` ${key.label.toUpperCase()} `, { fg: PAPER, bg: paper });
  out.push({
    id: key.id, rect: { x: start, y, columns: x - start, rows: 1 },
    label: key.name ?? key.label, pressed: key.pressed, disabled: key.disabled,
  });
  return x;
}

function keyBarItems(m: TtyModel, cols: number): FnKey[] {
  const k = m.keys;
  const items: FnKey[] = [
    { id: 'tune', k: '␣', label: k.tuneLabel, name: k.tuneName, pressed: k.tunePressed, disabled: k.tuneDisabled },
    { id: 'mute', k: 'M', label: k.muted ? 'muted' : 'mute', name: k.muted ? 'Unmute' : 'Mute', pressed: k.muted },
  ];
  if (k.like.available) {
    items.push({
      id: 'like', k: '♥', label: `${k.like.liked ? 'liked' : 'like'}${k.like.count > 0 ? ` ${k.like.count}` : ''}`,
      name: k.like.liked ? 'Liked' : 'Like this track', pressed: k.like.liked, disabled: k.like.pending || k.like.liked,
    });
  }
  items.push({ id: 'request', k: 'R', label: 'request', name: 'Request a song' });
  if (m.focus) {
    items.push({ id: 'scene-next', k: '[]', label: 'scene', name: 'Next scene' });
  } else {
    items.push({ id: 'scope', k: 'V', label: 'scope', name: 'Next scope' });
    if (cols >= 70) {
      items.push({
        id: 'log', k: 'L', label: m.logDeep ? 'short log' : 'full log',
        name: m.logDeep ? 'Short log' : 'Full log', pressed: m.logDeep,
      });
    }
  }
  items.push({ id: 'focus', k: 'F', label: 'focus', name: 'Focus mode', pressed: m.focus });
  return items;
}

/** The volume readout: ↑↓ − vol ████░░░░ 50 +. */
const VOL_CELLS = 8;
const volWidth = (): number => '↑↓ − VOL '.length + VOL_CELLS + ' 100 +'.length;

function drawVolume(f: Frame, m: TtyModel, mo: TtyMotion, x: number, y: number, layout: TtyLayout): void {
  const out = layout.targets;
  x = text(f, x, y, '↑↓', S.bold) + 1;
  out.push({ id: 'vol-down', rect: { x, y, columns: 1, rows: 1 }, label: 'Volume down' });
  x = text(f, x, y, '−', textKey(m, 'vol-down')) + 1;
  x = text(f, x, y, 'VOL ', S.muted);
  layout.volume = { x, y, columns: VOL_CELLS, rows: 1 };
  drawMeter(f, layout.volume, glide(f, m, mo.volume, m.keys.volume), { style: S.ink, track: S.faint });
  x += VOL_CELLS;
  const pct = Math.round(m.keys.volume * 100);
  x = text(f, x, y, ` ${String(pct).padStart(3)} `, S.ink);
  out.push({ id: 'vol-up', rect: { x, y, columns: 1, rows: 1 }, label: 'Volume up' });
  text(f, x, y, '+', textKey(m, 'vol-up'));
}

/** Lays out the key bar's rows inside `r` (its width) and draws them from
 *  its top; returns the rows used. With `measure`, draws nothing. */
function keyBar(f: Frame, m: TtyModel, mo: TtyMotion, r: Rect, layout: TtyLayout, measure = false): number {
  const items = keyBarItems(m, r.columns);
  const gap = 2;
  const right: Span[] = [];
  if (m.keys.signal && m.tunedIn && r.columns >= 110) right.push([m.keys.signal.toUpperCase(), S.muted]);
  if (m.keys.listeners != null && r.columns >= 70) right.push([`${m.keys.listeners} LISTENING`, S.muted]);
  const rightW = right.reduce((n, [s]) => n + widthOf(s) + 3, 0) + volWidth();

  let row = 0;
  let x = r.x;
  const placed: [FnKey, number, number][] = [];
  for (const item of items) {
    const w = fnWidth(item);
    if (x > r.x && x + w > r.x + r.columns) { row++; x = r.x; }
    placed.push([item, x, row]);
    x += w + gap;
  }
  let rightRow = row;
  if (x - gap + 3 + rightW > r.x + r.columns) rightRow = row + 1;
  const rows = rightRow + 1;
  if (measure) return rows;

  for (const [item, ix, iy] of placed) drawFnKey(f, m, ix, r.y + iy, item, layout.targets);
  let rx = Math.max(r.x, r.x + r.columns - rightW);
  const ry = r.y + rightRow;
  for (const [s, st] of right) rx = text(f, rx, ry, s, st) + 3;
  drawVolume(f, m, mo, rx, ry, layout);
  return rows;
}

/* ── the request prompt ─────────────────────────────────────────────── */

const REQ_CLOSE = '[ESC] CLOSE';
/** The narrowest a wrapped closed line may be beside the prompt before it
 *  takes rows of its own under it. */
const ACK_MIN_COLS = 24;

/** Where the request prompt's answer goes: one cut line beside the prompt,
 *  or, for a closed line, wrapped beside it, or on rows of its own under it
 *  when beside it would be too narrow. `inner` is the box's inside. */
function ackPlacement(m: TtyModel, inner: Rect): { x: number; y: number; lines: string[] } | null {
  const ack = m.request.ack;
  if (!ack) return null;
  const promptW = widthOf(fit(`${m.request.prompt} `, inner.columns));
  const besideW = inner.columns - promptW - REQ_CLOSE.length - 2;
  if (!m.request.closed) return { x: inner.x + promptW, y: inner.y, lines: [fit(ack, besideW)] };
  if (besideW >= ACK_MIN_COLS) {
    const lines = wrap(ack, besideW);
    if (lines.length <= 2) return { x: inner.x + promptW, y: inner.y, lines };
  }
  return { x: inner.x, y: inner.y + 1, lines: wrap(ack, Math.max(1, inner.columns)) };
}

/** The request box's height at `columns`: two rows inside, more for a closed
 *  line that wraps past them. */
function requestRows(m: TtyModel, columns: number): number {
  const inner = inset({ x: 0, y: 0, columns, rows: 4 }, [1, 2]);
  const ack = ackPlacement(m, inner);
  const used = ack ? ack.y - inner.y + ack.lines.length : 2;
  return Math.max(2, used) + 2;
}

function requestPrompt(f: Frame, m: TtyModel, r: Rect, out: Target[]): TtyLayout['request'] {
  drawBox(f.cells, r, { border: 'single', style: f.styles.style(S.accent) });
  const inner = inset(r, [1, 2]);
  const end = inner.x + inner.columns;
  const y = inner.y;
  const x = text(f, inner.x, y, fit(`${m.request.prompt} `, inner.columns), S.accentBold);
  const ack = ackPlacement(m, inner);
  if (ack) {
    const cx = end - REQ_CLOSE.length;
    ack.lines.forEach((line, i) => {
      if (ack.y + i < inner.y + inner.rows) text(f, ack.x, ack.y + i, line, S.ink);
    });
    text(f, cx, y, REQ_CLOSE, textKey(m, 'req-close'));
    out.push({ id: 'req-close', rect: { x: cx, y, columns: REQ_CLOSE.length, rows: 1 }, label: 'Close' });
    return null;
  }
  const status = m.request.sending ? 'sending…' : blinkOn(m) ? '▊' : ' ';
  const sw = widthOf('sending…');
  text(f, end - sw, y, status, m.request.sending ? S.accent : S.muted);
  const from = '  --from ';
  const nx = text(f, inner.x, y + 1, from, S.muted);
  return {
    text: { x, y, columns: Math.max(1, end - sw - 1 - x), rows: 1 },
    name: { x: nx, y: y + 1, columns: Math.max(1, end - nx), rows: 1 },
  };
}

/* ── the boot screen ─────────────────────────────────────────────────── */

const BOOT_AT = [0.05, 0.3, 0.6, 0.9, 1.2, 1.45, 1.8];

/** Seconds until the boot screen next changes, once its lines are up and only
 *  the cursor blinks; 0 while anything else may move. */
export function bootRest(m: Pick<TtyModel, 'boot' | 't'>): number {
  if (!m.boot || m.t < BOOT_AT[BOOT_AT.length - 1]!) return 0;
  const phase = m.t % BLINK;
  return (phase < BLINK * 0.55 ? BLINK * 0.55 : BLINK) - phase;
}

function bootScreen(f: Frame, m: TtyModel, out: Target[]): void {
  const r = f.rect;
  const x = r.columns >= 80 ? 6 : 2;
  let y = r.rows >= 24 ? 3 : 1;
  const shown = (i: number) => m.calm || m.t >= BOOT_AT[i]!;
  const title = m.station.toUpperCase();
  const mask = m.banner(title, Math.min(r.columns - x - 3, 96), r.rows >= 24 ? 6 : 3);
  if (shown(0)) {
    if (mask) drawMask(f, mask, x, y, 1, mute(0.35));
    else text(f, x, y, fit(title, r.columns - x), S.bold);
  }
  y += (mask ? mask.rows + 1 : 1) + 1;
  const name = m.station.toLowerCase();
  const lines: Span[] = [
    [`${name} tty — broadcast console`, S.ink],
    ['▸ resolving station ............ ok', S.muted],
    ['▸ icecast mount /stream.mp3 .... ok', S.muted],
    ['▸ dj session ................... live', S.muted],
    ['▸ audio pipeline ............... locked', S.muted],
    ['audio locked — press any key to tune in ', S.bold],
  ];
  lines.forEach(([s, st], i) => {
    if (!shown(i + 1) || y + i * 2 >= r.rows) return;
    const end = text(f, x, y + i * 2, fit(s, r.columns - x), st);
    if (i === lines.length - 1 && blinkOn(m)) text(f, end, y + i * 2, '▊', S.ink);
  });
  out.push({ id: 'boot', rect: r, label: 'Tune in' });
}

/** A half-block banner, top half ink and bottom half hot, cut to `reveal`
 *  of its columns, with a shadow one cell down and right. */
function drawMask(f: Frame, mask: BannerMask, x: number, y: number, reveal: number, shadow?: number): void {
  const cols = Math.ceil(mask.cols * reveal);
  const top = f.styles.style({ fg: DEFAULT_INK, bold: true });
  const low = f.styles.style({ fg: hot(0.78) });
  const shade = shadow === undefined ? 0 : f.styles.style({ fg: shadow });
  if (shadow !== undefined) {
    for (let r = 0; r < mask.rows; r++) {
      for (let c = 0; c < cols; c++) if (mask.cells[r * mask.cols + c]) setCell(f.cells, x + c + 1, y + r + 1, 0x2591, shade);
    }
  }
  for (let r = 0; r < mask.rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = mask.cells[r * mask.cols + c]!;
      if (v) setCell(f.cells, x + c, y + r, QUADS.codePointAt(v)!, r < mask.rows / 2 ? top : low);
    }
  }
}

/* ── panes ──────────────────────────────────────────────────────────── */

function statusLine(f: Frame, m: TtyModel, r: Rect, out: Target[]): Rect {
  drawBox(f.cells, r, { border: 'single', style: f.styles.style(S.frame) });
  const y = r.y + 1;
  let end = r.x + r.columns - 2;
  // Right to left: the theme switcher's slot, the focus toggle, the context.
  const theme = { x: end - 3, y, columns: 3, rows: 1 };
  end -= 3 + 2;
  // ASCII, not ▢/▣: those aren't in most mono faces, and a fallback face's
  // wider glyph is clipped to its cell.
  const toggle = m.focus ? '[*] FOCUS' : '[ ] FOCUS';
  const tx = end - toggle.length;
  text(f, tx, y, toggle, textKey(m, 'focus', m.focus));
  out.push({
    id: 'focus', rect: { x: tx, y, columns: toggle.length, rows: 1 }, label: 'Focus mode', pressed: m.focus,
    title: m.focus ? 'Back to the panes (F)' : 'Focus — the window becomes a scene (F)',
  });
  end = tx - 3;
  if (m.context && r.columns >= 90) {
    const ctx = fit(m.context.toUpperCase(), Math.min(Math.round(r.columns * 0.4), end - r.x - 30));
    if (ctx) {
      end -= widthOf(ctx);
      text(f, end, y, ctx, S.muted);
      end -= 3;
    }
  }
  spans(f, r.x + 2, y, [
    ['● ', m.offline ? S.muted : S.accent],
    [m.station.toUpperCase(), S.bold],
    [m.show ? ` ▸ ${m.show.toUpperCase()}` : '', S.ink],
    [` — WITH ${m.dj.toUpperCase()}`, S.accent],
  ], end);
  return theme;
}

/** Splits a line into tokens a facts row wraps on. */
function factRows(m: TtyModel, w: number): Span[][] {
  const tokens: Span[][] = [
    ...m.track.facts.map((fact): Span[] => [['[', S.muted], [fact.toUpperCase(), S.ink], [']', S.muted]]),
    ...m.track.moods.map((mood): Span[] => [[`#${mood.replace(/\s+/g, '-').toUpperCase()}`, S.accent]]),
  ];
  const rows: Span[][] = [];
  let row: Span[] = [];
  let used = 0;
  for (const tok of tokens) {
    const tw = tok.reduce((n, [s]) => n + widthOf(s), 0);
    if (used && used + 2 + tw > w) { rows.push(row); row = []; used = 0; }
    if (used) { row.push(['  ', S.ink]); used += 2; }
    row.push(...tok);
    used += tw;
  }
  if (row.length) rows.push(row);
  return rows;
}

function nowPlaying(f: Frame, m: TtyModel, mo: TtyMotion, r: Rect, layout: TtyLayout, out: Target[]): void {
  const inner = pane(f, r, 'now playing', m.status);
  const body = inset(inner, [1, 2]);
  if (body.columns < 8 || body.rows < 1) return;
  // The scope's rows are set aside first, so a long title or a tall cover
  // can't push it out of the pane; the text and the cover share the rest.
  const scoped = body.rows >= SCOPE_ROWS + 1 + 4;
  const bottom = body.y + body.rows - (scoped ? SCOPE_ROWS + 1 : 0);

  // The cover, top-right, when there's room beside the text: its box and
  // its label fit above the scope.
  let textW = body.columns;
  let coverBottom = body.y;
  const wide = Math.max(16, Math.min(26, Math.round(body.columns * 0.3)));
  const ch = Math.min(Math.round(wide * m.aspect), bottom - body.y - 3);
  if (m.coverShown && body.columns >= 64 && ch >= 5) {
    const cw = Math.min(wide, Math.round(ch / m.aspect));
    const box = { x: body.x + body.columns - cw - 2, y: body.y, columns: cw + 2, rows: ch + 2 };
    drawBox(f.cells, box, { border: 'single', style: f.styles.style(S.line) });
    layout.cover = inset(box, 1);
    const label = m.coverAvailable ? (m.rawCover ? 'cover.raw ⇄ txt' : 'cover.txt ⇄ raw') : 'cover.txt';
    const lx = box.x + Math.floor((box.columns - label.length) / 2);
    text(f, lx, box.y + box.rows, label, m.coverAvailable ? textKey(m, 'cover') : S.muted);
    if (m.coverAvailable) {
      out.push({
        id: 'cover', rect: { x: lx, y: box.y + box.rows, columns: label.length, rows: 1 },
        label: m.rawCover ? 'Show the cover as text' : 'Show the cover image', pressed: m.rawCover,
      });
    }
    textW = body.columns - box.columns - 3;
    coverBottom = box.y + box.rows + 1;
  }

  let y = body.y;
  if (m.offline) {
    text(f, body.x, y, fit('— OFF AIR —', textW), S.muted);
    y += 2;
  } else {
    const title = (m.track.title ?? 'scanning…').toUpperCase();
    const byline = (m.track.artist ?? '').toUpperCase() + (m.track.album ? ` — ${m.track.album.toUpperCase()}` : '');
    printIn(f, m, mo, title, byline);
    const reveal = clamp(mo.title.update(f));
    // The banner only when the lines under it still fit: a gap, the byline,
    // up to two rows of facts, a gap and the progress line.
    const facts = Math.min(2, factRows(m, textW).length);
    const under = 1 + (m.track.artist ? 1 : 0) + facts + 2;
    const room = bottom - y - under;
    const mask = room >= 4 ? m.banner(title, textW, Math.max(3, Math.min(5, Math.floor(room / 2)))) : null;
    if (mask && mask.rows + 1 <= room) {
      drawMask(f, mask, body.x, y, reveal, mute(0.35));
      y += mask.rows + 1;
    } else {
      const lines = wrap(title, textW).slice(0, 2);
      let left = Math.ceil(title.length * reveal);
      for (const line of lines) {
        if (y >= bottom) break;
        text(f, body.x, y++, line.slice(0, Math.max(0, left)), S.bold);
        left -= line.length + 1;
      }
    }
    y++;
    if (m.track.artist && y < bottom) {
      const line = byline;
      const show = Math.ceil(line.length * clamp(mo.artist.update(f)));
      const artist = m.track.artist.toUpperCase().slice(0, show);
      const rest = line.slice(artist.length, show);
      spans(f, body.x, y++, [[artist, S.ink], [rest, S.muted]], body.x + textW);
    }
    for (const row of factRows(m, textW).slice(0, 2)) {
      if (y >= bottom) break;
      spans(f, body.x, y++, row, body.x + textW);
    }
    y++;
    if (y < bottom) {
      if (m.track.ratio != null) {
        const x = text(f, body.x, y, `${m.track.elapsed} `, S.ink);
        const mw = Math.max(4, Math.min(32, textW - (x - body.x) - m.track.duration.length - 1));
        drawMeter(f, { x, y, columns: mw, rows: 1 }, glide(f, m, mo.progress, m.track.ratio), { style: S.accent, track: S.faint });
        text(f, x + mw + 1, y, m.track.duration, S.ink);
      } else {
        spans(f, body.x, y, [[`${m.track.elapsed} `, S.ink], ['▸ live — duration unknown', S.muted]], body.x + textW);
      }
      y++;
    }
  }

  // The scope, across the pane's foot.
  const top = Math.max(y, coverBottom) + 1;
  const rows = body.y + body.rows - top;
  if (scoped && rows >= 4) {
    const box = { x: body.x, y: top, columns: body.columns, rows };
    const next = '[V] NEXT';
    const inside = pane(f, box, `scope · ${m.instrument}`, m.playing ? null : 'idle', [[next, textKey(m, 'scope')]], ([x]) => {
      out.push({ id: 'scope', rect: { x: x!, y: box.y, columns: next.length, rows: 1 }, label: 'Next scope' });
    });
    layout.scope = { x: inside.x + 1, y: inside.y, columns: Math.max(1, inside.columns - 2), rows: inside.rows };
    if (m.instrument === 'spectrum') drawSpectrum(f, layout.scope, m.signal);
    else if (isChart(m.instrument)) drawScopeTrace(f, layout.scope, m.signal, mo.chart);
  }
}

/** Styled rows of the booth log, wrapped to `w`. */
function boothRows(m: TtyModel, w: number): Span[][] {
  const out: Span[][] = [];
  m.booth.forEach((line, n) => {
    if (n > 0) out.push([]);
    if (line.boundary) {
      out.push([[fit(`──── ${line.text} ────`, w), S.muted]]);
      return;
    }
    const dim = line.carried;
    const parts: Span[] = [[`${line.time} `, S.muted]];
    if (line.kind === 'voice') {
      parts.push([`${line.speaker.toUpperCase()} ●`, dim ? S.muted : S.accentBold], [` “${line.text}”`, dim ? S.muted : S.ink]);
    } else {
      parts.push([`${line.kind === 'dj' ? 'dj' : 'sys'} ▸ ${line.text}`, S.muted]);
    }
    out.push(...wrapSpans(parts, w));
  });
  return out;
}

/** Word-wraps styled text: the plain string through tui's `wrap`, then
 *  each wrapped line's characters given back their styles. */
function wrapSpans(parts: Span[], w: number): Span[][] {
  const plain = parts.map(([s]) => s).join('');
  const styleAt: StyleInput[] = [];
  for (const [s, st] of parts) for (let i = 0; i < s.length; i++) styleAt.push(st);
  const rows: Span[][] = [];
  let cursor = 0;
  for (const line of wrap(plain, w)) {
    const at = plain.indexOf(line, cursor);
    const start = at < 0 ? cursor : at;
    const row: Span[] = [];
    for (let i = 0; i < line.length; i++) {
      const st = styleAt[start + i] ?? S.ink;
      const last = row[row.length - 1];
      if (last && last[1] === st) last[0] += line[i];
      else row.push([line[i]!, st]);
    }
    rows.push(row);
    cursor = start + line.length;
  }
  return rows;
}

/** A scrolling list in `r`: tui's ScrollArea draws the bar, `rows` the
 *  lines. */
function scrolled(
  f: Frame, m: TtyModel, id: ScrollId, r: Rect, rows: Span[][], rest: 'end' | 'start', layout: TtyLayout,
): void {
  const most = Math.max(0, rows.length - r.rows);
  const want = m.scroll[id];
  const offset = Math.max(0, Math.min(most, want ?? (rest === 'end' ? most : 0)));
  ScrollArea.Root(f, { id, total: rows.length, offset }, root =>
    ScrollArea.Viewport(root, r, part => {
      const from = part.api.offset();
      for (let i = 0; i < part.rect.rows && from + i < rows.length; i++) {
        spans(f, part.rect.x, part.rect.y + i, rows[from + i]!, part.rect.x + part.rect.columns);
      }
    }),
  );
  layout.scrolls.push({ id, rect: r, total: rows.length, rows: r.rows, rest });
}

function booth(f: Frame, m: TtyModel, r: Rect, layout: TtyLayout): void {
  const inner = pane(f, r, 'booth', 'tail -f');
  const body = inset(inner, [1, 2]);
  if (body.rows < 2) return;
  const log = { ...body, rows: body.rows - 1 };
  if (m.booth.length === 0) {
    text(f, body.x, body.y, fit('▸ waiting for the booth…', body.columns), S.muted);
  } else {
    scrolled(f, m, 'booth', log, boothRows(m, body.columns - 2), 'end', layout);
  }
  if (blinkOn(m)) text(f, body.x, body.y + body.rows - 1, '▊', S.muted);
}

function upNext(f: Frame, m: TtyModel, r: Rect): void {
  const inner = pane(f, r, 'up next', 'queue');
  const body = inset(inner, [1, 2]);
  if (body.rows < 1) return;
  const end = body.x + body.columns;
  if (!m.upNext) {
    text(f, body.x, body.y, fit('queue empty — the DJ decides at the wire', body.columns), S.muted);
    return;
  }
  spans(f, body.x, body.y, [
    [m.upNext.title.toUpperCase(), S.bold],
    [m.upNext.artist ? ` — ${m.upNext.artist}` : '', S.muted],
  ], end);
  if (body.rows > 1) {
    const who = m.upNext.requestedBy ? ` · wire request — ${m.upNext.requestedBy}` : '';
    text(f, body.x, body.y + 1, fit(`queued${who}`, body.columns), S.muted);
  }
}

function lastPlayed(f: Frame, m: TtyModel, r: Rect, layout: TtyLayout): void {
  const inner = pane(f, r, 'last', m.logDeep ? 'history | head -40' : 'history | head');
  const body = inset(inner, [1, 2]);
  if (body.rows < 1) return;
  if (m.history.length === 0) {
    text(f, body.x, body.y, fit('nothing yet this session', body.columns), S.muted);
    return;
  }
  const rows = m.history.map((h): Span[] => [
    [`${h.time} `, S.muted],
    [h.title.toUpperCase(), S.ink],
    [h.artist ? ` — ${h.artist.toUpperCase()}` : '', S.muted],
  ]);
  scrolled(f, m, 'history', body, rows, 'start', layout);
}

/* ── the screen ──────────────────────────────────────────────────────── */

export function drawTty(f: Frame, m: TtyModel, mo: TtyMotion): TtyLayout {
  const layout: TtyLayout = { targets: [], scrolls: [], theme: null, cover: null, scope: null, volume: null, scene: null, request: null };
  const out = layout.targets;
  const r = f.rect;
  if (r.columns < 20 || r.rows < 8) return layout;

  if (m.boot) {
    bootScreen(f, m, out);
    return layout;
  }

  layout.theme = statusLine(f, m, { x: r.x, y: r.y, columns: r.columns, rows: 3 }, out);

  // The foot: the request prompt, or the key bar under a rule.
  let footRows: number;
  if (m.request.open) {
    footRows = requestRows(m, r.columns);
  } else {
    footRows = keyBar(f, m, mo, { x: r.x, y: 0, columns: r.columns, rows: 0 }, layout, true) + 1;
  }
  const footY = r.y + r.rows - footRows;
  const main: Rect = { x: r.x, y: r.y + 4, columns: r.columns, rows: Math.max(0, footY - 1 - (r.y + 4)) };

  if (m.focus) {
    const right: Span[] = [['[', textKey(m, 'scene-prev')], [' scene ', S.muted], [']', textKey(m, 'scene-next')]];
    const inner = pane(f, main, m.scene.file, m.scene.hint, right, ([prev, , next]) => {
      out.push({ id: 'scene-prev', rect: { x: prev!, y: main.y, columns: 1, rows: 1 }, label: 'Previous scene' });
      out.push({ id: 'scene-next', rect: { x: next!, y: main.y, columns: 1, rows: 1 }, label: 'Next scene' });
    });
    layout.scene = inner;
  } else if (main.rows >= 6) {
    const narrow = r.columns < 70;
    const [upper, lower] = narrow
      ? split(main, 'rows', [-1, Math.min(5, Math.floor(main.rows / 3))], 1)
      : split(main, 'rows', [-1, Math.max(6, Math.min(10, Math.floor(main.rows / 3)))], 1);
    if (r.columns >= 120) {
      const [np, bt] = split(upper!, 'columns', [-1, 46], 2);
      nowPlaying(f, m, mo, np!, layout, out);
      booth(f, m, bt!, layout);
    } else {
      // Stacked, now playing takes what it needs (its lines and a scope of
      // about seven rows) and the booth gets the rest.
      const npRows = Math.max(6, Math.min(NOW_PLAYING_ROWS, upper!.rows - 5));
      const [np, bt] = split(upper!, 'rows', [npRows, -1], 1);
      nowPlaying(f, m, mo, np!, layout, out);
      if (bt && bt.rows >= 4) booth(f, m, bt, layout);
    }
    if (narrow) {
      upNext(f, m, lower!);
    } else {
      const [un, lp] = split(lower!, 'columns', [-1, -1], 2);
      upNext(f, m, un!);
      lastPlayed(f, m, lp!, layout);
    }
  }

  if (m.request.open) {
    layout.request = requestPrompt(f, m, { x: r.x, y: footY, columns: r.columns, rows: footRows }, out);
  } else {
    for (let x = r.x; x < r.x + r.columns; x++) setCell(f.cells, x, footY, 0x2500, f.styles.style(S.line));
    keyBar(f, m, mo, { x: r.x, y: footY + 1, columns: r.columns, rows: footRows - 1 }, layout);
  }
  return layout;
}
