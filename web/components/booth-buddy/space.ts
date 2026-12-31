// The 3D space DJ Doc stands in. Unlike the fixed 30° isometric kit
// (components/iso/geometry.ts), everything here can turn: a part is placed in
// its own space, rotated by a 3×3 matrix and dropped onto the screen
// orthographically. No perspective, on purpose: without it every flat face is
// an exact affine image of itself, so a face's artwork is laid out in plain 2D
// and one SVG matrix puts it on the turning box.
//
// Space is x right, y up, z towards the viewer. The screen is x right, y down.
// Pure data, no React.

export type V3 = readonly [number, number, number];
/** Column-major: the images of the x, y and z axes. */
export type M3 = readonly [V3, V3, V3];

const rad = (deg: number) => (deg * Math.PI) / 180;
export const r2 = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return n === 0 ? 0 : n; // no "-0" in a path
};

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export const apply = (m: M3, v: V3): V3 => [
  m[0][0] * v[0] + m[1][0] * v[1] + m[2][0] * v[2],
  m[0][1] * v[0] + m[1][1] * v[1] + m[2][1] * v[2],
  m[0][2] * v[0] + m[1][2] * v[1] + m[2][2] * v[2],
];

/** a after b. */
export const mul = (a: M3, b: M3): M3 => [apply(a, b[0]), apply(a, b[1]), apply(a, b[2])];

/** Turn about the vertical: positive faces the viewer's right. */
export const yawM = (deg: number): M3 => {
  const c = Math.cos(rad(deg));
  const s = Math.sin(rad(deg));
  return [[c, 0, -s], [0, 1, 0], [s, 0, c]];
};

/** Nod: positive looks up. */
export const pitchM = (deg: number): M3 => {
  const c = Math.cos(rad(deg));
  const s = Math.sin(rad(deg));
  return [[1, 0, 0], [0, c, -s], [0, s, c]];
};

/** Lean: positive tips to the viewer's right. */
export const rollM = (deg: number): M3 => {
  const c = Math.cos(rad(deg));
  const s = Math.sin(rad(deg));
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
};

/** A placed part: rotation, then an offset in the space it stands in. */
export interface Frame {
  m: M3;
  o: V3;
}

export const at = (f: Frame, v: V3): V3 => add(apply(f.m, v), f.o);

/** Drop a point onto the screen. */
export const flat = (p: V3): [number, number] => [r2(p[0]), r2(-p[1])];
export const screen = (f: Frame, v: V3): [number, number] => flat(at(f, v));

export const line = (pts: ReadonlyArray<readonly [number, number]>) => `M${pts.map(p => p.join(' ')).join('L')}`;

/** The SVG matrix that lays 2D artwork on the plane at `o` spanned by u, v. */
export const plane = (f: Frame, o: V3, u: V3, v: V3): string => {
  const U = apply(f.m, u);
  const V = apply(f.m, v);
  const O = at(f, o);
  return `matrix(${[U[0], -U[1], V[0], -V[1], O[0], -O[1]].map(n => Math.round(n * 1e4) / 1e4).join(' ')})`;
};

/** Light from the upper left, over the viewer's shoulder. */
const LIGHT: V3 = [-0.46, 0.7, 0.55];
const LIGHT_LEN = Math.hypot(...LIGHT);

/** How lit a face is: 1 faces the lamp, -1 faces away. */
export const lit = (n: V3) => (n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) / LIGHT_LEN;

export type Side = 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom';

export interface Face {
  side: Side;
  /** SVG matrix: draw a w × h artwork from its top-left corner. */
  t: string;
  w: number;
  h: number;
  lit: number;
}

export interface Box {
  /** Centre, in the frame's space. */
  c: V3;
  /** Half extents. */
  h: V3;
}

const SIDES: ReadonlyArray<{ side: Side; n: V3; o: (h: V3) => V3; u: V3; v: V3; wh: (h: V3) => [number, number] }> = [
  { side: 'front', n: [0, 0, 1], o: h => [-h[0], h[1], h[2]], u: [1, 0, 0], v: [0, -1, 0], wh: h => [h[0] * 2, h[1] * 2] },
  { side: 'back', n: [0, 0, -1], o: h => [h[0], h[1], -h[2]], u: [-1, 0, 0], v: [0, -1, 0], wh: h => [h[0] * 2, h[1] * 2] },
  { side: 'right', n: [1, 0, 0], o: h => [h[0], h[1], h[2]], u: [0, 0, -1], v: [0, -1, 0], wh: h => [h[2] * 2, h[1] * 2] },
  { side: 'left', n: [-1, 0, 0], o: h => [-h[0], h[1], -h[2]], u: [0, 0, 1], v: [0, -1, 0], wh: h => [h[2] * 2, h[1] * 2] },
  { side: 'top', n: [0, 1, 0], o: h => [-h[0], h[1], -h[2]], u: [1, 0, 0], v: [0, 0, 1], wh: h => [h[0] * 2, h[2] * 2] },
  { side: 'bottom', n: [0, -1, 0], o: h => [-h[0], -h[1], h[2]], u: [1, 0, 0], v: [0, 0, -1], wh: h => [h[0] * 2, h[2] * 2] },
];

/** A face seen this close to edge-on is dropped: its matrix is nearly singular. */
const EDGE_ON = 0.02;

/** The faces of a box turned towards the viewer, never more than three. */
export function facesOf(f: Frame, b: Box): Face[] {
  const out: Face[] = [];
  for (const s of SIDES) {
    const n = apply(f.m, s.n);
    if (n[2] <= EDGE_ON) continue;
    const [w, h] = s.wh(b.h);
    out.push({ side: s.side, t: plane(f, add(b.c, s.o(b.h)), s.u, s.v), w, h, lit: lit(n) });
  }
  return out;
}

/** Convex hull, for a turning box's outline (Andrew's monotone chain). */
export function hull(points: ReadonlyArray<readonly [number, number]>): Array<readonly [number, number]> {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: readonly number[], a: readonly number[], b: readonly number[]) =>
    ((a[0] ?? 0) - (o[0] ?? 0)) * ((b[1] ?? 0) - (o[1] ?? 0)) - ((a[1] ?? 0) - (o[1] ?? 0)) * ((b[0] ?? 0) - (o[0] ?? 0));
  const half = (list: typeof p) => {
    const h: typeof p = [];
    for (const q of list) {
      while (h.length > 1 && cross(h[h.length - 2]!, h[h.length - 1]!, q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half([...p].reverse())];
}

/** The outline of a box with every corner rounded by `r`. A rounded box is a
 *  smaller sharp one swept by a ball, and a ball looks the same from anywhere,
 *  so this path stroked 2r wide with round joins is the exact silhouette. */
export function core(f: Frame, b: Box, r: number): string {
  const [x, y, z] = [b.h[0] - r, b.h[1] - r, b.h[2] - r];
  const corners: Array<[number, number]> = [];
  for (const sx of [-x, x]) for (const sy of [-y, y]) for (const sz of [-z, z]) corners.push(screen(f, add(b.c, [sx, sy, sz])));
  return `${line(hull(corners))}Z`;
}
