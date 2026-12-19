import * as settings from '../settings.js';

export function stemsEnabled(): boolean {
  return settings.get()?.transitions?.stemsEnabled !== false;
}

export function regularStemWorkingMode(): boolean {
  const transitions = settings.get()?.transitions;
  return transitions?.stemsEnabled !== false && transitions?.stemsStyle === 'new-style';
}

export function regularStemBlendsEnabled(): boolean {
  const transitions = settings.get()?.transitions;
  if (transitions?.stemsEnabled === false) return false;
  return transitions?.stemsStyle === 'new-style'
    ? transitions?.newStyleStemBlends === true
    : transitions?.stemBlends === true;
}

export function stemBeatsEnabled(): boolean {
  const transitions = settings.get()?.transitions;
  return transitions?.stemsEnabled !== false
    && transitions?.stemsStyle === 'new-style'
    && transitions?.newStyleStemBeats === true;
}

// Why New Style Stems, switched on, cannot run, or null. Every stem render
// needs the held pair that pair-aware drains give it (drain-policy.ts), so
// with transitions.pairDrain off (the eager-drain kill-switch) the new style
// stands down to the normal transition rather than turning pair drain on.
export function newStyleStandDown(): 'pair-drain-off' | null {
  const transitions = settings.get()?.transitions;
  const wanted = transitions?.stemsEnabled !== false && transitions?.stemsStyle === 'new-style'
    && (transitions?.newStyleStemBlends === true || transitions?.newStyleStemBeats === true);
  return wanted && transitions?.pairDrain === false ? 'pair-drain-off' : null;
}
