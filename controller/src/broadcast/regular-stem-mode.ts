import { hotMixOf } from '../music/hot-mix-policy.js';
import * as settings from '../settings.js';

/** The operator's switch, whatever stands the mixes down. */
export function stemMixesOn(): boolean {
  return settings.get()?.transitions?.stemMixes === true;
}

// Why stem mixes, switched on, cannot run, or null. Each one stands them down
// to the normal transition; neither switch is ever turned on for them.
//   pair-drain-off  every stem render needs the held pair that pair-aware
//                   drains give it (drain-policy.ts), and transitions.pairDrain
//                   off is the eager-drain kill-switch.
//   grids-off       both mix types are planned from whole-track grids and the
//                   cues prepared from them, which are not read while
//                   audio.wholeTrackBeatGrids is off. The cues are kept: each
//                   is tied to its grid's revision and source, so it is used
//                   again only while both are still current when grids are back.
export function newStyleStandDown(): 'pair-drain-off' | 'grids-off' | null {
  if (!stemMixesOn()) return null;
  if (settings.get()?.transitions?.pairDrain === false) return 'pair-drain-off';
  if (settings.get()?.audio?.wholeTrackBeatGrids !== true) return 'grids-off';
  return null;
}

const stemMixesRun = () => stemMixesOn() && newStyleStandDown() === null;

// One switch allows both mixes; which one a pair gets is decided for the pair
// (stem-beats-prep-policy.ts stemBeatsGoFirst). So these two answer alike, and a
// caller asks about the mix it is about to make.
export const regularStemBlendsEnabled = (): boolean => stemMixesRun();
export const stemBeatsEnabled = (): boolean => stemMixesRun();

/** Whether the operator wants Stem Beats tried first for a pair that suits both. */
export function stemBeatsPreferred(): boolean {
  return settings.get()?.transitions?.stemMixFirst === 'beats';
}

/** Whether a stem mix may carry the seam into this show's track. A Hot Mix show
 *  keeps to its own transitions, a pair it can't beat-match included, unless its
 *  `hotMix.stemMixes` lets stem mixes take those pairs. A seam it does beat-match
 *  is never a stem mix, whatever the switch. */
export function stemMixesAllowedIn(show: Parameters<typeof hotMixOf>[0]): boolean {
  const hm = hotMixOf(show);
  return hm == null || hm.stemMixes === true;
}

/** Whether the DJ's searches lean towards the tempo of the track a pick follows
 *  (music/tempo-lean.ts): only while a Stem Blend can run, because that is the
 *  mix that needs two tempos close together. */
export function pickTempoLeanEnabled(): boolean {
  return regularStemBlendsEnabled();
}
