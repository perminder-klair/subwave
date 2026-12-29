// The Skyline widget's city, as plain numbers: the same buildings on every
// screen, which windows light first, and where the sun or the moon stands.
// Drawn at one scale around its middle, so a narrow card shows the middle and
// a wide one more town (SkylineCard.tsx).

export const CITY_W = 1600;
export const CITY_H = 230;
const MID = CITY_W / 2;

export interface Box { x: number; w: number; h: number }
export interface Pane { x: number; y: number }

/** The roof under the billboard, and the one the mast stands on. */
export const BILLBOARD_ROOF: Box = { x: MID - 112, w: 224, h: 64 };
export const MAST_ROOF: Box = { x: MID - 172, w: 56, h: 92 };
export const MAST_X = MAST_ROOF.x + MAST_ROOF.w / 2;
export const MAST_TOP = CITY_H - MAST_ROOF.h - 70;

// mulberry32: a small seeded generator, so the city never changes.
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function row(rand: () => number, from: number, to: number, w: [number, number], h: [number, number], gap: number): Box[] {
  const out: Box[] = [];
  let x = from;
  while (x < to) {
    const width = Math.min(Math.round(w[0] + rand() * (w[1] - w[0])), to - x);
    out.push({ x, w: width, h: Math.round(h[0] + rand() * (h[1] - h[0])) });
    x += width + (rand() < 0.3 ? gap : 0);
  }
  return out;
}

function build() {
  const rand = seeded(1077);
  const back = row(rand, 0, CITY_W, [38, 86], [66, 150], 14);
  const front = [
    ...row(rand, 0, MAST_ROOF.x - 4, [34, 74], [38, 104], 8),
    MAST_ROOF,
    BILLBOARD_ROOF,
    ...row(rand, BILLBOARD_ROOF.x + BILLBOARD_ROOF.w + 4, CITY_W, [34, 74], [38, 104], 8),
  ];
  const panes = front.flatMap(b => {
    const cols = Math.floor((b.w - 8) / 11);
    const rows = Math.floor((b.h - 12) / 13);
    const left = b.x + (b.w - cols * 11 + 5) / 2;
    const out: Pane[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      if (rand() > 0.14) out.push({ x: Math.round(left + c * 11), y: CITY_H - b.h + 8 + r * 13 });
    }
    return out;
  });
  // Lit from the middle out, scattered, so the first listeners show on the
  // narrowest card and never line up.
  const lightOrder = panes
    .map((p, i) => ({ i, at: Math.abs(p.x - MID) + rand() * 190 }))
    .sort((a, b) => a.at - b.at)
    .map(p => p.i);
  const stars = Array.from({ length: 90 }, () => ({ x: Math.round(rand() * CITY_W), y: Math.round(rand() * 120), r: rand() < 0.2 ? 1.2 : 0.7 }));
  return { back, front, panes, lightOrder, stars };
}

export const CITY = build();

// As many as a wide card is sure to show; past it a window stands for more.
export const MOST_LIT = 240;

/** Which windows are lit for so many listeners, and how many each stands for. */
export function litWindows(listeners: number): { lit: ReadonlySet<number>; each: number } {
  const n = Math.max(0, Math.floor(listeners));
  const each = Math.max(1, Math.ceil(n / MOST_LIT));
  return { lit: new Set(CITY.lightOrder.slice(0, Math.ceil(n / each))), each };
}

const ramp = (from: number, to: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

const SUNRISE = 6;
const SUNSET = 19.5;

export interface Sky {
  /** 0 at night, 1 in full day. */
  day: number;
  /** 1 while the sun is on the horizon. */
  glow: number;
  body: 'sun' | 'moon';
  /** Across the card, 0..1: the hour itself, so a drag stays under the finger. */
  x: number;
  /** Above the roofs, 0..1. */
  height: number;
}

/** The sky at an hour of the station's day. Drawn hours, not a real almanac. */
export function skyAt(hour: number): Sky {
  const near = (h: number) => Math.max(0, 1 - Math.abs(hour - h) / 1.8);
  const sun = hour >= SUNRISE && hour < SUNSET;
  const t = sun
    ? (hour - SUNRISE) / (SUNSET - SUNRISE)
    : ((hour - SUNSET + 24) % 24) / (24 - (SUNSET - SUNRISE));
  return {
    day: ramp(5.5, 8, hour) * (1 - ramp(17.8, 20.4, hour)),
    glow: Math.max(near(SUNRISE + 0.5), near(SUNSET - 0.5)),
    body: sun ? 'sun' : 'moon',
    x: hour / 24,
    height: Math.sin(Math.PI * t),
  };
}
