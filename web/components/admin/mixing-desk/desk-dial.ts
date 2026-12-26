// The stem dial's picture of a real song change on the Mixing Desk. Pure.
//
// It follows the predicted faders the stem chart draws (stem-preview.ts), not a
// meter: the station publishes how a clip was rendered, not its live levels.
import { kick, swapTimes } from '../../stem-dial/geometry';
import type { DialState } from '../../stem-dial/StemDial';
import { STEM_NAMES, stemBeatPeriod, stemVolumes, type StemName, type StemTransition } from './stem-preview';

export type StemSwaps = Record<StemName, number>;

/** The faders without either song's level match, which is not part of the change. */
const faders = (transition: StemTransition, stem: StemName, seconds: number) =>
  stemVolumes({ ...transition, gainsDb: [0, 0] }, stem, seconds);

/** When each ring goes, in seconds into the clip. */
export function deskSwaps(transition: StemTransition): StemSwaps {
  const { timing, regular, durationSec } = transition;
  return swapTimes((stem, seconds) => faders(transition, stem, seconds), {
    duration: durationSec,
    handover: timing ? timing.handoverFrame / timing.sampleRate : 0,
    beat: stemBeatPeriod(transition),
    planned: [
      ...((regular?.vocalSwapSec ?? transition.vocalSwapSec) != null ? ['vocals' as const] : []),
      ...(regular?.handover ? ['vocals' as const, 'bass' as const] : []),
      ...(regular?.bassSwapSec != null ? ['bass' as const] : []),
    ],
  });
}

/** Seconds before the clip that the next record starts to show, and leans in. */
const WAIT_SEC = 10;
const LEAN_SEC = 4;
export const leaning = (transition: StemTransition, at: number): boolean =>
  at > -LEAN_SEC && at < transition.durationSec + 1.5;

type Parts = Pick<DialState, 'beat' | 'waiting' | 'rings'>;
/** One song, with nothing coming in. */
export const WHOLE: Parts = {
  beat: 0,
  waiting: 0,
  rings: Object.fromEntries(STEM_NAMES.map(stem => [stem, { since: -99, share: 0, muted: false }])) as DialState['rings'],
};

/** The dial `at` seconds into a stem clip; below 0 before it starts. */
export function deskDial(transition: StemTransition, swaps: StemSwaps, at: number): Parts {
  const { timing, durationSec } = transition;
  const period = stemBeatPeriod(transition);
  // The two share a beat until the clip lets the tempo go.
  const locked = !!timing && !!period && at > 0 && at < timing.releaseStartFrame / timing.sampleRate;
  const sinceBeat = locked ? (((at - timing.handoverFrame / timing.sampleRate) % period) + period) % period : 0;
  const share = (stem: StemName) => {
    if (at <= 0) return 0;
    if (at >= durationSec) return 1;
    // Stem Beats opens the next singer's fader long before anyone sings.
    if (timing && stem === 'vocals' && at < swaps.vocals) return 0;
    const { outgoing, incoming } = faders(transition, stem, at);
    return outgoing + incoming > 0 ? incoming / (outgoing + incoming) : Number(at >= swaps[stem]);
  };
  return {
    beat: locked ? kick(sinceBeat) : 0,
    waiting: at > -WAIT_SEC && at < swaps.drums ? 1 : 0,
    rings: Object.fromEntries(STEM_NAMES.map(stem => [stem, { since: at - swaps[stem], share: share(stem), muted: false }])) as DialState['rings'],
  };
}

const CHANGES: Record<StemName, [name: string, verb: string]> = {
  vocals: ['Vocals', 'change'], drums: ['Drums', 'change'], bass: ['Bass', 'changes'], other: ['The rest', 'changes'],
};

export const span = (seconds: number) => {
  const s = Math.max(1, Math.ceil(seconds - 0.05));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const partName = (stem: StemName): string => CHANGES[stem][0];

/** The caption under the record: what its rings show, or the part picked out.
 *  `at` is null while the station has no time for the clip, and `sure` is false
 *  while it only has a forecast. */
export function deskDialLine(transition: StemTransition, swaps: StemSwaps, at: number | null, sure: boolean, incoming: string, hot: StemName | null): string {
  const kind = transition.kind === 'stem-beats' ? 'Stem Beats' : 'Stem Blend';
  if (at == null) return `${kind} ready`;
  if (hot) return partLine(swaps, at, sure, incoming, hot);
  if (at < 0) return `${kind} in ${sure ? '' : 'about '}${span(-at)}`;
  const moved = STEM_NAMES.filter(stem => at >= swaps[stem]).length;
  if (moved === STEM_NAMES.length) return `All on ${incoming}`;
  return moved ? `${moved} of 4 parts on ${incoming}` : `${incoming} coming in`;
}

/** One part's own change, in words, for the ring or lane that is picked out. */
export function partLine(swaps: StemSwaps, at: number, sure: boolean, incoming: string, stem: StemName): string {
  const [name, verb] = CHANGES[stem];
  return at >= swaps[stem] ? `${name}: now ${incoming}` : `${name} ${verb} in ${sure ? '' : 'about '}${span(swaps[stem] - at)}`;
}
