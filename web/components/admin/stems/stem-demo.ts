// The Stems page's demo: two short made-up songs, each written as the four
// parts a stem separator would give, and three ways of getting from one to the
// other. It is a teaching aid, so it plays nothing from the library.
//
// The two stem mixes run through mixing-desk/stem-preview.ts `stemVolumes`, the
// page's model of the real renderer's faders, so the demo cannot drift into
// showing a mix the station does not make. Only the songs are invented.
//
// Pure: the sound is stem-demo-audio.ts, the drawing StemsExplainer.tsx.
import { STEM_NAMES, stemVolumes, type StemName, type StemTransition } from '../mixing-desk/stem-preview';

export const BEAT = 0.5; // 120 BPM
export const BAR = 4 * BEAT;
/** Song A plays alone, then eight bars to change over, then song B alone. */
export const DEMO_LEAD_SEC = 2 * BAR;
const CHANGE_SEC = 8 * BAR;
export const DEMO_SEC = DEMO_LEAD_SEC + CHANGE_SEC + 2 * BAR;

export type DemoMode = 'crossfade' | 'stem-blend' | 'stem-beats';
export type DemoSong = 'a' | 'b';
export type DemoNote = { at: number; len: number; level: number; midi: number };

const TRANSITIONS: Record<Exclude<DemoMode, 'crossfade'>, StemTransition> = {
  'stem-blend': {
    kind: 'stem-blend', durationSec: CHANGE_SEC, incomingAtSec: 0, outgoingUntilSec: CHANGE_SEC,
    regular: { id: 'demo', gainsDb: [0, 0], style: 'vocals-late', outgoingStartSec: 0, incomingStartSec: 0 },
  },
  // Sample rate 1: every frame below is a second.
  'stem-beats': {
    kind: 'stem-beats', durationSec: 10, incomingAtSec: 0, outgoingUntilSec: 9, mixStyle: 'drums-first',
    timing: {
      sampleRate: 1, outgoingStartSample: 0, incomingEntryFrame: 0, handoverFrame: 8, outgoingEndFrame: 9,
      clipFrames: 10, incomingRate: 1, releaseStartFrame: 9, releaseEndFrame: 9, tempoPeriodSeconds: BEAT,
    },
  },
};

/** How long the changeover takes in a mode, from DEMO_LEAD_SEC. */
export const demoChangeSec = (mode: DemoMode): number =>
  mode === 'crossfade' ? CHANGE_SEC : TRANSITIONS[mode].durationSec;

/** A part's fader, 0 to 1, at a moment of the demo. */
export function demoLevel(mode: DemoMode, song: DemoSong, stem: StemName, at: number): number {
  const t = at - DEMO_LEAD_SEC;
  if (t < 0) return song === 'a' ? 1 : 0;
  if (t >= demoChangeSec(mode)) return song === 'a' ? 0 : 1;
  if (mode === 'crossfade') {
    const turn = (t / CHANGE_SEC) * (Math.PI / 2);
    return song === 'a' ? Math.cos(turn) : Math.sin(turn);
  }
  const volumes = stemVolumes(TRANSITIONS[mode], stem, t);
  return song === 'a' ? volumes.outgoing : volumes.incoming;
}

// Drum "midi" numbers follow the General MIDI kit, so the synth can tell them apart.
export const KICK = 36;
export const SNARE = 38;
export const HAT = 42;

const CHORDS: Record<DemoSong, number[][]> = {
  a: [[57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62]], // Am F C G
  b: [[65, 69, 72], [67, 71, 74], [64, 67, 71], [69, 72, 76]], // F G Em Am
};
const ROOTS: Record<DemoSong, number[]> = { a: [33, 29, 36, 31], b: [41, 43, 40, 45] };
// [beat in the bar, length in beats, note], one line per chord.
const TUNE: Record<DemoSong, [number, number, number][][]> = {
  a: [[[0, 1.5, 69], [1.5, 0.5, 72], [2, 2, 71]], [[0, 1, 69], [1, 3, 65]], [[0, 1.5, 67], [1.5, 0.5, 69], [2, 2, 72]], [[0, 3, 71]]],
  b: [[[0, 0.5, 77], [0.5, 0.5, 76], [1, 1, 74], [2, 2, 72]], [[0, 1, 74], [1, 3, 79]], [[0, 0.5, 76], [0.5, 1.5, 79], [2, 2, 71]], [[0, 1, 72], [1, 3, 76]]],
};
const BARS = 10;
/** Song B opens with four bars before anyone sings, as many songs do. */
const B_VOCAL_BAR = 4;

function barNotes(song: DemoSong, stem: StemName, bar: number): DemoNote[] {
  const chord = bar % 4;
  const note = (beat: number, len: number, midi: number, level: number): DemoNote =>
    ({ at: beat * BEAT, len: len * BEAT, midi, level });
  switch (stem) {
    case 'drums': {
      const hats = Array.from({ length: song === 'a' ? 8 : 4 }, (_, i) =>
        note(song === 'a' ? i / 2 : i + 0.5, 0.2, HAT, 0.35));
      const kicks = (song === 'a' ? [0, 2, 2.5] : [0, 1, 2, 3]).map(beat => note(beat, 0.4, KICK, 1));
      return [...kicks, ...[1, 3].map(beat => note(beat, 0.4, SNARE, 0.75)), ...hats];
    }
    case 'bass':
      return Array.from({ length: song === 'a' ? 8 : 4 }, (_, i) =>
        note(song === 'a' ? i / 2 : i + 0.5, 0.45, ROOTS[song][chord]!, 0.8));
    case 'other':
      return song === 'a'
        ? CHORDS.a[chord]!.map(midi => note(0, 3.9, midi, 0.6))
        : [0, 1.5, 3].flatMap(beat => CHORDS.b[chord]!.map(midi => note(beat, 0.7, midi, 0.65)));
    case 'vocals':
      return song === 'b' && bar < B_VOCAL_BAR ? []
        : TUNE[song][chord]!.map(([beat, len, midi]) => note(beat, len * 0.94, midi, 0.85));
  }
}

function writePart(song: DemoSong, stem: StemName): DemoNote[] {
  const start = song === 'a' ? 0 : DEMO_LEAD_SEC;
  return Array.from({ length: BARS }, (_, bar) =>
    barNotes(song, stem, bar).map(n => ({ ...n, at: n.at + start + bar * BAR }))).flat();
}

type Parts = Record<StemName, DemoNote[]>;
const writeSong = (song: DemoSong) =>
  Object.fromEntries(STEM_NAMES.map(stem => [stem, writePart(song, stem)])) as Parts;
/** Every note of both songs, in demo time. */
export const DEMO_SCORE: Record<DemoSong, Parts> = { a: writeSong('a'), b: writeSong('b') };

export const DEMO_BINS = 192;

/** How loud a part is on its own, per bin: the shape its waveform would have.
 *  `sec` seconds of the score from `start`, the whole demo by default. */
export function envelope(
  notes: readonly DemoNote[], drums: boolean, bins = DEMO_BINS, sec = DEMO_SEC, start = 0,
): number[] {
  const width = sec / bins;
  return Array.from({ length: bins }, (_, bin) => {
    const from = start + bin * width;
    let peak = 0;
    for (const n of notes) {
      if (n.at >= from + width || n.at + n.len <= from) continue;
      const age = Math.max(0, from - n.at);
      peak = Math.max(peak, n.level * (drums ? Math.exp(-age / 0.08) : 1 - 0.45 * age / n.len));
    }
    return peak;
  });
}
const ENVELOPES = Object.fromEntries((['a', 'b'] as const).map(song => [song,
  Object.fromEntries(STEM_NAMES.map(stem => [stem, envelope(DEMO_SCORE[song][stem], stem === 'drums')]))])) as
  Record<DemoSong, Record<StemName, number[]>>;

/** How loud one part of one song is at a moment, 0 to 1. */
export function demoLoudness(mode: DemoMode, song: DemoSong, stem: StemName, at: number): number {
  const bin = Math.min(DEMO_BINS - 1, Math.max(0, Math.floor(at / DEMO_SEC * DEMO_BINS)));
  return ENVELOPES[song][stem][bin]! * demoLevel(mode, song, stem, at);
}

/** What a listener hears of one part, per bin: its shape under its fader. */
export function demoWave(mode: DemoMode, song: DemoSong, stem: StemName): number[] {
  return ENVELOPES[song][stem].map((value, bin) =>
    value * demoLevel(mode, song, stem, (bin + 0.5) / DEMO_BINS * DEMO_SEC));
}
