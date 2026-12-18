// The operator's transition ask (#2511, POST /dj/seam/ask): every decision,
// pure, and the drain's own vetoes for a gesture on a pair, which the drain
// (queue.applyMixTransition) and the press both read, so the press refuses
// exactly what the drain would take back.
//
// The rules:
//   * The ask lands on an UPCOMING track the drain has not reached, named by
//     `expectId` as /dj/fade and /dj/skip name theirs: the first queued row
//     with that id that is not handed over (`askTarget`). Usually that is not
//     upcoming[0]: a pair-aware drain hands a track over as soon as a
//     successor is queued behind it, so with two tracks queued the open seam
//     is the one into the second (asks ahead, `asksAhead` on the seam read).
//     A track no longer queued changes nothing (`track-changed`).
//   * One ask per side, stored on the track (`track.operatorAsk`, so it rides
//     queue.json): an entry gesture shapes the seam INTO the track, an exit
//     gesture the seam OUT of it, as the seam read's `armed` does. The seam
//     into a track has its predecessor's exit on its other side: the track
//     queued ahead of it, or the on-air track for upcoming[0], which is handed
//     over, so its exit can never change here.
//   * Only before the drain reaches the track. Once applyMixTransition has run
//     on it its stamp is being written, so the ask is refused (`handed-over`)
//     rather than left for a drain that will never read it. One exception
//     (`entryReopened`, #2518): a row a queue edit took back after its drain,
//     unsent again, whose operator entry ask lapsed with the edit, takes a
//     fresh ENTRY ask for its new pair. The next drain writes that side again
//     from the ask (`track.askReopened`), since the once-per-track overlay
//     below would never read it. Its exit stays `handed-over`: the first
//     drain's exit strips stand.
//   * An entry ask is for one seam: the pair it was pressed on. It keeps the
//     id of the track it follows (`entryAfter`), and stands only while the
//     track still follows that one (`standingAsk`). A queue edit that puts
//     another track ahead of it (a move, a remove, a play-next) lapses the
//     entry side: the seam read lists it as lapsed (`operatorAskLapsed`)
//     instead of standing, the drain does not overlay it, and a row taken back
//     after its drain loses the operator's entry gesture when it is resent
//     behind another track. Every such edit takes the sent rows behind its
//     change back for the drain to resend, a remove included (#2518), so a
//     row the mixer already held is re-judged too. The seam goes back to the
//     DJ's (a plain crossfade on a resent row), never to an effect on a pair
//     the operator did not press it for. An order that comes back before the
//     drain brings the ask back. A lapse is not a strip: the drain records it
//     on the track (`operatorAskLapsed`, drained) and never in `mixDrops`. An
//     exit ask is the track's own ending, so it rides the track wherever it
//     moves. An ask stored before `entryAfter` existed has none and stands,
//     as it did. A row still in the mixer (a take-back the mixer refused)
//     keeps the stamps it was sent with, so the seam read shows its stored
//     ask beside them rather than a lapse its stamps contradict.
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
//     previous exit owning the seam or leaving it under six seconds, the pair
//     not suiting it, no tempo for a loop). The drain still judges it again, so a change between the press and
//     the drain is a recorded drop, never an unvalidated stamp. A predecessor
//     that is itself not drained yet is judged on the exit it would drain with
//     (`exitAsAsked`: the operator's exit ask on it over the DJ's flag); what
//     only its drain decides (the length cap's washout, a show-change cut, its
//     own strips) is left to the drain's second judgement.
//   * The one rule the operator is exempt from is the variety strip: it
//     rations the model's habit, and a manual press is exempt from the
//     automatic gates.
//   * `normal` is an ask too: a plain crossfade on that side, taking the DJ's
//     gesture off. It needs no validation. The length cap's own echo-out is the
//     station's, not an ask, so an exit `normal` on a capped track still airs it.

import type { SeamAskedBy, SeamAskLapse, SeamAskRefusal, SeamAskSide, SeamOperatorAsk } from '../schemas/transitions.js';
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

/** The shortest exit overlap an ENTRY gesture is armed over. Every entry
 *  gesture's envelope is a fraction of the overlap it is given, and the
 *  previous track's exit stamp is that overlap. A cold ending stamps 3 to 4 s
 *  (mix.endingCrossSecondsFor): a chop is then three quarter-note stabs, a
 *  sweep's filter closes in under two seconds and a dissolve's wash has no
 *  time to bloom, so the seam reads as a glitch and the tight cut the ending
 *  asked for is lost with it. Six seconds is the pair blend's own floor
 *  (mix.CROSS_MIN_SECONDS). */
export const ENTRY_MIN_CANVAS_SEC = 6;

/** Whether `prev`'s exit overlap is too short for an entry gesture. Only a
 *  STAMPED overlap is judged: a predecessor the drain has not reached carries
 *  none yet (the drain judges again once it does), and one without a stamp
 *  airs the station crossfade. A station whose own crossfade is under the
 *  floor is the operator's choice of short seams, so there the floor is that
 *  crossfade: a seam as long as the station's is never refused for length. */
export function entryCanvasTooShort(prev: Track, stationCrossSec: number | null | undefined): boolean {
  const own = prev.crossSec;
  if (typeof own !== 'number' || !Number.isFinite(own) || own < 0) return false;
  const station = typeof stationCrossSec === 'number' && Number.isFinite(stationCrossSec) && stationCrossSec > 0
    ? stationCrossSec : ENTRY_MIN_CANVAS_SEC;
  return own < Math.min(ENTRY_MIN_CANVAS_SEC, station) - 1e-9;
}

/** The drain's pair veto for an ENTRY gesture on the track after `prev`.
 *  Sweep and blend yield to a loop on the previous exit; dissolve and chop to
 *  a washout or a loop there (both shape the same outgoing ending). Then the
 *  previous exit must leave the gesture room (`entryCanvasTooShort`). Else the
 *  measured pair must suit it (`fits`, mix.effectAllowedFor, asked only when
 *  nothing refused first). */
export function entryVeto(
  kind: EntryEffect,
  prev: Track,
  fits: () => boolean,
  stationCrossSec?: number | null,
): 'yields-to-exit' | 'short-canvas' | 'pair-fit' | null {
  const yields = kind === 'sweep' || kind === 'blend' ? !!prev.loop : !!(prev.washout || prev.loop);
  if (yields) return 'yields-to-exit';
  if (entryCanvasTooShort(prev, stationCrossSec)) return 'short-canvas';
  return fits() ? null : 'pair-fit';
}

/** The drain's veto for an EXIT gesture on a track: a loop needs the track's
 *  measured tempo for its bar. A washout has none. */
export function exitVeto(kind: 'washout' | 'loop', bpm: number | null | undefined): 'no-tempo' | null {
  return kind === 'loop' && !(bpm != null && bpm > 0) ? 'no-tempo' : null;
}

/** Which queued row an ask naming `expectId` lands on: the first with that id
 *  the drain has not reached. A track queued twice is named by its open copy.
 *  -1 with `handed-over` when every row of that id is handed over, with
 *  `track-changed` when none is queued. */
export function askTarget(
  rows: readonly { id: string | null; handedOver: boolean }[],
  expectId: string,
): { index: number; reason?: undefined } | { index: -1; reason: 'track-changed' | 'handed-over' } {
  let named = false;
  for (let n = 0; n < rows.length; n++) {
    if (rows[n].id !== expectId) continue;
    if (!rows[n].handedOver) return { index: n };
    named = true;
  }
  return { index: -1, reason: named ? 'handed-over' : 'track-changed' };
}

/** A predecessor as the press reads its exit. Drained (or with no exit ask),
 *  its flags are what the drain left. Before its drain, the operator's exit
 *  ask on it is what the overlay will put there, so the press on the track
 *  behind it yields to that and not to the DJ's flag it replaces. */
export function exitAsAsked(prev: Track): Track {
  const exit = prev.operatorAsk?.exit;
  if (!exit || prev.djGestures) return prev;
  const out: Track = { ...prev };
  delete out.washout;
  delete out.washoutAuto;
  delete out.loop;
  if (exit !== 'normal') out[exit] = true;
  return out;
}

/** The ask as it stands on a track that follows `prevId`: an entry ask made
 *  behind another track has lapsed (see the rules above), an exit ask always
 *  stands. Undefined once no side does. */
export function standingAsk(ask: SeamOperatorAsk | undefined, prevId: string | null): SeamOperatorAsk | undefined {
  if (!ask) return undefined;
  if (ask.entry == null || ask.entryAfter === undefined || ask.entryAfter === prevId) return ask;
  const { entry: _entry, entryAfter: _after, ...rest } = ask;
  return rest.exit ? rest : undefined;
}

/** The entry ask that has lapsed on a track following `prevId`, or null. */
export function lapsedEntry(ask: SeamOperatorAsk | undefined, prevId: string | null): NonNullable<SeamOperatorAsk['entry']> | null {
  return ask?.entry != null && standingAsk(ask, prevId)?.entry == null ? ask.entry : null;
}

/** The lapse a track following `prevId` shows on the seam read before its
 *  drain, or null. Only for a row waiting for the drain: a sent row's stamps
 *  are in the mixer, so its stored ask is what it airs (see the rules). */
export function pendingLapse(ask: SeamOperatorAsk | undefined, prevId: string | null): SeamAskLapse | null {
  const effect = lapsedEntry(ask, prevId);
  return effect ? { side: 'entry', effect, reason: 'predecessor-changed', pressedAfter: ask?.entryAfter ?? null } : null;
}

/** May a fresh ENTRY ask land on this row, though the drain has reached it?
 *  Only while a queue edit has it back (unsent) and its operator entry ask
 *  lapsed with the edit, or a fresh one already reopened it (`reopened`,
 *  track.askReopened). Its exit side stays handed over. */
export function entryReopened(row: {
  sent: boolean;
  handedOver: boolean;
  ask: SeamOperatorAsk | undefined;
  prevId: string | null;
  reopened: boolean;
}): boolean {
  if (row.sent || !row.handedOver) return false;
  return row.reopened || lapsedEntry(row.ask, row.prevId) != null;
}

export interface SeamAskInput {
  expectId: string;
  effect: SeamAskEffect | null;
  /** The row the ask names (askTarget's), or null when no queued row has that
   *  id. A row of that id the drain has reached reads `sent` or `drained`. */
  next: { id: string | null; sent: boolean; drained: boolean; stemSeam: boolean } | null;
  /** What it follows at the drain: the track queued ahead of it, or the
   *  on-air track for upcoming[0] (through exitAsAsked), or null. */
  prev: Track | null;
  djMode: boolean;
  /** settings.effectEnabled(effect), for a gesture. */
  enabled: boolean;
  /** mix.effectAllowedFor(effect, prev, next), asked only when it decides. */
  fits: () => boolean;
  /** The next track's measured tempo, for a loop. */
  bpm: number | null;
  /** settings.crossfadeDuration, the floor's cap (entryCanvasTooShort). */
  stationCrossSec?: number | null;
}

/** Why the press changes nothing, or null when it lands. The order is the
 *  drain's, so the reason is the one its strip would record. `next` is the
 *  row askTarget chose, or the first of that id when none is open. */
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
    return entryVeto(i.effect, i.prev, i.fits, i.stationCrossSec);
  }
  return exitVeto(i.effect, i.bpm);
}

/** The track's operator ask after the press: one side set or cleared. Null
 *  once neither side holds an ask. An entry ask keeps the id of the track it
 *  was pressed behind (`prevId`; null with nothing before it), which is what
 *  standingAsk reads. Omitted, no id is kept and the ask never lapses. */
export function nextOperatorAsk(
  current: SeamOperatorAsk | undefined,
  side: SeamAskSide,
  effect: SeamAskEffect | null,
  by: string | null,
  prevId?: string | null,
): SeamOperatorAsk | null {
  const out: SeamOperatorAsk = { ...(current ?? {}) };
  delete out.by;
  if (side === 'entry') delete out.entryAfter;
  if (effect == null) delete out[side];
  else if (side === 'entry') {
    out.entry = effect as NonNullable<SeamOperatorAsk['entry']>;
    if (prevId !== undefined) out.entryAfter = prevId;
  } else out.exit = effect as NonNullable<SeamOperatorAsk['exit']>;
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
 *  stripped, as the DJ's does. Null with no ask.
 *
 *  `prevId` is the track this one follows at this drain. An entry ask pressed
 *  behind another track has lapsed (standingAsk): it comes off the stored ask
 *  and is not overlaid, so the DJ's entry stands. On a later pass its gesture
 *  was already overlaid, so it comes off the track's flags: a plain crossfade,
 *  since the DJ's own entry went at the overlay. The drain logs it
 *  (lapsedEntry) and keeps it for the seam read (`operatorAskLapsed`, never a
 *  drop). Omitted, nothing lapses.
 *
 *  A row reopened for a fresh entry ask (`askReopened`, entryReopened) is the
 *  one later pass that writes a side: its entry, from the ask as it stands. */
export function overlayOperatorAsk(track: Track, prevId?: string | null): DjGestures | null {
  const lapsed = prevId === undefined ? null : lapsedEntry(track.operatorAsk, prevId);
  if (lapsed) {
    track.operatorAskLapsed = { ...pendingLapse(track.operatorAsk, prevId!)!, drained: true };
    const standing = standingAsk(track.operatorAsk, prevId!);
    if (standing) track.operatorAsk = standing;
    else delete track.operatorAsk;
  }
  const reopened = track.askReopened === true;
  delete track.askReopened;
  if (track.djGestures) {
    if (reopened) {
      // A fresh entry ask taken on a row a queue edit had back (entryReopened):
      // the first overlay's entry goes, and the standing ask's takes its place.
      // Nothing standing (cleared, or it lapsed again): a plain crossfade.
      clearEntry(track);
      const entry = track.operatorAsk?.entry;
      if (entry && entry !== 'normal') track[entry] = true;
    } else if (lapsed && lapsed !== 'normal') delete track[lapsed];
    return track.djGestures;
  }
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

// Every entry gesture off a track, with the chop gate's period, which only a
// chop reads.
function clearEntry(track: Track) {
  for (const k of ENTRY_EFFECTS) delete track[k];
  delete track.chopPeriod;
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

