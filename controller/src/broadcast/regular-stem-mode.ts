import * as settings from '../settings.js';

export function stemsEnabled(): boolean {
  return settings.get()?.transitions?.stemsEnabled !== false;
}

export function regularStemWorkingMode(): boolean {
  const transitions = settings.get()?.transitions;
  return transitions?.stemsEnabled !== false && transitions?.stemsStyle === 'new-style';
}

// The New Style switches as saved, before anything that stands them down.
function newStyleWanted() {
  const transitions = settings.get()?.transitions;
  return {
    blends: transitions?.stemsEnabled !== false && transitions?.stemsStyle === 'new-style' && transitions?.newStyleStemBlends === true,
    beats: transitions?.stemsEnabled !== false && transitions?.stemsStyle === 'new-style' && transitions?.newStyleStemBeats === true,
  };
}

// Why New Style Stems, switched on, cannot run, or null. Each one stands the
// new style down to the normal transition; neither switch is ever turned on
// for it.
//   pair-drain-off  every stem render needs the held pair that pair-aware
//                   drains give it (drain-policy.ts), and transitions.pairDrain
//                   off is the eager-drain kill-switch.
//   grids-off       both mix types are planned from whole-track grids and the
//                   cues prepared from them, which are not read while
//                   audio.wholeTrackBeatGrids is off. The cues are kept: each
//                   is tied to its grid's revision and source, so it is used
//                   again only while both are still current when grids are back.
export function newStyleStandDown(): 'pair-drain-off' | 'grids-off' | null {
  const wanted = newStyleWanted();
  if (!wanted.blends && !wanted.beats) return null;
  if (settings.get()?.transitions?.pairDrain === false) return 'pair-drain-off';
  if (settings.get()?.audio?.wholeTrackBeatGrids !== true) return 'grids-off';
  return null;
}

export function regularStemBlendsEnabled(): boolean {
  const transitions = settings.get()?.transitions;
  if (transitions?.stemsEnabled === false) return false;
  return transitions?.stemsStyle === 'new-style'
    ? newStyleWanted().blends && newStyleStandDown() === null
    : transitions?.stemBlends === true;
}

/** Whether a New Style Stem Blend stretches the outgoing track onto the
 *  incoming tempo (broadcast/stem-tempo-match.ts). Read by the render and by
 *  the Mixing Desk's "can this pair blend", so the two never disagree. */
export function newStyleTempoMatchEnabled(): boolean {
  return settings.get()?.transitions?.newStyleTempoMatch === true;
}

/** Whether the DJ's searches lean towards the tempo of the track a pick follows
 *  (music/tempo-lean.ts): only while New Style Stem Blend can run, because that
 *  is the mix that needs two tempos close together. */
export function pickTempoLeanEnabled(): boolean {
  return regularStemWorkingMode() && regularStemBlendsEnabled();
}

export function stemBeatsEnabled(): boolean {
  return newStyleWanted().beats && newStyleStandDown() === null;
}
