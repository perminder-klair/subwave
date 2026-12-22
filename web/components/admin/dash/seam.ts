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

/** Which rendered stem clip a track arrives through, or null for any other
 *  seam. `stemSeam` marks every rendered arrival, Stem Beats included, so it
 *  never names the kind alone: the clip before it does (a queue row's
 *  `stemBeatsIn`, or the seam read's `stemBeats` on the track before). */
export function stemArrival(stemSeam: boolean | undefined, beats: boolean | undefined): 'Stem Beats' | 'Stem Blend' | null {
  if (!stemSeam) return null;
  return beats ? 'Stem Beats' : 'Stem Blend';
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

// ─── The splice tape ────────────────────────────────────────────────────────
// The card draws the run as tape: a block per track and a JOINT between each
// pair. A joint is one seam, so it gathers what was spread over two rows: the
// exit gestures of the track before it and the entry gestures of the track
// after it, and the asks on those two sides. Nothing here decides a seam; it
// only says where on the tape each fact the controller sent belongs.

export type SeamExitShape = 'plain' | 'washout' | 'loop';
export type SeamEntryShape = 'plain' | 'sweep' | 'blend' | 'dissolve' | 'chop' | 'stem';

export interface JointShape {
  exit: SeamExitShape;
  entry: SeamEntryShape;
  /** Armed by the drain: the incoming track was handed to the mixer. False is
   *  a proposal (an operator ask waiting, or nothing yet), drawn as
   *  construction lines. */
  inked: boolean;
}

type ShapeItem = Pick<SeamItem, 'armed' | 'sent' | 'operatorAsk' | 'stemSeam' | 'showFade'>;

/** How the join between `from` and `to` is drawn. Armed flags once the
 *  incoming track is sent; before that only what the operator asked for. */
export function jointShape(from: ShapeItem | null, to: ShapeItem): JointShape {
  if (to.sent && to.armed) {
    const armedExit = from?.armed && !from.showFade
      ? SEAM_EXIT_EFFECTS.find(g => from.armed![g])
      : undefined;
    const armedEntry = to.stemSeam ? 'stem' : SEAM_ENTRY_EFFECTS.find(g => to.armed![g]);
    return { exit: armedExit ?? 'plain', entry: armedEntry ?? 'plain', inked: true };
  }
  const exit = from?.operatorAsk?.exit;
  const entry = to.operatorAsk?.entry;
  return {
    exit: exit && exit !== 'normal' ? exit as SeamExitShape : 'plain',
    entry: entry && entry !== 'normal' ? entry as SeamEntryShape : 'plain',
    inked: false,
  };
}

export interface JointAsk {
  /** The upcoming row the ask is sent for. */
  index: number;
  side: SeamAskSide;
}

/** The asks that shape the join INTO upcoming[index]: the exit of the track
 *  before it (when that is an upcoming row; the on-air track takes none) and
 *  its own entry. `index === upcoming.length` is the join out of the last row. */
export function jointAsks(read: SeamRead, index: number): JointAsk[] {
  const asks: JointAsk[] = [];
  if (index > 0 && askSides(read, index - 1).includes('exit')) asks.push({ index: index - 1, side: 'exit' });
  if (index < read.upcoming.length && askSides(read, index).includes('entry')) asks.push({ index, side: 'entry' });
  return asks;
}

/** How long the join into `to` overlaps: the outgoing track's own cross, else
 *  the station's crossfade. Null when neither is known. */
export function jointCrossSec(read: Pick<SeamRead, 'crossfadeSec'>, from: Pick<SeamItem, 'crossSec'> | null): number | null {
  return from?.crossSec ?? read.crossfadeSec ?? null;
}

/** Tempo across a join, "124 → 126 BPM", or one side alone, or ''. */
export function tempoText(from: Pick<SeamItem, 'bpm'> | null, to: Pick<SeamItem, 'bpm'> | null): string {
  const a = from?.bpm ? Math.round(from.bpm) : null;
  const b = to?.bpm ? Math.round(to.bpm) : null;
  if (a && b) return a === b ? `${a} BPM` : `${a} → ${b} BPM`;
  return a || b ? `${a ?? b} BPM` : '';
}

/** How far the on-air track is toward its exit, 0..1, on the station's clock,
 *  or null when it can't be placed. `now` is the station's now (asOf plus the
 *  time since the read landed). */
export function onAirProgress(
  current: { startedAt?: number; heardAt?: number; durationSec?: number } | null,
  now: number,
): number | null {
  const from = current?.heardAt ?? current?.startedAt;
  if (!from || !current?.durationSec || current.durationSec <= 0) return null;
  return Math.min(1, Math.max(0, (now - from) / (current.durationSec * 1000)));
}

/** "1:42" until `at`, or null once it has passed or is not known. */
export function countdownText(at: number | undefined, now: number): string | null {
  if (!at) return null;
  const left = Math.round((at - now) / 1000);
  if (left <= 0) return null;
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

/** Who decided the two sides of one join ("out: DJ · in: you"): the exit of
 *  the track before it and the entry of the track after. Empty when neither. */
export function jointAskedBy(
  from: Pick<SeamItem, 'askedBy'> | null,
  to: Pick<SeamItem, 'askedBy'> | null,
): string {
  const who = (a?: string) => (a === 'operator' ? 'you' : a === 'dj' ? 'DJ' : null);
  const out = who(from?.askedBy?.exit);
  const into = who(to?.askedBy?.entry);
  return [out ? `out: ${out}` : null, into ? `in: ${into}` : null].filter(Boolean).join(' · ');
}
