// The Dash's seam card: what the controller armed for each join, read from
// the admin seam read (GET /dj/seam), and the operator's transition ask
// (POST /dj/seam/ask, #2511). Every rule is the controller's
// (broadcast/seam-ask-policy.ts): a label, a drop reason and who decided a side
// are read off the answer, never worked out here.
//
// An ask lands on one side of one upcoming track: an ENTRY gesture (sweep,
// blend, dissolve, chop) shapes the seam into it, an EXIT gesture (washout,
// loop) the seam out of it. `normal` is a plain crossfade asked for on purpose;
// "DJ's" clears the operator's ask on that side (`effect: null`), handing it
// back to the DJ. Only a track the drain has not reached takes one: the seam
// read marks those `takesAsk` on a station that says `asksAhead`; an older
// station takes an ask on upcoming[0] alone, and only before it is sent.

import {
  MIX_DROP_REASON_LABELS,
  SEAM_ENTRY_EFFECTS,
  SEAM_EXIT_EFFECTS,
  type SeamAskSide,
  type SeamItem,
  type SeamRead,
} from '../../../lib/schemas.generated';

/** A side's choice: the DJ's (no operator ask), a plain crossfade, or a gesture. */
export type SeamChoice = 'dj' | 'normal' | (typeof SEAM_ENTRY_EFFECTS)[number] | (typeof SEAM_EXIT_EFFECTS)[number];

const WORD: Record<string, string> = {
  dj: 'DJ\'s',
  normal: 'Plain',
  sweep: 'Sweep',
  blend: 'Blend',
  dissolve: 'Dissolve',
  chop: 'Chop',
  washout: 'Washout',
  loop: 'Loop',
};

export const choiceWord = (choice: string): string => WORD[choice] ?? choice;

/** The choices a side offers: the DJ's, plain, then the gestures for that side
 *  the operator has not switched off (transitions.effects). */
export function sideChoices(side: SeamAskSide, switchedOff: readonly string[]): SeamChoice[] {
  const gestures = side === 'entry' ? SEAM_ENTRY_EFFECTS : SEAM_EXIT_EFFECTS;
  return ['dj', 'normal', ...gestures.filter(g => !switchedOff.includes(g))];
}

/** Which sides of upcoming[index] still take an ask. */
export function askSides(read: SeamRead, index: number): SeamAskSide[] {
  const row = read.upcoming[index];
  if (!row?.id) return [];
  if (read.asksAhead) {
    if (!row.takesAsk) return [];
    return row.takesAskSide === 'entry' ? ['entry'] : ['entry', 'exit'];
  }
  return index === 0 && !row.sent ? ['entry', 'exit'] : [];
}

/** The side's choice as it stands: the operator's ask, else the DJ's. */
export function currentChoice(row: Pick<SeamItem, 'operatorAsk'>, side: SeamAskSide): SeamChoice {
  return (row.operatorAsk?.[side] as SeamChoice | undefined) ?? 'dj';
}

/** The body for POST /dj/seam/ask. `side` is always sent: a gesture names its
 *  own, and the controller refuses a side that contradicts it. */
export function askBody(expectId: string, side: SeamAskSide, choice: SeamChoice) {
  return { expectId, side, effect: choice === 'dj' ? null : choice };
}

/** The seam into a track, in words: the controller's label, else why there
 *  is none yet. */
export function seamLabel(row: Pick<SeamItem, 'seamIn' | 'sent'>): string {
  if (row.seamIn.label) return row.seamIn.label;
  return row.sent ? 'Crossfade' : 'Not armed yet';
}

/** Who decided each side, in words ("in: you · out: DJ"). Empty when neither. */
export function askedByText(row: Pick<SeamItem, 'askedBy'>): string {
  const who = (a?: string) => (a === 'operator' ? 'you' : a === 'dj' ? 'DJ' : null);
  return [
    who(row.askedBy?.entry) ? `in: ${who(row.askedBy?.entry)}` : null,
    who(row.askedBy?.exit) ? `out: ${who(row.askedBy?.exit)}` : null,
  ].filter(Boolean).join(' · ');
}

/** The gestures the drain took off a seam, and why, one line each. */
export function dropLines(row: Pick<SeamItem, 'mixDrops'>): string[] {
  return row.mixDrops.map(d => `${choiceWord(d.effect)}: ${d.label || MIX_DROP_REASON_LABELS[d.reason] || d.reason}`);
}

/** An operator ask that lapsed, in words, or null. */
export function lapsedText(row: Pick<SeamItem, 'operatorAskLapsed'>): string | null {
  const lapse = row.operatorAskLapsed;
  if (!lapse) return null;
  const tail = lapse.drained ? 'it was sent without it' : 'it comes back if the order does';
  return `Your ${choiceWord(lapse.effect)} lapsed: the track now follows another, so ${tail}`;
}
