// Unfocus mode's pure half: the shader, and the few numbers the canvas feeds
// it. DriftUnfocus.tsx owns the WebGL context and the frame loop.
//
// The picture is one fragment shader over the whole page: a point is folded
// through a breathing kaleidoscope, warped a few times by sines of itself,
// and the field that comes out picks a colour. The colours are the cover's
// two (the same pair the washes use) and the theme's accent, pushed halfway
// to a full rainbow that turns with the field, so a grey sleeve still trips
// and a red one still reads as red.
//
// The page's type stays on top, so the picture keeps to the theme's side of
// the lightness scale: dimmed on a dark theme, lifted to pastel on a light
// one (uDark). Never paint it at full range: ink on a bright yellow is gone.

export type Rgb01 = readonly [number, number, number];

/** `rgb(r, g, b)`, as useCoverColors writes it, to 0..1 channels. */
export function parseRgb(css: string | null | undefined): Rgb01 | null {
  if (!css) return null;
  const m = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/.exec(css.trim());
  if (!m) return null;
  const ch = (s: string | undefined) => Math.max(0, Math.min(1, Number(s) / 255));
  return [ch(m[1]), ch(m[2]), ch(m[3])];
}

/** Frame-rate independent easing toward a target; `rate` is per second. */
export function ease(from: number, to: number, rate: number, dt: number): number {
  return from + (to - from) * (1 - Math.exp(-rate * dt));
}

export interface Levels {
  /** The low end, 0..1. */
  bass: number;
  /** Everything, 0..1. */
  level: number;
}

/** Bass and overall level from one getByteFrequencyData frame. */
export function levelsFromBins(bins: Uint8Array): Levels {
  const n = bins.length;
  if (n === 0) return { bass: 0, level: 0 };
  // The analyser's bins are linear in frequency, so the kick lives in the
  // first few and most of the rest is air: weigh the lower half for "level".
  const low = Math.max(2, n >> 5);
  const body = Math.max(low, n >> 1);
  let b = 0;
  let l = 0;
  for (let i = 0; i < body; i++) {
    const v = bins[i] ?? 0;
    if (i < low) b += v;
    l += v;
  }
  return { bass: b / (low * 255), level: Math.min(1, (l / (body * 255)) * 1.6) };
}

/** Where the analyser can't be read (iOS, a WebKit build that returns zeros):
 *  a pulse at the track's tempo, so the picture still moves to a song. */
export function syntheticLevels(seconds: number, bpm: number | null | undefined): Levels {
  const tempo = bpm && bpm >= 40 && bpm <= 240 ? bpm : 96;
  const phase = (seconds * tempo) / 60;
  const kick = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * phase), 6);
  return { bass: 0.15 + 0.4 * kick, level: 0.4 + 0.08 * Math.sin(seconds * 0.7) };
}

/** The canvas's backing size for a box: the picture is all soft gradients,
 *  so it is drawn small and stretched (the washes' trick, see
 *  Drift.module.css), which is what keeps an iPad at frame rate. */
export function backingSize(cssW: number, cssH: number, longSide = 560): [number, number] {
  const long = Math.max(cssW, cssH);
  if (long <= 0) return [0, 0];
  const scale = Math.min(1, longSide / long);
  return [Math.max(1, Math.round(cssW * scale)), Math.max(1, Math.round(cssH * scale))];
}

export const VERTEX_SHADER = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 uRes;
uniform float uTime;
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uC;
uniform float uDark;
uniform float uBass;
uniform float uLevel;

const float TAU = 6.2831853;

mat2 rot(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y);
  float t = uTime;
  float r = length(p);

  // The kaleidoscope: fold the angle into one of six mirrored wedges, and
  // breathe between the folded and the plain page so it never sits as a
  // fixed mandala.
  float seg = TAU / 6.0;
  float a = atan(p.y, p.x) + t * 0.05;
  a = abs(mod(a, seg) - 0.5 * seg);
  vec2 folded = r * vec2(cos(a), sin(a));
  float fold = 0.5 + 0.5 * sin(t * 0.11);
  vec2 q = mix(p * rot(t * 0.03), folded, 0.25 + 0.75 * fold);

  // Warp the point by sines of itself, each pass tighter and turned.
  q *= 1.6;
  float amp = 0.55 + 0.35 * uBass;
  float f = 1.3;
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    q += amp * vec2(
      sin(q.y * f + t * 0.31 + fi * 1.7),
      cos(q.x * f - t * 0.27 + fi * 2.3)
    ) / f;
    q = q * rot(0.7 + 0.05 * sin(t * 0.13 + fi));
    f *= 1.35;
  }

  // Rings running out from the centre, pushed by the low end.
  float rings = sin(r * 9.0 - t * 0.9 - uBass * 2.5);
  float field = sin(q.x * 1.5 + t * 0.2) + sin(q.y * 1.7 - t * 0.17) + 0.6 * rings;
  float h = field * 0.22 + r * 0.35 - t * 0.04;

  // The cover's colours, taken in turn around the field...
  vec3 w = 0.5 + 0.5 * cos(TAU * (h + vec3(0.0, 0.333, 0.667)));
  w = w * w + 0.02;
  vec3 cover = (uA * w.x + uB * w.y + uC * w.z) / (w.x + w.y + w.z);
  // ...and the whole wheel turning through them.
  vec3 wheel = 0.5 + 0.5 * cos(TAU * (h * 1.6 + t * 0.02 + vec3(0.0, 0.333, 0.667)));
  vec3 col = mix(cover, wheel, 0.55);

  // Saturate, then an oil-film sheen along the field's contours.
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = clamp(mix(vec3(luma), col, 1.55), 0.0, 1.0);
  float sheen = pow(0.5 + 0.5 * sin(field * 5.0 + t * 0.4), 6.0);
  col += sheen * (0.10 + 0.14 * uLevel);
  col *= 0.9 + 0.2 * uLevel;
  col = clamp(col, 0.0, 1.0);

  // Keep to the theme's side of the lightness scale (see the file header).
  vec3 dark = pow(col, vec3(1.25)) * 0.66;
  vec3 light = 1.0 - (1.0 - col) * 0.5;
  col = mix(light, dark, uDark);

  // A grain of dither: the picture is stretched, and smooth ramps band.
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) / 200.0;

  gl_FragColor = vec4(col, 1.0);
}
`;
