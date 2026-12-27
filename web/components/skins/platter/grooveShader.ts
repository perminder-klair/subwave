// Platter's picture: the record, the arm and the table, drawn by one fragment
// shader from above and from down in the groove alike, so the camera's move
// between them never cuts. The sums behind its uniforms are in groove.ts.
//
// Lengths are in groove pitches and the origin is the needle's contact point.
// From far off the record is a plane whose shading knows the grooves; within a
// few pixels a pitch it is walked as a height field (`near`), which is what
// makes canyons of them. Every pixel's groove is found from its angle and
// distance round the spindle: how many turns from the needle's, and so when in
// the song it plays.

import { PLAIN_LEVEL } from './groove';

export const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const UNIFORM_NAMES = [
  'uRes', 'uShift', 'uArmDir', 'uEye', 'uAhead', 'uRight', 'uUp', 'uRecord', 'uBg', 'uQuiet', 'uLoud', 'uAccent',
  'uFov', 'uR', 'uOff', 'uSec', 'uLength', 'uTurn', 'uSeen', 'uK', 'uKick', 'uLevel', 'uSpin', 'uUnit', 'uArmLen',
  'uLift', 'uTip', 'uDark', 'uCool', 'uCut', 'uRadii', 'uSpan', 'uRows', 'uLines', 'uShape', 'uLabel', 'uWords',
] as const;

export const FRAGMENT = `#version 300 es
precision highp float;
#define TAU 6.2831853
uniform vec2 uRes, uShift, uArmDir;
uniform vec3 uEye, uAhead, uRight, uUp, uRecord, uBg, uQuiet, uLoud, uAccent;
uniform float uFov, uR, uOff, uSec, uLength, uTurn, uSeen, uK, uKick, uLevel, uSpin, uUnit, uArmLen;
uniform float uLift, uTip, uDark, uCool, uCut, uSpan, uRows;
uniform vec3 uRadii; // outermost groove, innermost, label
uniform vec3 uLines[4]; // from, to, row
uniform sampler2D uShape, uLabel, uWords;
out vec4 colour;

/* ── the grooves ── */
struct Groove { float h, side, sec, turns, level, depth, rr, on, u; };

float levelAt(float s) {
  if (s < 0.0 || s > uLength) return 0.0;
  return mix(${PLAIN_LEVEL}, texture(uShape, vec2(s / uLength, 0.5)).r, uCut);
}
Groove grooveAt(vec2 q) {
  Groove g;
  float x = uR + q.x;
  g.rr = length(vec2(x, q.y));
  // The distance from the needle's radius, summed without cancelling.
  float b = (2.0 * uR * q.x + dot(q, q)) / (g.rr + uR);
  float th = atan(q.y, x);
  g.u = b + uOff + th / TAU;
  float c = floor(g.u + 0.5);
  g.turns = -c;
  g.sec = uSec + g.turns * uTurn + th / TAU * uSeen;
  g.level = levelAt(g.sec);
  g.on = step(0.0, g.sec) * step(g.sec, uLength) * step(uRadii.y - 1.0, g.rr) * step(g.rr, uRadii.x + 1.0);
  float s = g.sec;
  float wave = (sin(s * 17.0) + 0.5 * sin(s * 39.0 + 1.3) + 0.2 * sin(s * 83.0)) * 0.026 * g.level;
  float along = th * uR;
  float live = c == 0.0 ? exp(-along * along * 0.5) * uKick * 0.05 * sin(s * 140.0) : 0.0;
  g.side = g.u - c - wave - live;
  g.depth = (0.72 + 0.36 * g.level) * g.on;
  float floorHalf = 0.05 + 0.11 * g.level;
  g.h = -g.depth * (1.0 - smoothstep(0.0, 1.0, clamp((abs(g.side) - floorHalf) / 0.2, 0.0, 1.0)));
  return g;
}
float heightAt(vec2 q) { return grooveAt(q).h; }

/* ── the light in the room ── */
vec3 room(vec3 d) {
  vec3 c = mix(uBg * 0.55, uBg, smoothstep(-0.1, 0.6, d.z));
  float lamp = smoothstep(0.10, 0.0, abs(d.x * 0.8 + d.y * 0.25 - 0.32)) * smoothstep(0.25, 0.7, d.z);
  return c * mix(0.75, 2.2, uDark) + lamp * mix(1.3, 0.75, uDark);
}

/* ── the arm: 1 the diamond, 2 bright metal, 3 black, 4 the accent ── */
float capsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r;
}
float box(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}
float drum(vec3 p, float r, float h) {
  vec2 d = vec2(length(p.xy) - r, abs(p.z) - h);
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}
vec2 nearer(vec2 a, vec2 b) { return a.x < b.x ? a : b; }
vec2 armAt(vec3 p) {
  p.z -= uLift;
  vec3 q = vec3(dot(p.xy, vec2(uArmDir.y, -uArmDir.x)), dot(p.xy, uArmDir), p.z);
  float z = q.z - uTip;
  float r = 0.04 + 0.21 * (1.0 - exp(-max(z, 0.0)));
  vec2 d = vec2((length(vec2(q.x, q.y - z * 0.12)) - r) * 0.93, 1.0);
  d.x = max(max(d.x, -z), z - 3.2);
  d.x = min(d.x, length(q - vec3(0.0, 0.0, uTip + 0.045)) - 0.045);
  // The collar that holds it, and the cantilever behind.
  vec3 ring = vec3(q.x, q.y - z * 0.12, z - 3.1);
  d = nearer(d, vec2(drum(ring, 0.34, 0.16) - 0.03, 2.0));
  d = nearer(d, vec2(capsule(q, vec3(0.0, 0.38, uTip + 3.0), vec3(0.0, 11.0, uTip + 5.6), 0.42), 2.0));
  // The head, skipped from afar: its parts are most of the arm's cost.
  vec3 h = q / uUnit;
  float reach = length(h - vec3(0.0, 0.085, 0.065)) - 0.125;
  if (reach > 0.05) d = nearer(d, vec2(reach * uUnit, 2.0));
  else {
    // The cartridge, its nose cut back towards the needle, and its guard.
    float body = box(h - vec3(0.0, 0.082, 0.052), vec3(0.016, 0.034, 0.014), 0.004);
    body = max(body, dot(h - vec3(0.0, 0.05, 0.046), normalize(vec3(0.0, -0.75, -0.66))));
    d = nearer(d, vec2(body * uUnit, 3.0));
    float guard = box(h - vec3(0.0, 0.066, 0.036), vec3(0.0115, 0.016, 0.004), 0.002);
    d = nearer(d, vec2(guard * uUnit, 4.0));
    // The shell it hangs from: a plate narrowing to the front, two screws
    // through it, and the lift for a finger.
    vec3 s = h - vec3(0.0, 0.092, 0.0755);
    float shell = box(s, vec3(0.0165 + 0.07 * clamp(s.y, -0.05, 0.03), 0.052, 0.0022), 0.0022);
    shell = min(shell, capsule(h, vec3(0.018, 0.06, 0.076), vec3(0.040, 0.044, 0.083), 0.0026));
    shell = min(shell, capsule(h, vec3(0.040, 0.044, 0.083), vec3(0.054, 0.042, 0.092), 0.0026));
    d = nearer(d, vec2(shell * 0.9 * uUnit, 2.0));
    vec3 k = vec3(abs(h.x) - 0.0095, h.y - 0.085, h.z - 0.0805);
    d = nearer(d, vec2(drum(k, 0.0042, 0.002) * uUnit, 3.0));
    d = nearer(d, vec2(box(h - vec3(0.0, 0.138, 0.0815), vec3(0.0125, 0.010, 0.0085), 0.003) * uUnit, 3.0));
  }
  d = nearer(d, vec2(capsule(q, vec3(0.0, 0.14, 0.085) * uUnit, vec3(0.0, uArmLen, 0.1 * uUnit), 0.0115 * uUnit), 2.0));
  // The pivot and the weight behind it.
  vec3 v = (q - vec3(0.0, uArmLen, 0.0)) / uUnit;
  d = nearer(d, vec2(drum(v - vec3(0.0, 0.0, 0.025), 0.082, 0.05) * uUnit, 2.0));
  d = nearer(d, vec2(drum(v - vec3(0.0, 0.0, 0.10), 0.046, 0.045) * uUnit, 3.0));
  d = nearer(d, vec2((max(length(v.xz - vec2(0.0, 0.1)) - 0.046, abs(v.y - 0.17) - 0.055)) * uUnit, 3.0));
  return d;
}
vec3 armNormal(vec3 p, float e) {
  vec2 k = vec2(1.0, -1.0);
  return normalize(k.xyy * armAt(p + k.xyy * e).x + k.yyx * armAt(p + k.yyx * e).x
    + k.yxy * armAt(p + k.yxy * e).x + k.xxx * armAt(p + k.xxx * e).x);
}
float armShade(vec3 p, vec3 l) {
  float s = 1.0, t = 0.6;
  for (int i = 0; i < 16; i++) {
    float d = armAt(p + l * t).x;
    s = min(s, 6.0 * d / t + 0.15);
    t += clamp(d, 0.4, uUnit * 0.06);
    if (s < 0.02 || t > uUnit * 0.3) break;
  }
  return clamp(s, 0.0, 1.0);
}

void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - uRes) / uRes.y - uShift * vec2(uRes.x / uRes.y, 1.0);
  vec3 rd = normalize(uAhead + uFov * (uv.x * uRight + uv.y * uUp));
  float pix = uFov * 2.0 / uRes.y;
  vec3 light = normalize(vec3(-0.35, 0.45, 0.85));
  vec3 col = uBg;
  float best = 1e9;

  float ta = 0.0;
  vec2 arm = vec2(1.0);
  bool onArm = false;
  for (int i = 0; i < 70; i++) {
    vec3 p = uEye + rd * ta;
    arm = armAt(p);
    if (arm.x < max(0.0015, ta * pix * 0.6)) { onArm = true; break; }
    ta += arm.x * 0.95;
    if (ta > uUnit * 7.0 || (rd.z < 0.0 && p.z < -uUnit * 0.1)) break;
  }

  /* the table */
  float table = -0.07 * uUnit;
  if (rd.z < -1e-4) {
    float t = (table - uEye.z) / rd.z;
    vec3 p = uEye + rd * t;
    vec2 c = p.xy + vec2(uR, 0.0);
    float height = max(0.0, uRecord.z - table);
    float away = length(c - uRecord.xy + light.xy / light.z * height) - uUnit;
    float soft = 0.06 * uUnit + height * 0.5;
    float shade = 1.0 - smoothstep(-soft, soft, away);
    float glow = exp(-max(0.0, length(c) - uUnit) / (0.35 * uUnit));
    vec3 top = mix(uBg, mix(uQuiet, uLoud, 0.6), glow * mix(0.13, 0.16, uDark) * (0.75 + 0.5 * uLevel));
    top *= 1.0 - shade * mix(0.42, 0.7, uDark);
    if (uK < 0.9) top *= mix(0.62, 1.0, armShade(p, light));
    // The room has no far wall: the table fades into the page.
    col = mix(top, uBg, smoothstep(3.0, 8.0, t / uUnit));
    best = t;
  }

  /* the record */
  vec3 ro = uEye - uRecord;
  bool inside = ro.z < 0.02;
  bool hit = false;
  float t = 0.0;
  vec3 p = vec3(0.0);
  if (!inside && rd.z < -1e-4) { t = -ro.z / rd.z; hit = true; p = ro + rd * t; }
  if (inside || (hit && t * pix < 0.14)) {
    hit = false;
    if (!inside) t = max(0.0, (0.01 - ro.z) / rd.z);
    float before = t;
    for (int i = 0; i < 170; i++) {
      p = ro + rd * t;
      if (p.z > 0.03 && rd.z >= 0.0) break;
      float d = p.z - heightAt(p.xy);
      if (d < 0.002 + t * pix * 0.5) { hit = true; break; }
      before = t;
      t += max(d * 0.2, 0.004 + t * 0.003);
      if (t > 90.0) break;
    }
    if (hit) {
      float a = before, b = t;
      for (int i = 0; i < 6; i++) {
        float m = 0.5 * (a + b);
        p = ro + rd * m;
        if (p.z < heightAt(p.xy)) b = m; else a = m;
      }
      t = b;
      p = ro + rd * t;
    } else if (rd.z < -1e-4 && t >= 90.0) {
      t = max(t, -ro.z / rd.z);
      p = ro + rd * t;
      hit = true;
    }
  }
  Groove g = grooveAt(p.xy);
  // Taken outside every branch: a derivative inside one is undefined.
  float wall = (p.z + 0.62) / 0.56;
  vec2 dSec = clamp(vec2(dFdx(g.sec), dFdy(g.sec)) / uSpan, -0.02, 0.02);
  vec2 dWall = clamp(vec2(dFdx(wall), dFdy(wall)) / uRows, -0.01, 0.01);
  if (hit && g.rr < uUnit) {
    vec2 out2 = normalize(vec2(uR + p.x, p.y));
    vec3 along = vec3(-out2.y, out2.x, 0.0);
    float seen = 1.0 - smoothstep(0.10, 0.55, t * pix * 1.4);
    float e = max(0.004, t * pix * 1.3);
    vec3 n = vec3(0.0, 0.0, 1.0);
    if (seen > 0.01) {
      float hx = heightAt(p.xy + vec2(e, 0.0)) - heightAt(p.xy - vec2(e, 0.0));
      float hy = heightAt(p.xy + vec2(0.0, e)) - heightAt(p.xy - vec2(0.0, e));
      n = normalize(vec3(-hx * seen, -hy * seen, 2.0 * e));
    }
    vec3 v = -rd;
    float far = 1.0 - uK;
    vec3 ink = mix(uQuiet, uLoud, smoothstep(0.25, 0.85, g.level));
    float age = uSec - g.sec;
    float played = smoothstep(-0.02, 0.02, age);
    float heat = played * exp(-max(age, 0.0) / uCool);

    // Vinyl: near black, a clear reflection off each face, and the bow tie of
    // light that grooves throw.
    float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
    vec3 c = vec3(0.012, 0.0115, 0.012) + room(reflect(rd, n)) * fresnel * mix(0.22 + 0.3 * seen, 0.75, uK);
    c += max(dot(n, light), 0.0) * 0.02;
    float th = dot(along, normalize(light + v));
    float bow = pow(max(0.0, 1.0 - th * th), 90.0);
    float th2 = dot(along, normalize(normalize(vec3(0.75, -0.35, 0.6)) + v));
    float bow2 = pow(max(0.0, 1.0 - th2 * th2), 140.0);
    float line = mix(1.0, 0.55 + 0.9 * smoothstep(0.5, 0.0, abs(abs(g.side) - 0.25) * 2.0), seen);
    c += g.on * far * line * (bow * 0.34 + bow2 * 0.18) * (0.45 + 0.75 * g.level) * mix(vec3(1.0), ink * 1.6, 0.35);
    c += (1.0 - g.on) * far * (bow * 0.10 + bow2 * 0.05);
    // The song's shape, there to read before it plays, and warm where it has.
    c += g.on * far * line * pow(g.level, 1.7) * mix(vec3(0.05, 0.049, 0.048), ink * mix(0.12, 0.42, played), 0.8);
    c += g.on * ink * heat * line * far * (0.5 + 0.9 * g.level) * (1.0 + 0.8 * uKick);

    if (uK > 0.02) {
      // Down in it: the needle's own light, and the groove cooling behind it.
      vec3 to = vec3(0.0, 0.02, -0.32) - p;
      float d2 = dot(to, to);
      float lit = max(dot(n, to / sqrt(d2)), 0.0);
      float own = exp(-abs(g.u) * 1.1);
      float deep = smoothstep(0.0, -0.45, p.z);
      vec3 hot = mix(uLoud, vec3(1.0, 0.93, 0.8), 0.35);
      c += uK * step(uLift, 1.0) * hot * (lit * 0.9 + 0.12) * (0.55 + 0.9 * uKick) * 1.1 / (0.35 + d2 * 1.5) * own;
      c += uK * ink * heat * 0.34 * deep * g.on * own;
      c += uK * ink * played * 0.03 * (1.0 + 2.0 * g.level) * deep;
      // The sky down the walls, so the way ahead reads.
      c += uK * uBg * mix(0.085, 0.05, uDark) * max(0.0, n.z * 0.6 + abs(n.x) * 0.55) * (1.0 - 0.35 * deep);
      // The words, on the wall that faces the camera.
      float row = -1.0, x = 0.0;
      for (int i = 0; i < 4; i++) {
        if (uLines[i].z >= 0.0 && g.sec >= uLines[i].x && g.sec < uLines[i].y + 0.05) {
          x = (g.sec - uLines[i].x) / uSpan;
          row = uLines[i].z;
        }
      }
      if (row >= 0.0 && g.side < 0.0 && g.turns == 0.0 && wall > 0.0 && wall < 1.0) {
        float word = textureGrad(uWords, vec2(x, (row + 1.0 - wall) / uRows), vec2(dSec.x, -dWall.x), vec2(dSec.y, -dWall.y)).r * uK;
        vec3 sung = mix(vec3(1.0, 0.97, 0.9), ink, 0.12) * (1.0 + 0.25 * uKick) * mix(0.62, 1.0, exp(-max(age, 0.0) * 0.5));
        vec3 coming = mix(uBg, vec3(1.0), 0.3) * 0.3;
        c = mix(c, mix(coming, sung, smoothstep(-0.03, 0.05, age)), word * 0.95);
      }
    }

    float lr = g.rr / uRadii.z;
    if (lr < 1.0) {
      vec2 q = vec2(uR + p.x, p.y) / uRadii.z;
      float s = sin(uSpin), k = cos(uSpin);
      q = mat2(k, s, -s, k) * q;
      vec3 print = textureLod(uLabel, q * 0.5 * vec2(1.0, -1.0) + 0.5, max(0.0, log2(t * pix / uRadii.z * 256.0))).rgb;
      c = print * 0.95 + bow * 0.05;
      c = mix(c, vec3(0.02), smoothstep(0.985, 1.0, lr));
      c = mix(vec3(0.72), c, smoothstep(0.035, 0.045, lr));
    }
    c += smoothstep(0.012, 0.0, 1.0 - g.rr / uUnit) * (0.08 + 0.25 * bow);
    vec3 haze = mix(uBg, mix(uQuiet, uLoud, 0.7), mix(0.05, 0.28, uDark)) * mix(0.97, 1.5, uDark);
    c = mix(c, haze, smoothstep(0.6, 1.0, uK) * (1.0 - exp(-pow(t * 0.055, 2.0))));
    if (uK < 0.95) c *= mix(0.38, 1.0, armShade(p + uRecord, light));
    float edge = clamp((uUnit - g.rr) / (t * pix * 1.5), 0.0, 1.0);
    col = mix(col, c, edge);
    if (edge > 0.5) best = t;
  }

  if (onArm && ta < best + 0.001) {
    vec3 q = uEye + rd * ta;
    vec3 n = armNormal(q, max(0.004, ta * pix));
    float fresnel = pow(1.0 - max(dot(n, -rd), 0.0), 4.0);
    vec3 r = reflect(rd, n);
    float lit = max(dot(n, light), 0.0);
    float shine = max(dot(r, light), 0.0);
    if (arm.y < 1.5) {
      float up = clamp((q.z - uLift - uTip) / 2.6, 0.0, 1.0);
      vec3 hot = mix(uLoud, vec3(1.0, 0.95, 0.88), 0.5) * (1.5 + 1.6 * uKick) * exp(-up * 3.4) * step(uLift, 1.0);
      // Clear at its middle and dark towards its sides, as a cut stone is.
      float round = max(dot(n, -rd), 0.0);
      hot *= mix(0.35, 1.15, round * round);
      vec3 stone = vec3(0.42, 0.43, 0.47) * (0.12 + 0.6 * lit) * mix(0.35, 1.0, round) + room(r) * (0.10 + 0.8 * fresnel);
      col = mix(vec3(0.5, 0.52, 0.55) * (0.3 + 0.6 * lit), hot + stone, uK);
    } else if (arm.y < 2.5) {
      col = vec3(0.62, 0.60, 0.57) * (0.22 + 0.62 * lit) + room(r) * (0.28 + 0.6 * fresnel) + pow(shine, 30.0) * 0.7;
    } else if (arm.y < 3.5) {
      col = vec3(0.035, 0.033, 0.032) * (1.0 + 3.0 * lit) + room(r) * (0.06 + 0.5 * fresnel) + pow(shine, 40.0) * 0.25;
    } else {
      col = uAccent * (0.4 + 0.7 * lit) + room(r) * (0.05 + 0.4 * fresnel) + pow(shine, 40.0) * 0.3;
    }
    col += uK * uLoud * (0.25 + 0.5 * uKick) * max(0.0, -n.z) * exp(-max(q.z, 0.0) * 0.22);
    col = mix(col, uBg, uK * (1.0 - exp(-ta * ta * 0.00016)));
  }

  /* the glow round the contact point */
  if (uK > 0.02 && uLift < 1.0) {
    vec3 d = vec3(0.0, 0.0, uTip + 0.05) - uEye;
    float z = dot(d, uAhead);
    if (z > 0.0) {
      float r = length(uv - vec2(dot(d, uRight), dot(d, uUp)) / z / uFov);
      float clear = min(best, onArm ? ta : 1e9) < z - 0.25 ? 0.12 : 1.0;
      col += uK * clear * mix(uLoud, vec3(1.0), 0.3) * (0.5 + 0.8 * uKick) * (0.006 / (r * r + 0.012) + 0.10 * exp(-r * 2.2));
    }
  }
  col = mix(col, 1.0 - exp(-col * 1.35), smoothstep(0.75, 1.4, max(col.r, max(col.g, col.b))) * 0.8);
  // A grain finer than a colour step, or the dark theme's glow bands.
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  colour = vec4(col + grain * 0.012, 1.0);
}`;
