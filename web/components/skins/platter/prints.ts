// What is printed on Platter's record: its label, which is the sleeve's art, and
// the words along the groove's wall. Both are drawn on 2D canvases the size of
// what the shader samples, and kept no bigger: iOS caps canvas memory.

import { LINE_SPAN, type WallLine } from './groove';

const LABEL_PX = 512;

/** The label: the cover cropped to it, or with no art a plain paper one. */
export function drawLabel(cover: CanvasImageSource & { width: number; height: number } | null, words: { station: string; title: string; artist: string }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = LABEL_PX;
  const c = canvas.getContext('2d');
  if (!c) return canvas;
  if (cover && cover.width > 0 && cover.height > 0) {
    const side = Math.min(cover.width, cover.height);
    c.drawImage(cover, (cover.width - side) / 2, (cover.height - side) / 2, side, side, 0, 0, LABEL_PX, LABEL_PX);
    return canvas;
  }
  // Off-token, as the record is: label paper is the same in every theme.
  c.fillStyle = '#ece5d6';
  c.fillRect(0, 0, LABEL_PX, LABEL_PX);
  c.fillStyle = '#161412';
  c.textAlign = 'center';
  const face = wallFace();
  const fit = (text: string, y: number, size: number, room: number) => {
    c.font = `${size}px ${face}`;
    const wide = c.measureText(text).width;
    if (wide > room) c.font = `${(size * room) / wide}px ${face}`;
    c.fillText(text, LABEL_PX / 2, y);
  };
  fit(words.station.toUpperCase(), 116, 30, 260);
  fit(words.title.toUpperCase(), 200, 74, 400);
  fit(words.artist, 372, 34, 340);
  return canvas;
}

/** The face the record is lettered in: heavy and narrow, because it is read
 *  sideways and at speed. The theme's own display face sets the page. */
function wallFace(): string {
  const anton = getComputedStyle(document.documentElement).getPropertyValue('--font-anton').trim();
  return `${anton ? `${anton}, ` : ''}Impact, "Arial Narrow", sans-serif`;
}

/** One line's strip of wall. Its length is time, LINE_SPAN across. */
export const ROW = { width: 4096, height: 128 } as const;
/** Strips held at once; a line's is its index round this many. */
export const ROWS = 8;
/** How much wider than tall a pixel of the strip lands on the wall. */
const STRETCH = 0.92;

export interface WordPress {
  canvas: HTMLCanvasElement;
  draw(line: WallLine): void;
}

/** One small canvas, printed on again for each line. */
export function wordPress(): WordPress | null {
  const canvas = document.createElement('canvas');
  canvas.width = ROW.width;
  canvas.height = ROW.height;
  const c = canvas.getContext('2d');
  if (!c) return null;
  return {
    canvas,
    draw(line) {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.fillStyle = '#000';
      c.fillRect(0, 0, ROW.width, ROW.height);
      c.fillStyle = '#fff';
      c.textBaseline = 'alphabetic';
      c.font = `98px ${wallFace()}`;
      // Whole words, never letters: a script whose letters join, or stack,
      // comes apart if each is placed by hand.
      const words = line.text.toUpperCase().split(' ').filter(Boolean);
      const widths = words.map(w => c.measureText(w).width * STRETCH);
      const inked = widths.reduce((a, b) => a + b, 0);
      const room = ((line.to - line.from) / LINE_SPAN) * ROW.width - 12;
      const space = 26 * STRETCH;
      const gaps = Math.max(0, words.length - 1);
      const squeeze = Math.min(1, room / (inked + gaps * space));
      // Room to spare goes between the words, up to a point; past that the
      // line simply ends early.
      const gap = gaps ? Math.min(space * 3, (room - inked * squeeze) / gaps) : 0;
      let x = 6;
      words.forEach((word, i) => {
        c.setTransform(STRETCH * squeeze, 0, 0, 1, x, 0);
        c.fillText(word, 0, 108);
        x += (widths[i] ?? 0) * squeeze + gap;
      });
    },
  };
}
