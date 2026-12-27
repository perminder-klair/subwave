// What the Mixing Desk shows, and when: which song has which colour, when the
// four parts take the waveform's place, and the one sentence about the change
// coming up. Pure. Every time here is epoch ms on the listener's clock, with the
// operator's sync offset already added.
import type { MixingDeskStatus } from '../stems/MixingDeskStatusIcon';
import { span } from './desk-dial';
import { stemMoments, stemStyle, type StemTransition } from './stem-preview';

const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** The parts open as the record leans back, and close as it straightens (desk-dial.ts `leaning`). */
const OPEN_BEFORE_MS = 4_000;
const CLOSE_AFTER_MS = 1_500;
export const lanesOpenAt = (startAt: number): number => startAt - OPEN_BEFORE_MS;
export const lanesCloseAt = (endAt: number): number => endAt + CLOSE_AFTER_MS;

/** The view the operator picked for one pair. `early` is a pick made before the
 *  parts were due: it is a look ahead, so it gives way when they open. */
export interface ViewPick { pair: string; lanes: boolean; early: boolean }

/** Whether the four parts have the waveform's place. `busy` is an operator syncing
 *  by ear, who never has the waveform taken away, except by their own pick. */
export function lanesShown(pick: ViewPick | null, pair: string | null, now: number, openAt: number, busy: boolean): boolean {
  const due = now >= openAt;
  if (pick && pick.pair === pair && !(pick.early && due)) return pick.lanes;
  return due && !busy;
}

/** The next moment after `now` that a countdown to `target` shows a new number:
 *  its whole seconds, less the 50 ms `span` (desk-dial.ts) rounds away. */
export function nextCount(now: number, target: number): number {
  const into = (((now - target + 50) % 1000) + 1000) % 1000;
  return now + 1000 - into;
}

/** A song that has just come in keeps the incoming colour this long after the
 *  change, then takes the outgoing one, ready for the next change. */
export const SETTLE_WAIT_MS = 2_000;
const SETTLE_MS = 3_000;
/** A waveform is redrawn for each new colour, so it changes in steps. */
const SETTLE_STEPS = 8;

/** How much of the incoming colour the song on air still has, 1 to 0. */
export const incomingTint = (now: number, settleFrom: number): number =>
  1 - Math.floor(clamp((now - settleFrom) / SETTLE_MS) * SETTLE_STEPS) / SETTLE_STEPS;
export const settleTimes = (settleFrom: number): number[] =>
  Array.from({ length: SETTLE_STEPS }, (_, step) => settleFrom + (step + 1) * SETTLE_MS / SETTLE_STEPS);

/** How far the record has faded to the incoming look, for a change that swaps
 *  no ring: in with the crossfade, and out again as the song settles. */
export function recordDissolve(now: number, startedAt: number, crossSec: number, settleFrom: number): number {
  if (!(startedAt > 0)) return 0;
  const fadeMs = Math.max(0.8, Math.min(20, crossSec)) * 1000;
  const shown = Math.min(clamp((now - startedAt) / fadeMs), 1 - clamp((now - settleFrom) / SETTLE_MS));
  return shown * shown * (3 - 2 * shown);
}

/** The zoom that stretches one span of the view over the whole of it. `left` and
 *  `width` are shares of the view. A span that isn't in view gets no zoom. */
export function spanZoom(left: number, width: number): { scale: number; origin: number } {
  if (!(width > 0) || width >= 1 || left >= 1 || left + width <= 0) return { scale: 1, origin: 0.5 };
  return { scale: 1 / width, origin: left / (1 - width) };
}

export interface DeskChange { lead: string; song: string; detail: string }

/** The stem change in words. `at` is seconds into its clip, null while the
 *  station has no time for it, and `sure` is false while it only has a forecast. */
export function stemChangeWords(transition: StemTransition, at: number | null, sure: boolean,
  outgoing: string, incoming: string): DeskChange {
  const kind = transition.kind === 'stem-beats' ? 'Stem Beats' : 'Stem Blend';
  const about = sure ? '' : 'about ';
  const live = at != null && at >= 0 && sure;
  const lead = live ? 'Blending into' : `${kind} into`;
  if (at == null) return { lead, song: incoming, detail: 'Ready, with no start time yet' };
  if (!live) {
    const style = stemStyle(transition).replace(kind, '').replace(/^ · /, '').toLowerCase();
    return { lead, song: incoming,
      detail: [at < 0 ? `In ${about}${span(-at)}` : 'Any moment now', `${Math.round(transition.durationSec)} s long`, style].filter(Boolean).join(' · ') };
  }
  const next = stemMoments(transition).find(moment => moment.at > at && moment.at < transition.durationSec);
  return { lead, song: incoming,
    detail: next ? `${next.label} in ${span(next.at - at)}` : `${outgoing} is gone in ${span(transition.durationSec - at)}` };
}

/** Any other change. `label` is the seam the mixer has been given, null before it is. */
export function plainChangeWords(song: string | null, label: string | null, inSec: number | null): DeskChange {
  if (!song) return { lead: 'Nothing queued', song: '', detail: 'The fallback playlist follows' };
  const when = inSec == null ? '' : inSec > 0 ? `In about ${span(inSec)}` : 'Any moment now';
  if (!label) return { lead: 'Next:', song, detail: when ? `${when} · the change is not decided yet` : 'The change is not decided yet' };
  return { lead: `${label === 'Normal' ? 'Crossfade' : label.replace(/^Stem blend$/, 'Stem Blend')} into`, song, detail: when };
}

export type DeskReadiness = { state: MixingDeskStatus; word: string };
/** The header's one word on the pair: the kind of change it is ready for. */
export function deskReadiness(blend: MixingDeskStatus | undefined, stemBeats: MixingDeskStatus | undefined): DeskReadiness {
  if (blend === 'verified') return { state: 'verified', word: 'Stem Blend ready' };
  if (stemBeats === 'verified') return { state: 'verified', word: 'Stem Beats ready' };
  if (blend === 'suitable') return { state: 'suitable', word: 'Can Stem Blend' };
  if (stemBeats === 'suitable') return { state: 'suitable', word: 'Can use Stem Beats' };
  if (blend === 'unavailable' && stemBeats === 'unavailable') return { state: 'unavailable', word: 'No stem mix' };
  return { state: 'unknown', word: 'Checking the pair' };
}
