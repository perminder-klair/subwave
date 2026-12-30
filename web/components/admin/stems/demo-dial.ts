// The stem dial's picture of one moment of the Stems page's demo. Pure.
import { TURN, kick, swapTimes } from '../../stem-dial/geometry';
import type { DialState } from '../../stem-dial/StemDial';
import { STEM_NAMES, type StemName } from '../mixing-desk/stem-preview';
import { BEAT, DEMO_LEAD_SEC, demoChangeSec, demoLevel, demoLoudness, type DemoMode } from './stem-demo';

const levels = (mode: DemoMode, stem: StemName, at: number) =>
  ({ outgoing: demoLevel(mode, 'a', stem, at), incoming: demoLevel(mode, 'b', stem, at) });
const swapsOf = (mode: DemoMode, sync: { handover?: number; beat?: number }) =>
  swapTimes((stem, t) => levels(mode, stem, DEMO_LEAD_SEC + t), { duration: demoChangeSec(mode), ...sync });

/** Seconds into the change that each ring goes. An ordinary crossfade has none:
 *  it moves the whole song at once, so the whole record turns into the next. */
export const DEMO_SWAPS: Record<DemoMode, Record<StemName, number> | null> = {
  crossfade: null,
  'stem-blend': swapsOf('stem-blend', {}),
  'stem-beats': swapsOf('stem-beats', { handover: 8, beat: BEAT }),
};

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (v: number) => v * v * (3 - 2 * v);

export function demoDial(mode: DemoMode, at: number, heard: ReadonlySet<StemName>): DialState {
  const t = at - DEMO_LEAD_SEC;
  const duration = demoChangeSec(mode);
  const swaps = DEMO_SWAPS[mode];
  const changing = t > 0 && t < duration;
  const share = (stem: StemName) => {
    // Stem Beats opens the next singer's fader long before anyone sings, so its
    // vocals would read half way across: say nothing until the ring goes.
    if (mode === 'stem-beats' && stem === 'vocals' && swaps && t < swaps.vocals) return 0;
    const { outgoing, incoming } = levels(mode, stem, at);
    return outgoing + incoming > 0 ? incoming / (outgoing + incoming) : 0;
  };
  return {
    turn: TURN * at,
    beat: mode === 'stem-beats' && changing ? kick(t % BEAT) : 0,
    // The next record's rim comes into view before the change, and is covered
    // again once its drums, the outer ring, are on top.
    waiting: swaps ? ease(clamp((t + 3) / 2)) * clamp((swaps.drums - t) / 0.3) : 0,
    dissolve: swaps ? 0 : ease(clamp(t / duration)),
    voice: heard.has('vocals') ? Math.max(demoLoudness(mode, 'a', 'vocals', at), demoLoudness(mode, 'b', 'vocals', at)) : 0,
    rings: Object.fromEntries(STEM_NAMES.map(stem => [stem, {
      since: t - (swaps?.[stem] ?? duration), share: share(stem), muted: !heard.has(stem),
    }])) as DialState['rings'],
  };
}

/** The same moment in words. */
export function demoDialLine(mode: DemoMode, at: number): string {
  const t = at - DEMO_LEAD_SEC;
  const swaps = DEMO_SWAPS[mode];
  const moved = swaps ? STEM_NAMES.filter(stem => t >= swaps[stem]).length : 0;
  if (t >= demoChangeSec(mode) || moved === STEM_NAMES.length) return 'All on song B';
  if (t <= 0) return 'All on song A';
  if (!swaps) return 'Both songs at once';
  return moved ? `${moved} of 4 parts on song B` : 'Song B coming in underneath';
}
