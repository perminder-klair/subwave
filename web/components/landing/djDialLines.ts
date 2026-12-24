// The words behind "Turn a dial" (DjDials.tsx): three of a persona's
// behaviour dials, three stops each, and the 3am link each setting writes. The
// lines are written for this page (one clause per dial, joined), not
// generated. scripts/render-dj-dial-clips.ts reads the same list to voice every
// combination, so a line changed here is a clip to render again; the page
// plays a clip only while its stored text still matches the line.

export type Level = 0 | 1 | 2;
export const STOPS = ['low', 'medium', 'high'] as const;

export const DIALS = [
  {
    id: 'warmth',
    label: 'Warmth',
    says: [
      'Three oh seven.',
      'Still up? Good. Stay a while.',
      'Hey, night owl. I was hoping you were still here.',
    ],
  },
  {
    id: 'local',
    label: 'Local colour',
    says: [
      '',
      'It is raining on the ring road.',
      'Rain on the ring road, the last bus long gone, and the chip shop has its shutters down.',
    ],
  },
  {
    id: 'humour',
    label: 'Humour',
    says: [
      'Here is the next record.',
      'This next one is better than sleep.',
      'This next one is better than sleep, and I would know. I have never tried it.',
    ],
  },
] as const;

export const START: Level[] = [1, 1, 2];

/** The link the DJ says with the dials at `levels`. */
export function lineFor(levels: readonly Level[]): string {
  return DIALS.map((d, i) => d.says[levels[i] ?? 0])
    .filter(Boolean)
    .join(' ');
}

/** The clip's key for `levels`: one digit per dial, e.g. "1-1-2". */
export function clipKey(levels: readonly Level[]): string {
  return DIALS.map((_, i) => levels[i] ?? 0).join('-');
}

/** Every combination of the dials, in key order. */
export function allSettings(): Level[][] {
  const out: Level[][] = [];
  for (const a of [0, 1, 2] as const)
    for (const b of [0, 1, 2] as const) for (const c of [0, 1, 2] as const) out.push([a, b, c]);
  return out;
}
