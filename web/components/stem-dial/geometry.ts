// The stem dial's shape, motion and swap rule: a record with one ring for each
// part of a song. When a part goes from one song to the next, its ring is
// pushed up and thrown clear by the ring under it. Pure; StemDial.tsx draws it.
//
// Lengths are in units: the record's edge is at 100, and the drawing's box
// reaches REACH, which leaves room for the outer meter line.
import type { StemName } from '../admin/mixing-desk/stem-preview';

export const REACH = 104;

export type Material = 'steel' | 'bluesteel' | 'brass' | 'copper' | 'rubber' | 'cream' | 'red' | 'blue';
export interface DialRing {
  stem: StemName;
  label: string;
  inner: number;
  outer: number;
  /** Where its name sits, the name's size, and how many times it goes round. */
  name: number;
  size: number;
  copies: number;
  /** How far it hops on a beat. */
  hop: number;
  /** Where the line showing the next song's share of it runs. */
  meter: number;
  warm: Material;
  cool: Material;
}

/** Middle to rim. The order never changes. */
export const RINGS: readonly DialRing[] = [
  { stem: 'vocals', label: 'VOCALS', inner: 16, outer: 33.2, name: 24.6, size: 4.4, copies: 2, hop: 0.1, meter: 33.9, warm: 'red', cool: 'blue' },
  { stem: 'bass', label: 'BASS', inner: 34.6, outer: 53.8, name: 44.2, size: 6.4, copies: 4, hop: 0.12, meter: 54.5, warm: 'rubber', cool: 'cream' },
  { stem: 'other', label: 'THE REST', inner: 55.2, outer: 75, name: 70.9, size: 4.4, copies: 4, hop: 0.3, meter: 75.6, warm: 'brass', cool: 'copper' },
  { stem: 'drums', label: 'DRUMS', inner: 76.2, outer: 100, name: 94.4, size: 4.7, copies: 4, hop: 1.75, meter: 100.7, warm: 'steel', cool: 'bluesteel' },
];

/** Radians a second. It never speeds up, slows or jumps, whatever the music does. */
export const TURN = 0.8;
/** How long a new ring takes to push the old one up, in seconds. */
export const PUSH = 0.42;

export interface RingPose { z: number; opacity: number }

/** Where a part's two rings are, `since` seconds after its swap (below 0 before
 *  it). The push ends exactly on the swap; the old ring is gone 0.28 s later. */
export function swapPose(since: number): { from: RingPose; to: RingPose } {
  if (since < -PUSH) return { from: { z: 0, opacity: 1 }, to: { z: 0, opacity: 0 } };
  if (since < 0) {
    const z = 8 * ((since + PUSH) / PUSH) ** 2.2;
    return { from: { z, opacity: 1 }, to: { z: z - 8, opacity: 1 } };
  }
  return {
    from: { z: 8 + 42 * since + 620 * since * since, opacity: Math.max(0, 1 - since / 0.28) },
    to: { z: 0.55 * Math.exp(-since * 26) * Math.abs(Math.sin(since * 60)), opacity: 1 },
  };
}

/** 1 on a beat and gone in about a quarter of a second. */
export const kick = (sinceBeat: number): number =>
  (sinceBeat < 0 ? 0 : (1 - Math.exp(-sinceBeat * 110)) * Math.exp(-sinceBeat * 10));

type Volumes = (stem: StemName, seconds: number) => { outgoing: number; incoming: number };
const SWAP_ORDER: readonly StemName[] = ['drums', 'other', 'bass', 'vocals'];

/** When the next song's fader climbs to this one's. A fader opened straight to
 *  this one's level is not a change: Stem Beats does that with the next singer,
 *  long before anyone sings. There it is when this song's falls away. */
function crossing(volumes: Volumes, stem: StemName, duration: number): number {
  let climbing = false;
  let before = 0;
  for (let i = 0; i < duration * 100; i++) {
    const { outgoing, incoming } = volumes(stem, i / 100);
    const lead = incoming - outgoing;
    if (lead < -0.001) climbing = incoming > 0;
    else if (before === 0) climbing = false;
    if (incoming > 0 && (climbing ? lead >= -1e-6 : lead > 0.001)) return i / 100;
    before = incoming;
  }
  return duration;
}

/** When each part's ring is swapped, in seconds into the change. Two never go
 *  together: on a tie they take neighbouring beats, or half a second apart when
 *  the songs share no beat (`beat` null). So a ring can go a beat or so from its
 *  fader; the meter line is the exact one. */
export function swapTimes(volumes: Volumes, { duration, handover = 0, beat = null, vocalsFirst = false }: {
  duration: number; handover?: number; beat?: number | null;
  /** The singers swap at a planned moment, so on a tie the other parts move. */
  vocalsFirst?: boolean;
}): Record<StemName, number> {
  const gap = beat ?? 0.5;
  const taken: number[] = [];
  const free = (at: number) => at >= 0 && at <= duration && !taken.some(t => Math.abs(t - at) < gap - 0.001);
  const out = {} as Record<StemName, number>;
  for (const stem of vocalsFirst ? ['vocals', 'drums', 'other', 'bass'] as const : SWAP_ORDER) {
    const at = crossing(volumes, stem, duration);
    const near = beat ? handover + Math.round((at - handover) / beat) * beat : at;
    const step = [0, -1, 1, -2, 2, -3, 3].find(n => free(near + n * gap)) ?? 0;
    out[stem] = near + step * gap;
    taken.push(out[stem]);
  }
  return out;
}

/** The part under a point of the dial's box, given from its middle in units.
 *  `tilt` is how far the record leans back, in degrees. */
export function ringAt(x: number, y: number, tilt = 0): StemName | null {
  const r = Math.hypot(x, y / Math.cos((tilt * Math.PI) / 180));
  return RINGS.find(ring => r >= ring.inner - 0.7 && r <= ring.outer + 0.7)?.stem ?? null;
}
