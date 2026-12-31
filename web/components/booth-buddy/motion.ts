// How DJ Doc moves: where a thing on the page is in degrees, and the springs
// that carry the figure there. The eyes go first, the head follows, the body
// comes a little way round after it, and the antenna lags behind the lot.
// Pure: time is passed in, so motion.test.ts can run it with no browser.

import { LOOKS, type BuddyMood, type Hands } from './looks';
import type { V3 } from './space';

/** Everything the drawing needs to stand the figure up one way. Degrees. */
export interface Pose {
  /** The whole figure on its platter: a spin. */
  turn: number;
  /** The head's own turn, nod and lean, on top of `turn`. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Where the eyes sit on the screen, each -1 to 1. */
  eyeX: number;
  eyeY: number;
  /** The antenna's sideways bend. */
  sway: number;
  hands: Hands;
}

export interface Gaze {
  yaw: number;
  pitch: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Past this the screen is too edge-on to read. */
export const MAX_YAW = 58;
const MAX_UP = 24;
/** Less far than up: the camera already looks down on it, which adds to it. */
const MAX_DOWN = -15;

/** How far in front of the page the figure's gaze lands, in px: what turns a
 *  distance across the page into an angle. */
const REACH = 300;

/** The turn that faces a point `dx`, `dy` px from the middle of the head
 *  (screen axes, so a positive dy is below it). */
export function gazeTo(dx: number, dy: number): Gaze {
  return {
    yaw: clamp((Math.atan2(dx, REACH) * 180) / Math.PI, -MAX_YAW, MAX_YAW),
    pitch: clamp((Math.atan2(-dy, REACH) * 180) / Math.PI, MAX_DOWN, MAX_UP),
  };
}

/** The still pose for a mood: what a server render, reduced motion and the
 *  small static sprite show. */
export function restPose(mood: BuddyMood, gaze: Gaze = { yaw: 0, pitch: 0 }): Pose {
  const look = LOOKS[mood] ?? LOOKS.content;
  const f = look.follows ?? 1;
  return {
    turn: 0,
    yaw: gaze.yaw * f,
    pitch: gaze.pitch * f + (look.nod ?? 0),
    roll: look.roll ?? 0,
    eyeX: clamp(gaze.yaw / MAX_YAW, -1, 1) * f,
    eyeY: clamp(-gaze.pitch / MAX_UP, -1, 1) * f,
    sway: 0,
    hands: look.hands,
  };
}

/** Seconds a bob should take at a tempo: two beats, on a tempo folded by
 *  octaves into 70–140 first, so a half- or double-time reading of the same
 *  song bobs the same. Null when there is no tempo. */
export function bobSeconds(bpm: number | null | undefined): number | null {
  if (!bpm || !Number.isFinite(bpm) || bpm <= 0) return null;
  let t = bpm;
  while (t < 70) t *= 2;
  while (t >= 140) t /= 2;
  return Math.round((120 / t) * 1000) / 1000;
}

interface Spring {
  x: number;
  v: number;
}

const SUBSTEP = 1 / 120;
/** A background tab's first frame back must not launch it. */
const MAX_DT = 1 / 20;

function pull(s: Spring, to: number, k: number, c: number, dt: number): void {
  s.v += (k * (to - s.x) - c * s.v) * dt;
  s.x += s.v * dt;
}

/** Degrees per second a flung spin loses its grip at and settles facing front. */
const COAST_FLOOR = 260;
/** Fastest a fling counts, so a trackpad flick isn't a blur. */
const MAX_SPIN = 1400;
/** This much turning in one go makes it dizzy. */
export const DIZZY_DEG = 720;

export class BuddyMotion {
  private yaw: Spring;
  private pitch: Spring;
  private roll: Spring;
  private eyeX: Spring;
  private eyeY: Spring;
  private sway: Spring = { x: 0, v: 0 };
  private turn: Spring = { x: 0, v: 0 };
  private hands: Spring[];
  private target: Pose;
  private held = false;
  private coasting = false;
  private turned = 0;

  constructor(mood: BuddyMood, gaze: Gaze) {
    const p = restPose(mood, gaze);
    const s = (x: number): Spring => ({ x, v: 0 });
    this.target = p;
    this.yaw = s(p.yaw);
    this.pitch = s(p.pitch);
    this.roll = s(p.roll);
    this.eyeX = s(p.eyeX);
    this.eyeY = s(p.eyeY);
    this.hands = p.hands.flatMap(h => h.map(s));
  }

  /** Where to look, wearing which mood. */
  aim(mood: BuddyMood, gaze: Gaze): void {
    this.target = restPose(mood, gaze);
  }

  /** Taken hold of: the figure turns with the hand until it is let go. */
  hold(): void {
    this.held = true;
    this.coasting = false;
    this.turned = 0;
    this.turn.v = 0;
  }

  drag(deg: number, dt: number): void {
    if (!this.held) return;
    this.turn.x += deg;
    this.turned += Math.abs(deg);
    const v = deg / Math.max(dt, SUBSTEP);
    this.turn.v = clamp(this.turn.v * 0.6 + v * 0.4, -MAX_SPIN, MAX_SPIN);
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    this.coasting = Math.abs(this.turn.v) > COAST_FLOOR;
  }

  /** Give the platter a shove, for a key press. */
  shove(degPerSec: number): void {
    if (!this.coasting) this.turned = 0;
    this.turn.v = clamp(this.turn.v + degPerSec, -MAX_SPIN, MAX_SPIN);
    this.coasting = true;
  }

  /** True once, when a spin has gone round far enough to be dizzy from. */
  takeDizzy(): boolean {
    if (this.held || this.turned < DIZZY_DEG) return false;
    this.turned = 0;
    return true;
  }

  /** A knock on the antenna. */
  twang(v: number): void {
    this.sway.v += v;
  }

  /** Advance by `dt` seconds; false once everything has come to rest. */
  step(dt: number): boolean {
    let left = Math.min(dt, MAX_DT);
    while (left > 0) {
      const h = Math.min(left, SUBSTEP);
      left -= h;
      this.tick(h);
    }
    if (!this.settled()) return true;
    this.rest();
    return false;
  }

  /** Close enough: land exactly, so what's left over can't add up. */
  private rest(): void {
    const t = this.target;
    const set = (s: Spring, x: number) => { s.x = x; s.v = 0; };
    set(this.yaw, t.yaw);
    set(this.pitch, t.pitch);
    set(this.roll, t.roll);
    set(this.eyeX, t.eyeX);
    set(this.eyeY, t.eyeY);
    set(this.sway, 0);
    set(this.turn, 0);
    this.hands.forEach((s, i) => set(s, t.hands[i < 3 ? 0 : 1][i % 3] ?? 0));
  }

  private tick(h: number): void {
    const t = this.target;
    pull(this.eyeX, t.eyeX, 320, 30, h);
    pull(this.eyeY, t.eyeY, 320, 30, h);
    pull(this.yaw, t.yaw, 110, 15, h);
    pull(this.pitch, t.pitch, 110, 15, h);
    pull(this.roll, t.roll, 90, 11, h);
    this.hands.forEach((s, i) => {
      pull(s, t.hands[i < 3 ? 0 : 1][i % 3] ?? 0, 130, 14, h);
    });
    if (this.coasting) {
      const d = this.turn.v * h;
      this.turn.x += d;
      this.turned += Math.abs(d);
      this.turn.v *= Math.exp(-1.5 * h);
      if (Math.abs(this.turn.v) < COAST_FLOOR) this.coasting = false;
    } else if (!this.held) {
      // Settle on the nearest front, carrying on the way it was going.
      const front = Math.round((this.turn.x + this.turn.v * 0.12) / 360) * 360;
      pull(this.turn, front, 60, 11, h);
    }
    // The antenna is a whip: the head's turning throws it the other way.
    const whip = clamp(-(this.yaw.v + this.turn.v * 0.5) * 0.035, -9, 9);
    pull(this.sway, whip, 240, 7, h);
  }

  private settled(): boolean {
    if (this.held || this.coasting) return false;
    const t = this.target;
    const near = (s: Spring, to: number, e: number) => Math.abs(s.x - to) < e && Math.abs(s.v) < e * 12;
    const front = Math.round(this.turn.x / 360) * 360;
    return (
      near(this.yaw, t.yaw, 0.2) && near(this.pitch, t.pitch, 0.2) && near(this.roll, t.roll, 0.2) &&
      near(this.eyeX, t.eyeX, 0.02) && near(this.eyeY, t.eyeY, 0.02) &&
      near(this.sway, 0, 0.1) && near(this.turn, front, 0.2) &&
      this.hands.every((s, i) => near(s, t.hands[i < 3 ? 0 : 1][i % 3] ?? 0, 0.1))
    );
  }

  pose(): Pose {
    const q = (v: number, step: number) => Math.round(v / step) * step;
    const hand = (i: number): V3 => [this.hands[i]!.x, this.hands[i + 1]!.x, this.hands[i + 2]!.x];
    return {
      turn: q(((this.turn.x % 360) + 360) % 360, 0.25),
      yaw: q(this.yaw.x, 0.25),
      pitch: q(this.pitch.x, 0.25),
      roll: q(this.roll.x, 0.25),
      eyeX: q(this.eyeX.x, 0.02),
      eyeY: q(this.eyeY.x, 0.02),
      sway: q(this.sway.x, 0.1),
      hands: [hand(0), hand(3)],
    };
  }
}
