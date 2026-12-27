// Focus mode's page, the pure half: the record's grooves go on past its rim and
// over the whole page, as thin still lines in the theme's ink. A low hit leaves
// the rim as one soft ring and runs outward along them, fading as it goes.
// RecordGrooves.tsx owns the canvas.
//
// It is a background, and has to stay one. An earlier cut drew every note at its
// own angle, turning with the record and in two colours: it was lively, and it
// pulled the eye off the song and its words. So the rings are whole, nothing
// here turns, and a ring is only a little darker than the page's own lines.
//
// The lines lie in the record's own plane. Tip the record and the page tips
// with it, by the same matrix and the same eye as the dial's CSS.

import { REACH } from '../../stem-dial/geometry';
import type { Rgb } from '@/lib/theme-rgb';
import { lightness, mix } from '@/lib/theme-rgb';

/** Moments kept, a power of two, and how many are cut a second: so how long a
 *  ring stays on the page. */
export const MOMENTS = 256;
export const CUT_RATE = 40;
export const SPAN_SEC = MOMENTS / CUT_RATE;

/** The dial's box to its record's edge, and its CSS perspective (2.4 boxes), both
 *  in record radii. */
export const BOX_TO_RADIUS = 100 / (2 * REACH);
export const EYE = 2.4 / BOX_TO_RADIUS;

export type Triple = readonly [number, number, number];

const colourful = ([r, g, b]: Rgb) => {
  const top = Math.max(r, g, b);
  return top === 0 ? 0 : (top - Math.min(r, g, b)) / top;
};

/** The ink a ring takes: the cover's own colour, or the theme's second accent for
 *  a grey cover, darkened (or lightened) until it stands clear of the page. */
export function ringInk(cover: Rgb | null, theme: { bg: Rgb; ink: Rgb; accent2: Rgb }): Rgb {
  const own = cover && colourful(cover) >= 0.25 ? cover : theme.accent2;
  let ink = own;
  for (let t = 0.2; t <= 1 && Math.abs(lightness(ink) - lightness(theme.bg)) < 0.3; t += 0.2) ink = mix(own, theme.ink, t);
  return ink;
}

/** The canvas's size for a box, in real pixels: the lines are fine, so it is
 *  drawn sharp, up to a count a small GPU can fill sixty times a second. */
export function grooveSize(w: number, h: number, ratio: number, most: number): number {
  if (!(w > 0 && h > 0)) return 0;
  return Math.min(Math.max(1, ratio), 2, Math.sqrt(most / (w * h)));
}

/** A point of the record's plane, in radii, as the eye sees it, and null when
 *  it is behind the eye. The shader runs this backwards. */
export function onScreen(m: { x: Triple; y: Triple }, x: number, y: number): [number, number] | null {
  const z = m.x[2] * x + m.y[2] * y;
  if (EYE - z <= 0) return null;
  const s = EYE / (EYE - z);
  return [s * (m.x[0] * x + m.y[0] * y), s * (m.x[1] * x + m.y[1] * y)];
}

/** `onScreen` backwards, as the shader does it. */
export function onRecord(m: { x: Triple; y: Triple }, sx: number, sy: number): [number, number] | null {
  const a = EYE * m.x[0] + sx * m.x[2];
  const b = EYE * m.y[0] + sx * m.y[2];
  const c = EYE * m.x[1] + sy * m.x[2];
  const e = EYE * m.y[1] + sy * m.y[2];
  const det = a * e - b * c;
  if (Math.abs(det) < 1e-6) return null;
  const x = (EYE * (sx * e - b * sy)) / det;
  const y = (EYE * (a * sy - c * sx)) / det;
  return EYE - (m.x[2] * x + m.y[2] * y) > 0 ? [x, y] : null;
}

export const FLAT: { x: Triple; y: Triple } = { x: [1, 0, 0], y: [0, 1, 0] };

export const UNIFORM_NAMES = [
  'uRes', 'uCentre', 'uRadius', 'uX', 'uY', 'uHead', 'uLate', 'uKick', 'uInk', 'uRing', 'uGlow', 'uWords', 'uLyrics',
] as const;

export const VERTEX = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

export const FRAGMENT = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform vec2 uCentre;   // of the record, in pixels from the top left
uniform float uRadius;  // of the record, in pixels
uniform vec3 uX;        // the record's matrix, a column for each of its axes
uniform vec3 uY;
uniform sampler2D uPast;
uniform float uHead;    // the newest moment's place
uniform float uLate;    // seconds since it was cut
uniform float uKick;
uniform vec3 uInk, uRing, uGlow;
uniform vec4 uWords;    // boxes kept quiet, left top right bottom in pixels
uniform vec4 uLyrics;
out vec4 frag;

const float EYE = ${EYE.toFixed(4)};
const float MOMENTS = ${MOMENTS.toFixed(1)};
const float CUT_RATE = ${CUT_RATE.toFixed(1)};
const float SPAN = ${SPAN_SEC.toFixed(4)};
const float SEC_PER_RADIUS = 2.4;
const float LINES = 17.0;  // to a radius

float inside(vec4 box, vec2 p, float soft) {
  if (box.z <= box.x) return 0.0;
  vec2 d = max(box.xy - p, p - box.zw);
  return 1.0 - smoothstep(0.0, soft, length(max(d, 0.0)));
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 s = (px - uCentre) / uRadius;

  // From the screen back to the record's plane (onRecord in grooves.ts).
  float a = EYE * uX.x + s.x * uX.z;
  float b = EYE * uY.x + s.x * uY.z;
  float c = EYE * uX.y + s.y * uX.z;
  float e = EYE * uY.y + s.y * uY.z;
  float det = a * e - b * c;
  vec2 p = EYE * vec2(s.x * e - b * s.y, a * s.y - c * s.x) / (abs(det) < 1e-6 ? 1e-6 : det);
  bool behind = EYE - (uX.z * p.x + uY.z * p.y) <= 0.0;
  float r = length(p);

  // The rim is now, and further out is longer ago.
  float age = max(0.0, r - 1.0) * SEC_PER_RADIUS;
  float at = uHead - max(0.0, age - uLate) * CUT_RATE;
  float hit = texture(uPast, vec2((at + 0.5) / MOMENTS, 0.5)).r
    * smoothstep(0.0, 0.1, age) * (1.0 - smoothstep(0.15, 0.95, age / SPAN));

  // One line to each groove; a ring passing through lifts it and thickens it.
  float groove = (r + 0.011 * hit) * LINES;
  float wide = fwidth(groove);
  float width = 0.032 + 0.032 * hit;
  float off = abs(fract(groove) - 0.5);
  float line = 1.0 - smoothstep(width - 0.6 * wide, width + 0.6 * wide, off);
  // Too fine to draw, near the horizon of a tipped page: their even tone.
  line = mix(line, 2.0 * width, smoothstep(0.35, 0.9, wide));

  float page = smoothstep(0.995, 1.01, r) * (1.0 - smoothstep(1.8, 4.6, r));
  float quiet = 1.0 - max(0.95 * inside(uWords, px, 0.3 * uRadius), 0.85 * inside(uLyrics, px, 0.8 * uRadius));
  float lines = line * page * quiet * (0.115 + 0.19 * hit);
  vec3 col = mix(uInk, uRing, smoothstep(0.1, 0.7, hit));

  // The kick warms the page round the rim. It lies in the plane too.
  float halo = 0.15 * uKick * exp(-6.0 * max(0.0, r - 1.0)) * smoothstep(0.97, 1.0, r) * quiet;
  // Dithered, because a ramp this faint shows its steps.
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  halo = max(0.0, halo + min(halo, 0.02) * grain);

  float alpha = lines + halo * (1.0 - lines);
  frag = behind ? vec4(0.0) : vec4(lines * col + halo * (1.0 - lines) * uGlow, alpha);
}
`;
