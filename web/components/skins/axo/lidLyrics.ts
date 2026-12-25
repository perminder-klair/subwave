// The song's words on the dust cover's screen, in focus mode: which line it
// shows at a moment of the song, and where the rows sit. The lid is a small
// sheet leaning back, so it carries one big line between the one just sung and
// the one coming, and only timed lyrics: nothing on it can be scrolled. Through
// an intro or a long break it shows nothing here and the now-playing card has
// the glass. Pure, no React.

import { round2 } from '@/components/iso/geometry';
import type { PublicLyricsPayload } from '@/lib/schemas.generated';
import { TEASE_MS, lyricMoment } from '../lyrics';
import { SCREEN, charsAt, clip, DISPLAY_EM, fitLines } from './screen';

export interface LidWords {
  /** Which of the song's lines `text` is. */
  index: number;
  prev: string;
  text: string;
  next: string;
  /** 0..1 through `text`'s words; 0 while it is still to come. */
  progress: number;
}

/** The line on the glass at `positionMs`, or null when the card should have
 *  it. A line about to be sung is up, unlit, before it starts, in the place it
 *  will be sung from, so nothing jumps as it lights. */
export function lidWords(lyrics: PublicLyricsPayload | null, positionMs: number): LidWords | null {
  const lines = lyrics?.synced ? lyrics.lines : [];
  const text = (i: number) => lines[i]?.text.trim() ?? '';
  /** The nearest line with words on it, from `i` in steps of `by`. */
  const worded = (i: number, by: 1 | -1) => {
    for (; i >= 0 && i < lines.length; i += by) if (text(i)) return i;
    return -1;
  };
  const shown = (index: number, progress: number): LidWords => ({
    index, progress, text: text(index), prev: text(worded(index - 1, -1)), next: text(worded(index + 1, 1)),
  });

  const { current, progress, next } = lyricMoment(lyrics, positionMs);
  if (current >= 0 && text(current)) return shown(current, progress);
  // Between lines. A file marks a break with an empty line, so `next` can be
  // one too, or be further off than a line is teased.
  const coming = next < 0 ? -1 : worded(next, 1);
  const start = lines[coming]?.startMs;
  return start != null && start - positionMs <= TEASE_MS ? shown(coming, 0) : null;
}

/** Sizes for the line being sung, largest first. */
const SUNG_FITS = [
  { size: 21, lines: 1 },
  { size: 17, lines: 2 },
  { size: 14, lines: 3 },
  { size: 12, lines: 3 },
  { size: 10.5, lines: 4 },
] as const;
const LEAD = 1.06;

/** The lines either side of it. */
export const SIDE_SIZE = 8.5;
const PREV_Y = SCREEN.y + 18;
const NEXT_Y = SCREEN.y + 74;

export interface LidWord { text: string; lit: boolean }

export interface LidWordsLayout {
  prev: { text: string; y: number } | null;
  size: number;
  rows: Array<{ y: number; words: LidWord[] }>;
  next: { text: string; y: number } | null;
}

/** Rows for the words: the neighbours keep their places and the sung line is
 *  centred between them, whatever it wraps to. */
export function lidWordsLayout(words: LidWords): LidWordsLayout {
  const { size, lines } = fitLines(words.text, SUNG_FITS);
  const split = lines.map(l => l.split(/\s+/).filter(Boolean));
  const total = split.reduce((n, l) => n + l.length, 0);
  const lit = Math.ceil(words.progress * total);
  // From the previous line's feet to the next one's head.
  const middle = (PREV_Y + 2 + NEXT_Y - SIDE_SIZE) / 2;
  const first = middle - ((lines.length - 1) * size * LEAD) / 2 + size * 0.32;
  let n = 0;
  const side = (text: string, y: number) =>
    text ? { text: clip(text, charsAt(SIDE_SIZE, DISPLAY_EM)), y } : null;
  return {
    prev: side(words.prev, PREV_Y),
    size,
    rows: split.map((row, i) => ({
      y: round2(first + i * size * LEAD),
      words: row.map(text => ({ text, lit: n++ < lit })),
    })),
    next: side(words.next, NEXT_Y),
  };
}
