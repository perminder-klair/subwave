// What the lit dust cover shows of a song's lyrics, as a rule over the shared
// lyric clock. Pure, so the promises can be pinned by tests.

import { LINE_HOLD_MS, TEASE_MS, lyricMoment } from '../lyrics';
import type { PublicLyricsPayload } from '@/lib/schemas.generated';

export interface LidLyric {
  /** The line being sung, or empty while only the next one is on the glass. */
  line: string;
  /** The line after it, printed faintly, or empty. */
  next: string;
}

/** The lyric on the glass at `positionMs`, or null when the now-playing card
 *  should have it: no timed lines, an intro, a long break, the outro. A short
 *  gap (LRC marks one with an empty line) keeps the glass on the words, or the
 *  card would flick back for a second or two between verses. */
export function lidLyric(lyrics: PublicLyricsPayload | null, positionMs: number): LidLyric | null {
  if (!lyrics?.synced) return null;
  const m = lyricMoment(lyrics, positionMs);
  const text = (i: number) => lyrics.lines[i]?.text.trim() ?? '';
  const line = text(m.current);
  const next = text(m.next);
  if (line) return { line, next };
  if (!next) return null;
  const waitMs = (lyrics.lines[m.next]?.startMs ?? Infinity) - positionMs;
  return waitMs <= (m.resting ? TEASE_MS : LINE_HOLD_MS) ? { line: '', next } : null;
}
