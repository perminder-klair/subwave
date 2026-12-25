// Platter, decided without a DOM: where the needle is, what the grooves are cut
// from, where the camera stands on its way down, and how one record gives way
// to the next. GrooveCanvas.tsx owns the canvas, grooveShader.ts the picture.
//
// The record is the song. It has one turn for every couple of seconds of
// playing time, so the needle's place on it is the place in the song, and each
// turn is as loud as the song measures there (`GET /now-playing/peaks`). A song
// the station hasn't measured gets an even groove: its shape is never invented.
//
// Lengths are in groove pitches (one turn to the next) with the needle's
// contact point as the origin: +x out from the spindle, +y along the groove
// towards music still to come, +z up. The camera ends a few pitches from the
// needle and starts a few hundred away, and a float holds both only from there.

import type { PublicLyricsPayload } from '@/lib/schemas.generated';
import type { NowPlayingPeaks } from '@/lib/schemas.generated';
import { fromOklab, toOklab, type Rgb } from '@/lib/theme-rgb';
import { lineSungMs } from '../lyrics';

export const TAU = Math.PI * 2;
export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** Eased at both ends, with no jolt where it starts or stops. */
export const smooth = (v: number) => {
  const x = clamp(v);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

/* ── The record ────────────────────────────────────────────────────── */

/** Radii, in record radii. */
export const DISC = { out: 0.965, in: 0.38, label: 0.335 } as const;
/** A turn at 33⅓, which a song of ordinary length plays at. */
const TURN_SEC = 1.8;
const TURNS_LEAST = 60;
const TURNS_MOST = 260;
/** Stands in for a length the feed doesn't have. */
const LENGTH_UNKNOWN = 300;

export interface Disc {
  /** Playing time, in seconds. */
  length: number;
  /** Seconds a turn holds. A very short or very long song turns at another
   *  speed, or its grooves would be ditches, or too fine to see. */
  turn: number;
  /** The record's radius, in pitches. */
  unit: number;
}

export function discFor(duration: number | null | undefined): Disc {
  const length = duration && duration > 0 && Number.isFinite(duration) ? duration : LENGTH_UNKNOWN;
  const turns = clamp(length / TURN_SEC, TURNS_LEAST, TURNS_MOST);
  return { length, turn: length / turns, unit: turns / (DISC.out - DISC.in) };
}

/** The needle's distance from the spindle, in pitches, `sec` into the song. */
export const needleRadius = (disc: Disc, sec: number) => DISC.out * disc.unit - clamp(sec, 0, disc.length) / disc.turn;

/* ── The grooves ───────────────────────────────────────────────────── */

export const SHAPE_POINTS = 1024;
/** Spreads narrower than this are a flat master, and stay one. */
const SPREAD_FULL = 0.4;

/** How loud the song is along its playing time, 0 to 255, or null where the
 *  station has nothing measured. The bars cover the whole file and the play may
 *  not, so only the part that airs is cut.
 *
 *  A finished song sits in the top third of its own scale, so the range it does
 *  use is opened out; less so the narrower it is, since stretching a song with
 *  no dynamics in it would draw some. */
export function cutShape(answer: Pick<NowPlayingPeaks, 'peaks' | 'durationMs' | 'cueInMs' | 'cueOutMs'> | null): Uint8Array | null {
  const peaks = answer?.peaks;
  const total = answer?.durationMs ?? 0;
  if (!peaks || peaks.length < 2 || total <= 0) return null;
  const from = clamp(answer?.cueInMs ?? 0, 0, total);
  const to = clamp(answer?.cueOutMs ?? total, 0, total);
  if (to - from < 1000) return null;
  const heard = Array.from({ length: SHAPE_POINTS }, (_, i) => {
    const at = ((from + ((i + 0.5) / SHAPE_POINTS) * (to - from)) / total) * peaks.length - 0.5;
    const i0 = clamp(Math.floor(at), 0, peaks.length - 1);
    const i1 = Math.min(peaks.length - 1, i0 + 1);
    return clamp(lerp(peaks[i0] ?? 0, peaks[i1] ?? 0, clamp(at - i0)));
  });
  const sorted = [...heard].sort((a, b) => a - b);
  const low = sorted[Math.floor(SHAPE_POINTS * 0.05)] ?? 0;
  const high = sorted[Math.floor(SHAPE_POINTS * 0.98)] ?? 1;
  const open = clamp((high - low) / SPREAD_FULL);
  return Uint8Array.from(heard, v => {
    const stretched = high > low ? clamp((v - low) / (high - low)) : 0.5;
    return Math.round(clamp(lerp(0.3 + 0.35 * v, 0.06 + 0.94 * stretched, open)) * 255);
  });
}

/** The level an unmeasured groove is cut at, all the way round. */
export const PLAIN_LEVEL = 0.4;

/* ── The arm ───────────────────────────────────────────────────────── */

// The pivot stands still on the plinth and the arm keeps its length, so the
// needle's radius alone says where round the record it is.
const PIVOT = { x: 1.18, y: 0.72 } as const;
const PIVOT_R = Math.hypot(PIVOT.x, PIVOT.y);
const PIVOT_A = Math.atan2(PIVOT.y, PIVOT.x);
const ARM_LEN2 = 1.367;
/** Off the record, where the arm waits. */
export const REST_RADIUS = 1.14;

export interface Arm {
  /** Where the needle is round the record, from three o'clock. */
  angle: number;
  /** Unit vector from needle to pivot, in the needle's own frame. */
  dir: readonly [number, number];
  /** Needle to pivot, in record radii. */
  length: number;
}

export function armAt(radius: number): Arm {
  const angle = PIVOT_A - Math.acos(clamp((radius * radius + PIVOT_R * PIVOT_R - ARM_LEN2) / (2 * radius * PIVOT_R), -1, 1));
  const dx = PIVOT.x - radius * Math.cos(angle);
  const dy = PIVOT.y - radius * Math.sin(angle);
  const length = Math.hypot(dx, dy);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { angle, dir: [(dx * c + dy * s) / length, (dy * c - dx * s) / length], length };
}

/* ── The camera ────────────────────────────────────────────────────── */

export const DIVE_SEC = 5.2;
export const RISE_SEC = 3;
/** How fast the groove runs past the needle once the camera is down there, in
 *  pitches a second. At true size it would be hundreds, so the record slows as
 *  the camera shrinks. */
const NEAR_SPEED = 3.3;

/** Seconds of song in one turn as the camera sees it, `k` of the way down. */
export const turnSeen = (disc: Disc, radius: number, k: number) =>
  Math.exp(lerp(Math.log(disc.turn), Math.log((TAU * radius) / NEAR_SPEED), smooth((k - 0.15) / 0.75)));

export interface View {
  /** The canvas, in pixels. */
  width: number;
  height: number;
  /** Where the record sits on it from above, and its radius. */
  centre: readonly [number, number];
  radius: number;
}

/** How far right of the spindle the arm's pivot and its weight reach. */
const ARM_REACH = 1.34;

/** The record's place in the box the page leaves for it. Beside the words it
 *  runs off the box's left edge, which is the page's, so that the arm on its
 *  right stays clear of them. */
export function seat(box: { left: number; top: number; width: number; height: number }, wide: boolean): Pick<View, 'centre' | 'radius'> {
  const radius = wide ? Math.min(box.width * 0.53, box.height * 0.56) : Math.min(box.width * 0.47, box.height * 0.48);
  const x = wide ? Math.min(box.width * 0.46, box.width - radius * ARM_REACH) : box.width * 0.39;
  return { centre: [box.left + x, box.top + box.height * (wide ? 0.51 : 0.5)], radius };
}

export type Vec3 = [number, number, number];

export interface Pose {
  eye: Vec3;
  ahead: Vec3;
  right: Vec3;
  up: Vec3;
  /** Tangent of half the vertical field of view. */
  fov: number;
  /** Where the picture's middle falls, in clip space. */
  shift: [number, number];
}

const FAR_FOV = 0.42;
const FAR_TILT = 1.17;
const NEAR_TILT = 0.36;

/** Where the camera stands `k` of the way down. The swoop: it drops early and
 *  comes in low across the record, so the needle and the horizon are in the
 *  picture on the way. The distance shrinks by an even factor, not an even
 *  step, which is what makes one move of it. */
export function pose(view: View, disc: Disc, radius: number, armAngle: number, k: number, lean: readonly [number, number], drift: number): Pose {
  const tall = view.width < view.height * 0.9;
  const s = smooth(k);
  const farDist = (disc.unit * view.height) / (2 * FAR_FOV * Math.max(1, view.radius));
  const nearDist = 3.7;
  const dist = Math.exp(lerp(Math.log(farDist), Math.log(nearDist), k));
  const far = clamp((dist - nearDist) / Math.max(1, farDist - nearDist));
  const tilt = lerp(FAR_TILT, NEAR_TILT, smooth(k / 0.62)) + 0.1 * Math.sin(Math.PI * k) + lean[1] * 0.05 * (1 - 1.8 * k);
  const heading = lerp(Math.PI / 2 - armAngle + 0.1 * lean[0], Math.PI / 2 - 0.02, s);
  const target: Vec3 = [lerp(0.03, -radius, far), lerp(0.25, 0, far), lerp(-0.3, 0, far)];
  const flat = Math.cos(tilt) * dist;
  const eye: Vec3 = [
    target[0] - Math.cos(heading) * flat + k * k * ((tall ? 0.36 : 0.5) + lean[0] * 0.16 + 0.03 * Math.sin(drift / 2.3)),
    target[1] - Math.sin(heading) * flat,
    target[2] + Math.sin(tilt) * dist + k * k * (0.02 + 0.03 * Math.sin(drift / 1.7)),
  ];
  // Down there it looks across at the wall the words are on.
  const yaw = heading + smooth((k - 0.55) / 0.45) * (tall ? 0.36 : 0.6 + 0.06 * lean[0]);
  const ahead: Vec3 = [Math.cos(yaw) * Math.cos(tilt), Math.sin(yaw) * Math.cos(tilt), -Math.sin(tilt)];
  const right: Vec3 = [Math.sin(yaw), -Math.cos(yaw), 0];
  const up: Vec3 = [right[1] * ahead[2], -right[0] * ahead[2], right[0] * ahead[1] - right[1] * ahead[0]];
  return {
    eye, ahead, right, up,
    fov: lerp(FAR_FOV, tall ? 0.8 : 0.62, s),
    shift: [
      lerp((view.centre[0] / view.width) * 2 - 1, 0, s),
      lerp(1 - (view.centre[1] / view.height) * 2, 0.16, s),
    ],
  };
}

/* ── How sharp the picture is ──────────────────────────────────────── */

/** The detail it may fall to when the frames come slowly. */
const LEAST_DETAIL = 0.4;
/** Cuts made before asking whether they helped. Three leave a third of the
 *  pixels, which any picture held up by its pixels shows in its frame rate. */
const TRIAL_CUTS = 3;

export interface Sharpness {
  /** Of the canvas's full resolution, along each side. */
  detail: number;
  /** Measures in a row that came fast enough. */
  good: number;
  /** The cuts being tried: the rate and the detail they set out from. */
  trial: { fps: number; detail: number; cuts: number } | null;
  /** Frames a second that fewer pixels didn't raise: the browser's own limit
   *  (iOS holds a page to 30 in Low Power Mode), so it is no reason to cut. */
  cap: number | null;
}

export const fullSharpness = (): Sharpness => ({ detail: 1, good: 0, trial: null, cap: null });

/** The next detail, from one measure of the frame rate. `asked` is the rate the
 *  loop itself draws at. Slow frames cost detail, and ones that aren't win it
 *  back; cuts that buy no speed are undone. */
export function sharpen(s: Sharpness, fps: number, asked: number): Sharpness {
  const cap = s.cap != null && fps <= s.cap * 1.2 ? s.cap : null;
  const rate = Math.min(asked, cap ?? asked);
  if (fps >= rate * 0.7) {
    const good = fps > rate * 0.93 ? s.good + 1 : 0;
    return good >= 5 && s.detail < 1
      ? { detail: Math.min(1, s.detail * 1.08), good: 0, trial: null, cap }
      : { detail: s.detail, good, trial: null, cap };
  }
  let trial = s.trial ?? { fps, detail: s.detail, cuts: 0 };
  if (trial.cuts >= TRIAL_CUTS) {
    if (fps < trial.fps * 1.15) return { detail: trial.detail, good: 0, trial: null, cap: fps };
    trial = { fps, detail: s.detail, cuts: 0 };
  }
  if (s.detail <= LEAST_DETAIL) return { detail: s.detail, good: 0, trial: null, cap };
  return { detail: Math.max(LEAST_DETAIL, s.detail * 0.84), good: 0, trial: { ...trial, cuts: trial.cuts + 1 }, cap };
}

/* ── One record for the next ───────────────────────────────────────── */

export interface Change {
  /** The record's offset: along the arm's rest side, and up, in record radii. */
  slide: number;
  drop: number;
  /** The arm: 0 in the groove, 1 lifted, and 0 over the groove, 1 off the record. */
  lift: number;
  swing: number;
  /** The new record is the one in the picture. */
  swapped: boolean;
  done: boolean;
}

/** How high a record is carried, in its radii. Any higher and it is so near the
 *  camera that it covers the page. */
const CARRY = 0.3;

/** The change `sec` in: the arm lifts and swings off, the old record is lifted
 *  and carried out to the left, the new one is carried in the same way and set
 *  down, the arm comes back. `wait` holds it all while the camera climbs out. */
export function changeAt(sec: number, wait: number): Change {
  const t = sec - wait;
  const back = smooth((t - 2.4) / 0.8);
  return {
    slide: t < 1.6 ? -3.8 * Math.pow(clamp((t - 0.6) / 0.95), 2.4) || 0 : -3.8 * Math.pow(1 - clamp((t - 1.6) / 0.75), 2.6) || 0,
    drop: CARRY * (t < 1.6 ? smooth((t - 0.4) / 0.4) : 1 - smooth((t - 2.05) / 0.45)),
    lift: t < 2.9 ? smooth(t / 0.55) : 1 - smooth((t - 2.95) / 0.5),
    swing: t < 2.4 ? smooth((t - 0.15) / 0.75) : 1 - back,
    swapped: t >= 1.6,
    done: t >= 3.5,
  };
}

/* ── The words on the wall ─────────────────────────────────────────── */

export interface WallLine {
  /** Seconds into the song. */
  from: number;
  to: number;
  text: string;
}

/** The longest stretch of groove one line is given, in seconds. */
export const LINE_SPAN = 6.5;
/** Seconds a character needs to be read at its natural width as it goes by. */
const CHAR_SEC = 0.075;
/** A script with no spaces has wider characters, and more said in each. */
const WIDE_CHAR_SEC = 0.16;
const WIDE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/g;

/** Each synced line as the stretch of groove it is written along, starting
 *  where it is sung. `offsetMs` is both timing corrections, as the lyric clock
 *  adds them: it moves the clock, so here it moves the lines the other way. */
export function wallLines(lyrics: PublicLyricsPayload | null, offsetMs: number): WallLine[] {
  if (!lyrics?.synced) return [];
  const timed = lyrics.lines.filter((l): l is typeof l & { startMs: number } => l.startMs != null);
  const out: WallLine[] = [];
  timed.forEach((line, i) => {
    const text = line.text.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const gap = (timed[i + 1]?.startMs ?? line.startMs + 9000) - line.startMs;
    const wide = text.match(WIDE)?.length ?? 0;
    const read = (wide * WIDE_CHAR_SEC + (text.length - wide) * CHAR_SEC) * 1000;
    // The singing's pace, or the time it takes to read, whichever is longer,
    // and never into the next line.
    const run = Math.min(Math.max(lineSungMs(text, gap), read), gap - 150, LINE_SPAN * 1000);
    if (run < 250) return;
    out.push({ from: (line.startMs - offsetMs) / 1000, to: (line.startMs - offsetMs + run) / 1000, text });
  });
  return out;
}

/** The lines in the picture at `sec`: just sung, being sung, and on their way. */
export function linesNear(lines: readonly WallLine[], sec: number): Array<{ index: number; line: WallLine }> {
  const out: Array<{ index: number; line: WallLine }> = [];
  for (let index = 0; index < lines.length && out.length < 4; index++) {
    const line = lines[index] as WallLine;
    if (line.to > sec - 3 && line.from < sec + 14) out.push({ index, line });
  }
  return out;
}

/* ── Colour ────────────────────────────────────────────────────────── */

const chroma = (c: Rgb) => { const [, a, b] = toOklab(c); return Math.hypot(a, b); };
const COLOURFUL = 0.045;

/** The groove's two inks, quiet and loud: the sleeve's own colours where it has
 *  some, the theme's where it is grey. They are lit from inside, so each is
 *  brought to one brightness, and kept far enough apart to tell a verse from a
 *  chorus. */
export function grooveInks(cover: { vibrant: Rgb | null; average: Rgb | null }, theme: { accent: Rgb; accent2: Rgb }): { quiet: Rgb; loud: Rgb } {
  const own = cover.vibrant && chroma(cover.vibrant) >= COLOURFUL ? cover.vibrant : theme.accent;
  const [, la, lb] = toOklab(own);
  const lc = Math.hypot(la, lb) || 1;
  const strength = clamp(lc, 0.13, 0.2) / lc;
  const loud: [number, number, number] = [0.7, la * strength, lb * strength];
  const away = (c: Rgb | null) => {
    if (!c) return null;
    const [, a, b] = toOklab(c);
    const n = Math.hypot(a, b);
    if (n < COLOURFUL) return null;
    const cos = (a * loud[1] + b * loud[2]) / (n * Math.hypot(loud[1], loud[2]));
    return cos < 0.6 ? [(a / n) * 0.11, (b / n) * 0.11] as const : null;
  };
  // With no second colour to take, the far side of the first.
  const turned = [-loud[1] * 0.6, -loud[2] * 0.6] as const;
  const [qa, qb] = away(cover.average) ?? away(theme.accent2) ?? turned;
  return { quiet: fromOklab([0.58, qa, qb]), loud: fromOklab(loud) };
}
