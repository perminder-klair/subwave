// The persona editor's DJ-mode demo: how one made-up song leaves and the next
// arrives, for each move the DJ can make. The two songs are the Stems page's
// (stems/stem-demo.ts), cut to a shorter stretch.
//
// These are sketches of what liquidsoap/radio.liq does to a real pair, in the
// shape of each gesture, not a port of its numbers. The drawing and the sound
// (desk-demo-audio.ts) read the same faders here, so they can't disagree.
//
// Pure: no Web Audio, no React.
import { PERSONA_FREQUENCIES, type TransitionEffect } from '../../../lib/schemas.generated';
import { STEM_NAMES, type StemName } from '../mixing-desk/stem-preview';
import { BAR, BEAT, DEMO_LEAD_SEC, DEMO_SCORE, envelope, type DemoNote, type DemoSong } from '../stems/stem-demo';

/** `plain` is the crossfade a persona with DJ mode off always gets. */
export type DeskMove = 'plain' | TransitionEffect;

/** Song A alone for a bar, two bars to change over, then song B alone. */
export const LEAD_SEC = BAR;
export const SEAM_SEC = 2 * BAR;
export const DESK_SEC = LEAD_SEC + SEAM_SEC + BAR;
/** Where in the shared score this demo starts, so song B lands on the seam. */
const SCORE_START = DEMO_LEAD_SEC - LEAD_SEC;

export const MOVES: { id: DeskMove; name: string; when: string; listen: string }[] = [
  {
    id: 'plain', name: 'Plain crossfade', when: 'DJ mode off',
    listen: 'Song A fades down while song B fades up.',
  },
  {
    id: 'sweep', name: 'Sweep', when: 'Songs that clash',
    listen: 'Song A sinks under a closing filter while song B comes up clean.',
  },
  {
    id: 'blend', name: 'Blend', when: 'Songs that match',
    listen: 'Song A gives up its bass as song B’s arrives, so the two sound like one track.',
  },
  {
    id: 'dissolve', name: 'Dissolve', when: 'Songs that clash',
    listen: 'Song A melts into a wash of reverb with no beat, and song B rises through it.',
  },
  {
    id: 'chop', name: 'Chop', when: 'Songs that clash',
    listen: 'Song A is cut on the beat into thinner and thinner stabs, and song B fills the gaps.',
  },
  {
    id: 'washout', name: 'Washout', when: 'Any two songs',
    listen: 'Song A stops, and its echoes ring out in time while song B starts.',
  },
  {
    id: 'loop', name: 'Exit loop', when: 'Any two songs',
    listen: 'Song A’s last bar repeats under song B, then cuts away.',
  },
];

/** How far through the changeover a moment is, 0 to 1. */
export const seamAt = (t: number) => Math.min(1, Math.max(0, (t - LEAD_SEC) / SEAM_SEC));

const HALF_PI = Math.PI / 2;
/** The washout stops feeding its echo here, and the song is gone just after. */
const THROW_END = 0.35;
export const ECHO_SEC = BEAT * 0.75;
export const ECHO_FEEDBACK = 0.62;

/** The fader on a song's own sound, before any echo or reverb. */
export function dryLevel(move: DeskMove, song: DemoSong, t: number): number {
  const p = seamAt(t);
  if (song === 'b') return Math.sin(p * HALF_PI) ** (move === 'blend' ? 1 : 1.5);
  if (p >= 1) return 0;
  switch (move) {
    // The filter does most of the work, so the fader lags it.
    case 'sweep': return Math.cos(p * HALF_PI) ** 0.7;
    // Both songs stay up: they have split the spectrum between them.
    case 'blend': return Math.cos(p * HALF_PI) ** 0.6;
    case 'dissolve': return Math.max(0, 1 - p * 2.5);
    case 'chop': {
      const beat = ((t - LEAD_SEC) % BEAT) / BEAT;
      return beat < 0.75 - 0.6 * p ? 1 - 0.3 * p : 0;
    }
    case 'washout': return Math.min(1, Math.max(0, (THROW_END + 0.05 - p) / 0.05));
    case 'loop': return 1 - 0.35 * p;
    default: return Math.cos(p * HALF_PI);
  }
}

/** What song A feeds its echo (washout) or its reverb (dissolve). */
export function sendLevel(move: DeskMove, t: number): number {
  const p = seamAt(t);
  if (move === 'washout') return p > 0 && p < THROW_END ? 0.8 : 0;
  if (move === 'dissolve') return p > 0 && p < 0.6 ? 1 : 0;
  return 0;
}

/** The dissolve's reverb coming up, then clearing before the seam ends. */
export const washLevel = (t: number) => Math.sin(seamAt(t) * Math.PI) ** 0.8;

/** A part's notes in demo time. The exit loop replays song A's last whole bar
 *  through the changeover instead of playing on. */
export function deskNotes(move: DeskMove, song: DemoSong, stem: StemName): DemoNote[] {
  const end = song === 'a' ? LEAD_SEC + SEAM_SEC : DESK_SEC;
  const notes = DEMO_SCORE[song][stem]
    .map(n => ({ ...n, at: n.at - SCORE_START }))
    .filter(n => n.at >= 0 && n.at < end);
  if (move !== 'loop' || song !== 'a') return notes;
  const bar = notes.filter(n => n.at >= LEAD_SEC - BAR && n.at < LEAD_SEC);
  const again = Array.from({ length: SEAM_SEC / BAR }, (_, i) =>
    bar.map(n => ({ ...n, at: n.at + (i + 1) * BAR })));
  return [...notes.filter(n => n.at < LEAD_SEC), ...again.flat()];
}

export const DESK_BINS = 224;
const PART_WEIGHT: Record<StemName, number> = { drums: 1, bass: 0.45, other: 0.35, vocals: 0.6 };

function songShape(move: DeskMove, song: DemoSong): number[] {
  const parts = STEM_NAMES.map(stem =>
    envelope(deskNotes(move, song, stem), stem === 'drums', DESK_BINS, DESK_SEC).map(v => v * PART_WEIGHT[stem]));
  return Array.from({ length: DESK_BINS }, (_, bin) => Math.max(...parts.map(part => part[bin]!)));
}

/** What a listener hears of one song, per bin: its shape under its fader, with
 *  whatever echo or reverb it leaves behind. */
export function deskWave(move: DeskMove, song: DemoSong): number[] {
  const shape = songShape(move, song);
  const binSec = DESK_SEC / DESK_BINS;
  const moment = (bin: number) => (bin + 0.5) * binSec;
  return shape.map((value, bin) => {
    const t = moment(bin);
    let heard = value * dryLevel(move, song, t);
    if (song === 'b') return heard;
    if (move === 'dissolve') heard = Math.max(heard, 0.5 * washLevel(t));
    if (move === 'washout') {
      for (let k = 1; k <= 12; k++) {
        const from = Math.floor((t - k * ECHO_SEC) / binSec);
        if (from < 0) break;
        heard = Math.max(heard, shape[from]! * sendLevel(move, moment(from)) * ECHO_FEEDBACK ** (k - 1));
      }
    }
    return heard;
  });
}

/** How often a persona really talks: DJ mode moves it one step up the ladder,
 *  except from `silent`. Mirrors settings.effectiveFrequency (controller). */
export function deskFrequency(frequency: string, djMode: boolean): string {
  const ladder: readonly string[] = PERSONA_FREQUENCIES;
  const i = ladder.indexOf(frequency);
  if (!djMode || i <= 0) return frequency;
  return ladder[Math.min(i + 1, ladder.length - 1)]!;
}
