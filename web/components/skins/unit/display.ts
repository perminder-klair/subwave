// What SW-9's window shows under the title, decided apart from how it is
// drawn: the fader's stops, and the DJ's line cut into screenfuls.

export type DisplayMode = 'levels' | 'wave' | 'lyrics';

const STORAGE_KEY = 'subwave:unit-display';

/** The fader's stops, left to right. A station with lyrics switched off has
 *  no lyrics stop, so the fader never offers a screen that can't light. */
export function displayStops(lyricsOn: boolean): DisplayMode[] {
  return lyricsOn ? ['levels', 'wave', 'lyrics'] : ['levels', 'wave'];
}

/** The stored choice where it still has a stop, else the levels. */
export function displayMode(stored: string | null, stops: DisplayMode[]): DisplayMode {
  return stops.find(s => s === stored) ?? 'levels';
}

export function readDisplayMode(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveDisplayMode(mode: DisplayMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch { /* private mode: the choice lasts the visit */ }
}

/** The DJ's line as screenfuls of at most `max` characters. A sentence that
 *  fits is never split; one that doesn't breaks after a comma where there is
 *  one late enough, else between words. */
export function speechPages(text: string, max: number): string[] {
  const pages: string[] = [];
  let page = '';
  const flush = () => {
    if (page) pages.push(page);
    page = '';
  };
  const sentences = text.trim().split(/(?<=[.!?…])\s+/).filter(Boolean);
  for (const sentence of sentences) {
    if (page && page.length + 1 + sentence.length <= max) {
      page += ` ${sentence}`;
      continue;
    }
    flush();
    for (const word of sentence.split(/\s+/)) {
      const full = !!page && page.length + 1 + word.length > max;
      const pause = /[,;:—–]$/.test(page) && page.length >= max * 0.6;
      if (full || pause) flush();
      page = page ? `${page} ${word}` : word;
    }
  }
  flush();
  return pages;
}

/** Which screenful is being said `progress` (0..1) through the line. Shared
 *  out by words, which is all a line without word timings can go by. */
export function speechPageAt(pages: string[], progress: number): number {
  const words = pages.map(p => p.split(/\s+/).length);
  const total = words.reduce((a, b) => a + b, 0);
  let left = Math.min(1, Math.max(0, progress)) * total;
  for (let i = 0; i < words.length; i++) {
    left -= words[i] ?? 0;
    if (left < 0) return i;
  }
  return Math.max(0, pages.length - 1);
}
