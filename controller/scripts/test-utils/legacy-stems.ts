// The switches `transitions.stemMixes` replaced (src/settings/stem-mixes.ts)
// can no longer be set by a patch, so the code behind them that has not been
// removed yet (#2661) is reached here instead: saves the patch, then puts the
// replaced switches over what the save derived. They start from the defaults
// they had and keep what earlier calls set. Goes with the Legacy code.
import * as settings from '../../src/settings.js';

const held = {
  stemsEnabled: true,
  stemsStyle: 'legacy' as 'legacy' | 'new-style',
  newStyleStemBlends: false,
  newStyleStemBeats: false,
  newStyleTempoMatch: false,
  stemBlends: false,
  pickTimeStems: false,
};

export async function updateReplacedStems(patch: { transitions?: Partial<typeof held> & Record<string, unknown> } & Record<string, unknown>) {
  const answer = await settings.update(patch);
  for (const k of Object.keys(held) as Array<keyof typeof held>) {
    if (patch.transitions?.[k] !== undefined) Object.assign(held, { [k]: patch.transitions[k] });
  }
  Object.assign(settings.get().transitions, held);
  return answer;
}
