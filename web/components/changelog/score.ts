// What a roll plays. Pure: the same changelog always gives the same tune, so
// a release sounds like itself on every visit.
//
// The twelve columns are the notes of a chord stacked over three octaves, and
// the chord moves I, vi, IV, V every eight changes, so any pattern of holes
// lands in key. Each month sits a fifth above the one before (January is C),
// so a year of rolls goes once round the circle of fifths.
import type { ChangeKind } from '@/lib/changelog';

const TONICS = ['C', 'G', 'D', 'A', 'E', 'B', 'F sharp', 'D flat', 'A flat', 'E flat', 'B flat', 'F'];
const SEMITONES = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5];

/** Four notes each, in semitones above the tonic, lowest first; then the root. */
const CHORDS: { notes: [number, number, number, number]; root: number }[] = [
  { notes: [0, 4, 7, 14], root: 0 }, // I, with its ninth
  { notes: [0, 4, 9, 7 + 12], root: 9 }, // vi7
  { notes: [0, 5, 9, 7 + 12], root: 5 }, // IV, with its ninth
  { notes: [2, 5, 7, 11], root: 7 }, // V7
];
const CHANGES_PER_CHORD = 8;
const FLOOR = 48; // C3, the lowest note a column can play before the key is added

/** One struck note: a MIDI pitch, how hard (0 to 1) and how long it rings, in seconds. */
export interface Strike {
  midi: number;
  velocity: number;
  ring: number;
}

function monthIndex(month: string): number {
  const m = Number(month.slice(5, 7)) - 1;
  return m >= 0 && m < 12 ? m : 0;
}

/** "F" for "2026-12". */
export function keyOf(month: string): string {
  return TONICS[monthIndex(month)]!;
}

// A key past F sharp drops an octave, so no month is shriller than another.
function tonicOf(month: string): number {
  const s = SEMITONES[monthIndex(month)]!;
  return s > 6 ? s - 12 : s;
}

function chordAt(index: number) {
  return CHORDS[Math.floor(Math.max(0, index) / CHANGES_PER_CHORD) % CHORDS.length]!;
}

function pitch(month: string, index: number, lane: number): number {
  const { notes } = chordAt(index);
  return FLOOR + tonicOf(month) + notes[lane % 4]! + 12 * Math.floor(lane / 4);
}

const TOUCH: Record<ChangeKind, { velocity: number; ring: number }> = {
  new: { velocity: 0.85, ring: 2.2 },
  fixed: { velocity: 0.6, ring: 0.7 },
  faster: { velocity: 0.7, ring: 0.5 },
  reverted: { velocity: 0.5, ring: 0.4 },
  inside: { velocity: 0.42, ring: 0.5 },
  docs: { velocity: 0.35, ring: 0.4 },
};

/** The change at `index` in the roll: its note, and the left hand under it. */
export function strikeChange(month: string, index: number, lane: number, kind: ChangeKind): Strike[] {
  const midi = pitch(month, index, lane);
  const out: Strike[] = [{ midi, ...TOUCH[kind] }];
  // Something new is played in octaves, downward at the top where up is shrill.
  if (kind === 'new') out.push({ midi: midi >= 84 ? midi - 12 : midi + 12, velocity: 0.38, ring: 1.6 });
  const beat = index % CHANGES_PER_CHORD;
  if (beat % 4 === 0) {
    const root = 36 + tonicOf(month) + chordAt(index).root;
    out.push({ midi: beat === 0 ? root : root + (root + 7 > 50 ? -5 : 7), velocity: 0.62, ring: 1.8 });
  }
  return out;
}

/** A release opening: every column it touched, rolled from the bottom up. */
export function strikeRelease(month: string, index: number, lanes: number[]): Strike[] {
  const root = 36 + tonicOf(month) + chordAt(index).root;
  return [
    // Doubled below, or above in the keys where below is too low to hear.
    { midi: root - 12 >= 28 ? root - 12 : root + 12, velocity: 0.7, ring: 3.4 },
    { midi: root, velocity: 0.6, ring: 3.4 },
    ...[...lanes].sort((a, b) => a - b).map((lane) => ({ midi: pitch(month, index, lane), velocity: 0.6, ring: 3 })),
  ];
}
