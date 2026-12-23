// DJ Doc's moods. A mood is a look, not a separate drawing: a pair of eyes, a
// mouth, brows, an extra, a move, how the head sits and where the hands are,
// all picked from LOOKS and drawn on the one figure (Figure.tsx).

import type { V3 } from './space';

export type BuddyMood =
  | 'content'
  | 'happy'
  | 'onair'
  | 'listening'
  | 'thinking'
  | 'curious'
  | 'worried'
  | 'spooked'
  | 'sleepy'
  | 'dizzy'
  /** Just been poked in the screen. Only a touch puts it on. */
  | 'poked';

export type Eyes = 'dot' | 'happy' | 'closed' | 'wide' | 'up' | 'scan' | 'quizzical' | 'swirl' | 'squeeze';
export type MouthKind = 'smile' | 'grin' | 'talk' | 'o' | 'gasp' | 'wavy' | 'small' | 'flat';
export type Extra = 'zz' | 'sweat' | 'dots' | 'sparkle' | 'question' | 'waves' | 'stars';
export type Move = 'breathe' | 'hop' | 'shake' | 'nod' | 'wobble' | 'doze' | 'flinch';
export type BulbKind = 'steady' | 'pulse' | 'blink' | 'alarm' | 'dim';

/** Both hands, the viewer's left then right, from the middle of the chest. */
export type Hands = readonly [V3, V3];

export interface Look {
  eyes: Eyes;
  mouth: MouthKind;
  brows?: 'worried' | 'raised';
  cheeks?: boolean;
  extra?: Extra;
  headphones?: boolean;
  /** The record on its head turns. */
  spin?: boolean;
  bulb: BulbKind;
  move: Move;
  /** Head lean in degrees, and a nod added to wherever it is looking. */
  roll?: number;
  nod?: number;
  /** How much of a gaze the head follows: a sleeper's doesn't. */
  follows?: number;
  hands: Hands;
}

const REST: Hands = [[-21, -8, 5], [21, -8, 5]];

export const LOOKS: Record<BuddyMood, Look> = {
  content: { eyes: 'dot', mouth: 'smile', cheeks: true, bulb: 'steady', move: 'breathe', hands: REST },
  happy: { eyes: 'happy', mouth: 'grin', cheeks: true, extra: 'sparkle', spin: true, bulb: 'pulse', move: 'hop', nod: 5, hands: [[-35, 13, 8], [35, 13, 8]] },
  onair: { eyes: 'dot', mouth: 'talk', extra: 'waves', spin: true, bulb: 'pulse', move: 'breathe', hands: [[-22, -6, 8], [27, 5, 17]] },
  listening: { eyes: 'scan', mouth: 'small', headphones: true, spin: true, bulb: 'pulse', move: 'nod', nod: -3, hands: [[-37, 22, 4], [29, -1, 18]] },
  thinking: { eyes: 'up', mouth: 'flat', extra: 'dots', bulb: 'blink', move: 'breathe', roll: -6, nod: 6, follows: 0.35, hands: [[-15, -5, 15], [13, 9, 24]] },
  curious: { eyes: 'quizzical', mouth: 'o', brows: 'raised', extra: 'question', bulb: 'steady', move: 'breathe', roll: -10, hands: [[-27, 1, 11], [27, 1, 11]] },
  worried: { eyes: 'dot', mouth: 'wavy', brows: 'worried', extra: 'sweat', bulb: 'blink', move: 'breathe', roll: 4, nod: -4, hands: [[-6, -2, 18], [6, -1, 18]] },
  spooked: { eyes: 'wide', mouth: 'gasp', extra: 'sweat', bulb: 'alarm', move: 'shake', hands: [[-34, 17, 13], [34, 17, 13]] },
  sleepy: { eyes: 'closed', mouth: 'small', extra: 'zz', bulb: 'dim', move: 'doze', roll: 9, nod: -14, follows: 0, hands: [[-20, -10, 4], [20, -10, 4]] },
  dizzy: { eyes: 'swirl', mouth: 'wavy', extra: 'stars', bulb: 'dim', move: 'wobble', roll: -7, follows: 0.15, hands: [[-32, 2, 8], [32, -3, 8]] },
  poked: { eyes: 'squeeze', mouth: 'small', cheeks: true, bulb: 'blink', move: 'flinch', nod: 9, follows: 0.2, hands: [[-30, 6, 12], [30, 6, 12]] },
};
