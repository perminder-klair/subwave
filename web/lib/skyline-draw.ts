// The skyline drawing (components/art/Skyline.tsx), as SVG text. Pure: the same
// seed always gives the same files. `npm run gen:skyline` writes them to
// public/art, and skyline-draw.test.ts fails if the committed files drift from
// this module.
//
// The town is far too much line to send inside every page (and a server
// component's markup is sent twice, once as HTML and once in the page's
// payload), so it ships as five small image files the browser caches. Each is
// one layer, used as a CSS mask over a block of theme colour, which is how an
// image file still takes the theme's ink, paper and accent.
//
// A town of radio gear, drawn in ink and crowded the way a street of signs
// and wires is: lattice masts, poles strung with cable, and stacks of receivers
// with their dials, meters, faders and speaker cones. It stands tall and large
// at the edges and falls away small toward the middle, as a street does toward
// its vanishing point, so the middle of the picture is sky. A second, fainter
// town stands behind the first. Lamps, a few signs and the odd traffic cone
// take the accent and nothing else does.
//
// It is drawn by rule, not by hand: seeded walks from left to right decide
// what stands where, so the server and the browser draw the same town and a
// different seed draws another. Every line is the theme's ink and every lamp
// its accent, so each theme prints its own copy. It is decoration, hidden from
// a screen reader; the strokes do not scale with the drawing, so it stays a
// fine line at any width.

const W = 2400;
const H = 560;

/** mulberry32: a small seeded generator, so the drawing never changes between renders. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Whole units: a fraction of one is under a pixel on screen, and the markup stays small.
const n = (v: number) => Math.round(v);
const box = (x: number, y: number, w: number, h: number) => `M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}Z`;
// A ring keeps one decimal: rounded to whole units a small one goes oval.
const f = (v: number) => Math.round(v * 10) / 10;
const ring = (cx: number, cy: number, r: number) =>
  `M${f(cx - r)} ${f(cy)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0`;

/** One town. `size` scales everything in it, `rise` how high it may stand, and
 *  `plain` is the share of receivers left as bare boxes (the far town is seen
 *  through the near one, so most of its detail would be lost and still be paid for). */
function draw(seed: number, size: number, rise: number, plain = 0) {
  const rnd = seeded(seed);
  const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);
  const line: string[] = [];
  const solid: string[] = [];
  const lamp: string[] = [];
  // Small knobs, as dots: a zero-length stroke with a round cap, far less markup than a ring each.
  const dot: string[] = [];
  // The outline of every stack, to lay paper behind the town in front.
  const body: string[] = [];
  // Mast and pole tops, left to right, for the wires strung between them.
  const tops: [number, number][] = [];

  // 0 in the middle of the picture, 1 at either edge.
  const edge = (x: number) => Math.min(1, Math.abs(x / W - 0.5) * 2);
  // How tall the town may stand at x, and how large things are drawn there.
  const reach = (x: number) => H * 0.97 * rise * (0.2 + 0.8 * Math.pow(edge(x), 1.15));
  const scale = (x: number) => size * (0.46 + 0.62 * edge(x));

  /** What is on the face of one receiver; k is the scale it is drawn at. */
  const face = (x: number, y: number, w: number, h: number, k: number) => {
    if (rnd() < plain) return;
    const kind = rnd();
    const pad = 4 * k;
    if (kind < 0.16) {
      // A black unit, with its knobs left as paper (even-odd holes).
      solid.push(box(x, y, w, h));
      const step = 10 * k;
      for (let cy = y + h / 2; cy < y + h - pad && cy > y + pad; cy += step * 99)
        for (let cx = x + step * 0.8; cx < x + w - pad; cx += step) solid.push(ring(cx, cy, 2.4 * k));
      if (h > 26 * k && rnd() < 0.5)
        for (let cx = x + step * 0.8; cx < x + w - pad; cx += step) solid.push(ring(cx, y + h * 0.26, 1.4 * k));
    } else if (kind < 0.36) {
      // A speaker: a cone in rings.
      const r = Math.min(w, h) / 2 - pad;
      for (let q = r; q > 1.5 * k; q -= between(2.6, 4.6) * k) line.push(ring(x + w / 2, y + h / 2, q));
      if (rnd() < 0.4) lamp.push(ring(x + w / 2, y + h / 2, Math.max(1.6 * k, r / 4)));
    } else if (kind < 0.6) {
      // Rows of knobs.
      const step = between(6.5, 10.5) * k;
      for (let cy = y + step * 0.8; cy < y + h - pad * 0.7; cy += step)
        for (let cx = x + step * 0.8; cx < x + w - pad * 0.7; cx += step) {
          if (step > 11) line.push(ring(cx, cy, step * 0.28));
          else dot.push(`M${n(cx)} ${n(cy)}h0`);
        }
    } else if (kind < 0.76) {
      // A meter: a window, its scale and a needle, and a row of buttons under it.
      const mw = w - pad * 2;
      const mh = Math.min(h - pad * 2, mw * 0.55);
      line.push(box(x + pad, y + pad, mw, mh));
      for (let u = 0.12; u < 0.92; u += 0.11) line.push(`M${n(x + pad + mw * u)} ${n(y + pad + 1.5 * k)}v${n(3 * k)}`);
      line.push(`M${n(x + w / 2)} ${n(y + pad + mh - 1)}L${n(x + pad + mw * between(0.2, 0.8))} ${n(y + pad + 4 * k)}`);
      for (let cx = x + pad + 3 * k; cx < x + w - pad && y + pad + mh + 7 * k < y + h - 2; cx += 8 * k)
        dot.push(`M${n(cx)} ${n(y + pad + mh + 6 * k)}h0`);
    } else if (kind < 0.9) {
      // Faders: tracks with a cap on each.
      for (let cx = x + pad + 1.5 * k; cx < x + w - pad; cx += 6.5 * k) {
        line.push(`M${n(cx)} ${n(y + pad)}v${n(h - pad * 2)}`);
        line.push(box(cx - 1.8 * k, y + pad + between(0, Math.max(1, h - pad * 2 - 3 * k)), 3.6 * k, 3 * k));
      }
    } else {
      // A grille: close horizontal bars.
      for (let cy = y + pad; cy < y + h - pad * 0.6; cy += 3.4 * k) line.push(`M${n(x + pad)} ${n(cy)}h${n(w - pad * 2)}`);
    }
  };

  let x = between(-30, 0);
  while (x < W) {
    const top = reach(x);
    const k = scale(x);
    const pick = rnd();
    if (pick < 0.11 && top > 70) {
      // A lattice mast, taller than what stands beside it.
      const h = Math.min(H - 8, top * between(0.95, 1.3));
      const base = between(22, 36) * k;
      const y0 = H - h;
      const cap = 3 * k;
      line.push(`M${n(x)} ${H}L${n(x + base / 2 - cap)} ${n(y0)}h${n(cap * 2)}L${n(x + base)} ${H}`);
      const rung = 12 * k;
      for (let y = H - rung, q = 0; y > y0 + 4; y -= rung, q++) {
        const inset = ((H - y) / h) * (base / 2 - cap);
        const up = Math.min(rung, y - y0);
        const inset2 = ((H - y + up) / h) * (base / 2 - cap);
        const l = x + inset;
        const r = x + base - inset;
        line.push(`M${n(l)} ${n(y)}H${n(r)}`);
        line.push(`M${n(l)} ${n(y)}L${n(x + base - inset2)} ${n(y - up)}M${n(r)} ${n(y)}L${n(x + inset2)} ${n(y - up)}`);
      }
      // Dishes and horns part of the way up.
      for (let q = 0; q < 1 + Math.floor(rnd() * 3); q++) {
        const dy = y0 + h * between(0.12, 0.5);
        const side = rnd() < 0.5 ? -1 : 1;
        const r = between(4, 8) * k;
        line.push(ring(x + base / 2 + side * (r + 4 * k), dy, r), ring(x + base / 2 + side * (r + 4 * k), dy, r * 0.4));
      }
      const rod = between(12, 30) * k;
      line.push(`M${n(x + base / 2)} ${n(y0)}v${n(-rod)}`);
      lamp.push(ring(x + base / 2, y0 - rod, 3.6 * k));
      tops.push([x + base / 2, y0 + 6 * k]);
      x += base + between(0, 10) * k;
    } else if (pick < 0.24 && top > 50) {
      // A pole with its crossarms, and sometimes a sign or a lamp on it.
      const h = top * between(0.55, 1.05);
      const y0 = H - Math.min(H - 8, h);
      line.push(`M${n(x)} ${H}V${n(y0)}`);
      const arms = 2 + Math.floor(rnd() * 3);
      for (let q = 0; q < arms; q++) {
        const arm = between(8, 18) * k;
        const y = y0 + (6 + q * 9) * k;
        line.push(`M${n(x - arm)} ${n(y)}h${n(arm * 2)}`);
        for (let u = -1; u <= 1; u += 0.5) line.push(`M${n(x + arm * u)} ${n(y)}v${n(-3 * k)}`);
      }
      const sign = rnd();
      if (sign < 0.22) {
        // A plate sign in the accent, with a paper bar across it.
        const sw = between(18, 30) * k;
        const sh = sw * between(0.6, 0.9);
        const sy = y0 + (arms * 9 + 14) * k;
        lamp.push(box(x + 2 * k, sy, sw, sh));
        solid.push(box(x + 2 * k + sw * 0.2, sy + sh * 0.42, sw * 0.6, sh * 0.16));
      } else if (sign < 0.4) {
        // A round sign: rings round an accent middle.
        const r = between(7, 12) * k;
        const sy = y0 + (arms * 9 + 12) * k + r;
        line.push(ring(x, sy, r), ring(x, sy, r * 0.66));
        lamp.push(ring(x, sy, r * 0.36));
      }
      if (rnd() < 0.4) lamp.push(ring(x, y0 - 4 * k, 3.2 * k));
      tops.push([x, y0 + 6 * k]);
      x += between(10, 26) * k;
    } else if (pick < 0.97) {
      // A stack of receivers, as high as the town may stand here.
      const w = between(30, 84) * k;
      let y = H;
      const most = top * between(0.6, 1);
      while (H - y < most) {
        const h = between(20, 56) * k;
        if (H - (y - h) > top) break;
        y -= h;
        line.push(box(x, y, w, h));
        body.push(box(x, y, w, h));
        if (rnd() < 0.6 && w > 46 * k) {
          // Two faces side by side.
          const cut = w * between(0.36, 0.64);
          line.push(`M${n(x + cut)} ${n(y)}v${n(h)}`);
          face(x, y, cut, h, k);
          face(x + cut, y, w - cut, h, k);
        } else face(x, y, w, h, k);
      }
      if (y < H && rnd() < 0.45) {
        // An aerial on the roof.
        const ax = x + w * between(0.15, 0.85);
        const ah = between(14, 54) * k;
        line.push(`M${n(ax)} ${n(y)}v${n(-ah)}`);
        if (rnd() < 0.5) line.push(`M${n(ax - 5 * k)} ${n(y - ah * 0.7)}h${n(10 * k)}M${n(ax - 3 * k)} ${n(y - ah * 0.85)}h${n(6 * k)}`);
        if (rnd() < 0.55) lamp.push(ring(ax, y - ah - 2.6 * k, 2.8 * k));
      } else if (y < H && rnd() < 0.2) {
        // A target sign on the roof.
        const r = between(9, 15) * k;
        line.push(ring(x + w / 2, y - r - 3 * k, r), ring(x + w / 2, y - r - 3 * k, r * 0.68));
        lamp.push(ring(x + w / 2, y - r - 3 * k, r * 0.38));
      }
      if (rnd() < 0.08) {
        // A traffic cone on the pavement in front.
        const cw = 9 * k;
        lamp.push(`M${n(x + w * 0.5 - cw / 2)} ${H}h${n(cw)}l${n(-cw * 0.36)} ${n(-cw * 1.5)}h${n(-cw * 0.28)}Z`);
      }
      x += w + (rnd() < 0.88 ? 0 : between(3, 9) * k);
    } else {
      x += between(8, 22) * k;
    }
  }

  // Wires: each top to the next two, sagging, three to a span, with the odd lamp hung on one.
  for (let i = 0; i < tops.length; i++) {
    for (let step = 1; step <= 2; step++) {
      const from = tops[i];
      const to = tops[i + step];
      if (!from || !to) continue;
      const [x1, y1] = from;
      const [x2, y2] = to;
      const span = x2 - x1;
      if (span < 24 || span > (step === 1 ? 560 : 380)) continue;
      const sag = span * (step === 1 ? 0.1 : 0.16);
      const strands = step === 1 ? 3 : 1;
      for (let q = 0; q < strands; q++)
        line.push(`M${n(x1)} ${n(y1 + q * 6)}Q${n((x1 + x2) / 2)} ${n((y1 + y2) / 2 + sag + q * 9)} ${n(x2)} ${n(y2 + q * 6)}`);
      if (rnd() < 0.28) lamp.push(ring((x1 + x2) / 2, (y1 + y2) / 2 + sag / 2 + 2, 3.2 * scale((x1 + x2) / 2)));
    }
  }

  return { line: line.join(''), solid: solid.join(''), lamp: lamp.join(''), dot: dot.join(''), body: body.join('') };
}


const svg = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice">${inner}</svg>\n`;
const stroke = (d: string, width: number, extra = '') =>
  `<path d="${d}" fill="none" stroke="#000" stroke-width="${width}" stroke-linejoin="round" ${extra}/>`;
const NS = 'vector-effect="non-scaling-stroke"';

export const SKYLINE_SEED = 1007;
export const SKYLINE_LAYERS = ['far', 'far-lamp', 'paper', 'near', 'near-lamp'] as const;
export type SkylineLayer = (typeof SKYLINE_LAYERS)[number];

/** Every layer's file, by name. A mask reads only where a layer is opaque, so they are all drawn in black. */
export function skylineFiles(seed = SKYLINE_SEED): Record<SkylineLayer, string> {
  // The town behind is smaller and stands a little higher, so it shows over the roofs in front.
  const back = draw(seed + 101, 0.7, 1, 0.5);
  const front = draw(seed, 1, 0.86);
  const ground = `<path d="M0 ${H - 1}H${W}" stroke="#000" stroke-width="2" ${NS}/>`;
  return {
    // The same ink as the near town, thinned: the mask carries the opacity.
    far: svg(
      `<g opacity="0.42"><path d="${back.solid}" fill-rule="evenodd"/>${stroke(back.line, 1, NS)}${stroke(back.dot, 2, 'stroke-linecap="round"')}</g>`,
    ),
    'far-lamp': svg(`<path d="${back.lamp}" opacity="0.5"/>`),
    // The near town's stacks filled in, so the far one does not show through them.
    paper: svg(`<path d="${front.body}"/>`),
    near: svg(
      `<path d="${front.solid}" fill-rule="evenodd"/>${stroke(front.line, 1.3, NS)}${stroke(front.dot, 3.2, 'stroke-linecap="round"')}${ground}`,
    ),
    'near-lamp': svg(`<path d="${front.lamp}"/>`),
  };
}
