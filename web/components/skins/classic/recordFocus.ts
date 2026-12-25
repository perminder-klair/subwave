// The classic skin's focus mode, decided without a DOM: which two songs the
// record holds, and what the stem dial draws at one moment (RecordStage.tsx).
//
// A listener hears one mixed stream, and the public feed says nothing of when a
// stem change moves each part. So no single ring follows the music or is thrown
// off: that would claim to hear the drums or the singer alone. What the mix does
// say, the whole record says: it turns at the song's tempo and swells on its
// low hits, and a new song fades in over all of it, as an ordinary change does
// on the Mixing Desk. The glass in the middle is the DJ's: it lights while they
// talk, and never for the music.
import type { DialState } from '../../stem-dial/StemDial';
import { RINGS, TURN } from '../../stem-dial/geometry';
import { levelsFromBins, syntheticLevels, type Levels } from '../levels';
import { foldBpm } from '../shared';

/** How long a new song takes to fade in over the old one, in seconds. */
export const FADE_SEC = 4;
/** Time constants, in seconds: the record's start and stop, and the glass. */
const SPIN_SEC = 0.5;
const PACE_SEC = 1.5;
const GLASS_SEC = 0.35;
const GLASS_LIT = 0.9;

export interface RecordPair {
  /** The song showing; null before the first. */
  key: string | null;
  /** The names cut into the two sets of rings. */
  songs: readonly [string, string];
  /** Which set has the steel, brass and red glass. */
  warm: 'from' | 'to';
  /** The second set is the song showing, faded in or on its way. */
  changed: boolean;
}

export const NO_RECORD: RecordPair = { key: null, songs: ['', ''], warm: 'from', changed: false };

/** The rings have room for a name, not for its small print. */
export const ringTitle = (title: string): string =>
  (title.replace(/\s*[([].*$/, '').trim() || title.trim()).toUpperCase();

/** The record once `key` is on. The song going out keeps the look it has, so
 *  the two looks take turns and every change shows. A song with no key (between
 *  tracks, off air) leaves the record as it is. */
export function nextRecord(pair: RecordPair, key: string | null, title: string): RecordPair {
  if (!key || key === pair.key) return pair;
  const name = ringTitle(title);
  if (pair.key == null) return { ...NO_RECORD, key, songs: [name, name] };
  const showing = pair.changed ? 'to' : 'from';
  return {
    key,
    songs: [pair.songs[pair.changed ? 1 : 0], name],
    warm: pair.warm === showing ? 'from' : 'to',
    changed: true,
  };
}

/** Beats in one turn: four bars of most songs. */
const TURN_BEATS = 16;

/** The song's pace, as a multiple of the dial's own speed, which a song with no
 *  tempo keeps. A tempo can be read at half or double, so it is folded into one
 *  octave first. */
export function recordPace(bpm: number | null | undefined): number {
  if (typeof bpm !== 'number' || !(bpm > 0) || !Number.isFinite(bpm)) return 1;
  return (foldBpm(bpm, 70, 140) / 60 / TURN_BEATS) * (Math.PI * 2) / TURN;
}

const SILENCE: Levels = { bass: 0, level: 0 };

/** What the record hears. Where the sound can't be read (iOS) the tempo stands
 *  in for it, and a song with no tempo gets no pulse rather than a made-up one. */
export function recordHears(sounding: boolean, bins: Uint8Array | null, seconds: number, bpm: number | null | undefined): Levels {
  if (!sounding) return SILENCE;
  if (bins) return levelsFromBins(bins);
  return bpm && bpm > 0 ? syntheticLevels(seconds, bpm) : SILENCE;
}

/** How much the record grows on the hardest hit. */
const SWELL = 0.014;
export const recordScale = (kick: number): number => 1 + SWELL * kick;

export interface RecordNow {
  /** The listener is tuned in to a song. */
  playing: boolean;
  talking: boolean;
  /** recordPace of the song on. */
  pace: number;
}

export interface RecordMotion {
  /** Radians. */
  turn: number;
  /** Share of its full speed: 0 stopped, 1 turning. */
  speed: number;
  /** The pace it is turning at, on its way to the song's. */
  pace: number;
  /** How far the new song has faded in, 0 to 1. */
  fade: number;
  /** How bright the glass is, 0 to 1. */
  glass: number;
}

export const AT_REST: RecordMotion = { turn: 0, speed: 0, pace: 1, fade: 1, glass: 0 };

const toward = (from: number, to: number, dt: number, tau: number) => {
  const next = to + (from - to) * Math.exp(-dt / tau);
  return Math.abs(next - to) < 0.002 ? to : next;
};

/** The motion `dt` seconds on. It turns while the listener is tuned in, evenly
 *  through a song, and eases to start, to stop and to the next song's pace. */
export function stepRecord(m: RecordMotion, dt: number, now: RecordNow): RecordMotion {
  const speed = toward(m.speed, now.playing ? 1 : 0, dt, SPIN_SEC);
  const pace = m.speed === 0 ? now.pace : toward(m.pace, now.pace, dt, PACE_SEC);
  return {
    turn: (m.turn + TURN * speed * pace * dt) % (Math.PI * 2),
    speed,
    pace,
    fade: Math.min(1, m.fade + dt / FADE_SEC),
    glass: toward(m.glass, now.talking ? GLASS_LIT : 0, dt, GLASS_SEC),
  };
}

/** Where it ends up, for a listener who wants nothing to move. */
export const settledRecord = (m: RecordMotion, talking: boolean): RecordMotion =>
  ({ ...m, speed: 0, fade: 1, glass: talking ? GLASS_LIT : 0 });

/** Nothing left to draw until something changes. */
export const recordStill = (m: RecordMotion, now: RecordNow): boolean =>
  !now.playing && m.speed === 0 && m.fade === 1 && m.glass === (now.talking ? GLASS_LIT : 0);

export function recordDial(changed: boolean, m: RecordMotion): DialState {
  const fading = changed && m.fade < 1;
  // Faded in, the new rings are simply the record: the old ones are hidden, so
  // only one set is painted at rest.
  const since = changed && !fading ? 1 : -99;
  return {
    turn: m.turn,
    beat: 0,
    waiting: 0,
    dissolve: fading ? m.fade * m.fade * (3 - 2 * m.fade) : 0,
    voice: m.glass,
    rings: Object.fromEntries(RINGS.map(({ stem }) => [stem, { since, share: 0, muted: false }])) as DialState['rings'],
  };
}
