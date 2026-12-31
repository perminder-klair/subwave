// The talk desk's mix strip, as numbers: how long a typed line runs on air and
// what the music does under it. Pure, so the drawing (TalkDesk.tsx) only paints.

/** The station's own spoken pace when it has no rendered clip to measure
 *  (controller broadcast/queue/voice-io.ts `estimateSpeechMs`); keep in step. */
const WORDS_PER_SEC = 2.3;

/** Seconds of music drawn ahead of the voice. */
const LEAD_SEC = 3;
/** The strip never shows less than this, so one word does not fill it. */
const MIN_SPAN_SEC = 15;
/** Bars across the strip. */
export const STRIP_BARS = 96;
/** What the strip holds open for a line the DJ has yet to write. */
const UNWRITTEN_SEC = 8;

/** The share of the music left up under the voice: the shipped `ducking.voice`
 *  and `ducking.intro`. A station can move both, so they shape the drawing and
 *  are never printed as figures. */
const musicLeft = (kind: string) => (kind === 'link' ? 0.3 : 0.22);

const wordsOf = (text: string) => text.trim().split(/\s+/).filter(Boolean);

export function speechSec(text: string): number {
  return wordsOf(text).length / WORDS_PER_SEC;
}

/** 0–1, the same for the same seed: the bars must not jump between renders. */
function noise(seed: number): number {
  const x = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
}

export interface MixStrip {
  /** Seconds the whole strip covers. */
  span: number;
  /** Where the voice sits, as shares of the strip. Null with nothing to say. */
  voice: { from: number; to: number } | null;
  /** 0–1 per bar. */
  music: number[];
  /** 0–1 per bar; 0 where nothing is said, and all 0 for an unwritten line. */
  speech: number[];
}

/** `written` is false for a styled instruction: the DJ writes that line, so its
 *  length and words are unknown and only its place is drawn. */
export function mixStrip(text: string, kind: string, written: boolean): MixStrip {
  const words = wordsOf(text);
  const sec = words.length === 0 ? 0 : written ? speechSec(text) : UNWRITTEN_SEC;
  const span = Math.max(MIN_SPAN_SEC, Math.ceil((sec + LEAD_SEC * 2) / 5) * 5);
  const voice = sec > 0 ? { from: LEAD_SEC / span, to: (LEAD_SEC + sec) / span } : null;
  const left = musicLeft(kind);
  const music: number[] = [];
  const speech: number[] = [];
  for (let i = 0; i < STRIP_BARS; i++) {
    const at = (i + 0.5) / STRIP_BARS;
    // A kick every fourth bar, with the rest uneven around it.
    const full = i % 4 === 0 ? 0.82 + noise(i) * 0.18 : 0.38 + noise(i) * 0.4;
    const under = voice != null && at >= voice.from && at <= voice.to;
    music.push(under ? full * left : full);
    if (!under || !written) {
      speech.push(0);
      continue;
    }
    // Each word is a swell as tall as it is long; the gaps between them dip.
    const place = ((at - voice.from) / (voice.to - voice.from)) * words.length;
    const n = Math.min(words.length - 1, Math.floor(place));
    const word = words[n] ?? '';
    const swell = Math.sin((place - n) * Math.PI);
    const loud = 0.45 + Math.min(word.length, 10) * 0.055;
    speech.push(Math.max(0.12, swell * loud * (0.8 + noise(n * 7 + word.length) * 0.2)));
  }
  return { span, voice, music, speech };
}

/** The strip in words, for everyone: the drawing itself is hidden from readers. */
export function mixCaption(text: string, kind: string, written: boolean): string {
  const music = kind === 'link' ? 'the music stays up behind it' : 'the music drops low';
  if (!text.trim()) return 'Nothing on the desk. The music plays on.';
  if (!written) return `The DJ writes the line, so its length is theirs; ${music}.`;
  return `About ${Math.max(1, Math.round(speechSec(text)))} s on air; ${music}.`;
}
