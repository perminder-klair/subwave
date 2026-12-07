// The operator's transition ask (#2511, POST /dj/seam/ask): every decision,
// pure, and the drain's own vetoes for a gesture on a pair, which the drain
// (queue.applyMixTransition) and the press both read, so the press refuses
// exactly what the drain would take back.
//
// The rules:
//   * The ask lands on the NEXT track (upcoming[0]), named by `expectId` as
//     /dj/fade and /dj/skip name theirs: a queue that moved on changes nothing
//     (`track-changed`).
//   * One ask per side, stored on the track (`track.operatorAsk`, so it rides
//     queue.json): an entry gesture shapes the seam INTO the track, an exit
//     gesture the seam OUT of it, as the seam read's `armed` does. The seam
//     into the next track has the on-air track's exit on its other side, and
//     that track is handed over, so its exit can never change here.
//   * Only before the drain reaches the track. Once applyMixTransition has run
//     on it its stamp is being written, so the ask is refused (`handed-over`)
//     rather than left for a drain that will never read it.
//   * The DJ's flags are never touched at the press. The drain overlays the
//     operator's side on them (`overlayOperatorAsk`) just after it records the
//     DJ's ask, so the seam record keeps what the DJ asked for, the anti-streak
//     ledger counts the DJ's choice only, and clearing the ask (`null`) brings
//     the DJ's back with nothing to restore. The overlay runs once per track:
//     it keeps the DJ's flags beside it (`track.djGestures`), which take the
//     same strips as the track's ahead of the ledger, so the ledger reads the
//     DJ's choice as it would with no ask; and a row a queue edit takes back
//     and the drain resends is not overlaid again, so what its first pass
//     stripped stays stripped. Kept flags also mark the track handed over
//     across a restart, which forgets which rows the drain reached.
//   * The same validation as the DJ's: a press is refused with the drain's own
//     strip code when the drain would take the gesture back (DJ mode off,
//     switched off, no predecessor, a stem-blend or show-change seam, the
//     previous exit owning the seam, the pair not suiting it, no tempo for a
//     loop). The drain still judges it again, so a change between the press and
//     the drain is a recorded drop, never an unvalidated stamp.
//   * The one rule the operator is exempt from is the variety strip: it
//     rations the model's habit, and a manual press is exempt from the
//     automatic gates.
//   * `normal` is an ask too: a plain crossfade on that side, taking the DJ's
//     gesture off. It needs no validation. The length cap's own echo-out is the
//     station's, not an ask, so an exit `normal` on a capped track still airs it.

import type { SeamAskedBy, SeamAskRefusal, SeamAskSide, SeamOperatorAsk } from '../schemas/transitions.js';
import { TRANSITION_EFFECTS, type TransitionEffect } from '../settings/vocab.js';
import { ENTRY_EFFECTS } from './queue/pure.js';
import type { DjGestures, Track } from './queue/types.js';

type EntryEffect = (typeof ENTRY_EFFECTS)[number];
export type SeamAskEffect = TransitionEffect | 'normal';

export const isEntryEffect = (k: string): k is EntryEffect => (ENTRY_EFFECTS as readonly string[]).includes(k);

/** Which side an ask is on: a gesture names its own; `normal` and `null` take
 *  `side`, default entry (the seam into the next track). */
export function askSide(effect: SeamAskEffect | null, side?: SeamAskSide): SeamAskSide {
  if (effect == null || effect === 'normal') return side ?? 'entry';
  return isEntryEffect(effect) ? 'entry' : 'exit';
}

/** The drain's pair veto for an ENTRY gesture on the track after `prev`.
 *  Sweep and blend yield to a loop on the previous exit; dissolve and chop to
 *  a washout or a loop there (both shape the same outgoing ending). Else the
 *  measured pair must suit it (`fits`, mix.effectAllowedFor, asked only when
 *  nothing yielded first). */
export function entryVeto(kind: EntryEffect, prev: Track, fits: () => boolean): 'yields-to-exit' | 'pair-fit' | null {
  const yields = kind === 'sweep' || kind === 'blend' ? !!prev.loop : !!(prev.washout || prev.loop);
  if (yields) return 'yields-to-exit';
  return fits() ? null : 'pair-fit';
}

/** The drain's veto for an EXIT gesture on a track: a loop needs the track's
 *  measured tempo for its bar. A washout has none. */
export function exitVeto(kind: 'washout' | 'loop', bpm: number | null | undefined): 'no-tempo' | null {
  return kind === 'loop' && !(bpm != null && bpm > 0) ? 'no-tempo' : null;
}

export interface SeamAskInput {
  expectId: string;
  effect: SeamAskEffect | null;
  /** The next track, or null with nothing queued. */
  next: { id: string | null; sent: boolean; drained: boolean; stemSeam: boolean } | null;
  /** What it follows at the drain: the on-air track, or null. */
  prev: Track | null;
  djMode: boolean;
  /** settings.effectEnabled(effect), for a gesture. */
  enabled: boolean;
  /** mix.effectAllowedFor(effect, prev, next), asked only when it decides. */
  fits: () => boolean;
  /** The next track's measured tempo, for a loop. */
  bpm: number | null;
}

/** Why the press changes nothing, or null when it lands. The order is the
 *  drain's, so the reason is the one its strip would record. */
export function seamAskRefusal(i: SeamAskInput): SeamAskRefusal | null {
  if (!i.next || i.next.id !== i.expectId) return 'track-changed';
  if (i.next.sent || i.next.drained) return 'handed-over';
  if (i.effect == null || i.effect === 'normal') return null;
  if (!i.djMode) return 'dj-mode-off';
  if (!i.enabled) return 'switched-off';
  if (!i.prev) return 'no-predecessor';
  if (isEntryEffect(i.effect)) {
    if (i.next.stemSeam) return 'stem-seam';
    if (i.prev.showFade) return 'show-boundary';
    return entryVeto(i.effect, i.prev, i.fits);
  }
  return exitVeto(i.effect, i.bpm);
}

/** The track's operator ask after the press: one side set or cleared. Null
 *  once neither side holds an ask. */
export function nextOperatorAsk(
  current: SeamOperatorAsk | undefined,
  side: SeamAskSide,
  effect: SeamAskEffect | null,
  by: string | null,
): SeamOperatorAsk | null {
  const out: SeamOperatorAsk = { ...(current ?? {}) };
  delete out.by;
  if (effect == null) delete out[side];
  else if (side === 'entry') out.entry = effect as NonNullable<SeamOperatorAsk['entry']>;
  else out.exit = effect as NonNullable<SeamOperatorAsk['exit']>;
  if (out.entry == null && out.exit == null) return null;
  const sender = by ?? current?.by;
  return sender ? { ...out, by: sender } : out;
}

/** At the drain, before any strip: put the operator's side in place of the
 *  DJ's on the track's flags. A side the operator did not ask about is left
 *  as the DJ armed it. The length cap's auto-washout is armed after this, by
 *  the drain, so it is never an ask either way.
 *
 *  Once per track. The DJ's own flags are kept as `track.djGestures` and
 *  returned, for the drain to strip as it strips the track's, so the ledger
 *  reads the DJ's choice where it would without an ask. A later pass (a row a
 *  queue edit took back and the drain resends) finds them kept, overlays
 *  nothing and returns them, so a gesture the first pass stripped stays
 *  stripped, as the DJ's does. Null with no ask. */
export function overlayOperatorAsk(track: Track): DjGestures | null {
  if (track.djGestures) return track.djGestures;
  const ask = track.operatorAsk;
  if (!ask) return null;
  const dj: DjGestures = {};
  for (const k of [...TRANSITION_EFFECTS, 'washoutAuto'] as const) if (track[k]) dj[k] = true;
  track.djGestures = dj;
  if (ask.entry) {
    for (const k of ENTRY_EFFECTS) delete track[k];
    if (ask.entry !== 'normal') track[ask.entry] = true;
  }
  if (ask.exit) {
    delete track.washout;
    delete track.washoutAuto;
    delete track.loop;
    if (ask.exit !== 'normal') track[ask.exit] = true;
  }
  return dj;
}

/** Who decides each side of a track, for the seam read: the operator on a
 *  side their ask holds; else the DJ, when it decided this pick's seams
 *  (`djDecided`: an AI pick whose ask the drain recorded), whatever it chose
 *  there, a plain crossfade included. Null when neither side was decided. */
export function askedBySide(operatorAsk: SeamOperatorAsk | undefined, djDecided: boolean): SeamAskedBy | null {
  const out: SeamAskedBy = {};
  for (const side of ['entry', 'exit'] as const) {
    if (operatorAsk?.[side]) out[side] = 'operator';
    else if (djDecided) out[side] = 'dj';
  }
  return out.entry || out.exit ? out : null;
}

/** Whether the operator's ask owns the side `effect` sits on, which exempts
 *  that side from the anti-streak strip. */
export function operatorOwnsSide(track: Track, effect: TransitionEffect): boolean {
  const ask = track.operatorAsk as SeamOperatorAsk | undefined;
  return !!(ask && (isEntryEffect(effect) ? ask.entry : ask.exit));
}

