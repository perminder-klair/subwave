'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { STEM_NAMES, type StemName } from '../mixing-desk/stem-preview';
import type { DemoMode } from './stem-demo';
import { playStemDemo, type StemDemo } from './stem-demo-audio';

/** The ways across, and what to listen for in each. */
export const DEMO_MODES: { id: DemoMode; name: string; what: string; listen: string }[] = [
  {
    id: 'crossfade', name: 'Ordinary crossfade',
    what: 'One whole song fades down while the other fades up.',
    listen: 'Halfway through, two singers and two basslines are playing over each other.',
  },
  {
    id: 'stem-blend', name: 'Stem Blend',
    what: 'The parts fade separately, and one of the new song’s parts waits its turn.',
    listen: 'Song B’s singer holds back until song A’s has nearly gone, so they don’t compete.',
  },
  {
    id: 'stem-beats', name: 'Stem Beats',
    what: 'Both songs lock to one beat, then swap parts on it, the way a club DJ would.',
    listen: 'Song B’s drums build up underneath, then bass and melody change hands in four beats.',
  },
];

/** The ways worth showing. Stem mixes leave Stem Beats out for now (controller
 *  settings/stem-mixes.ts), so it is offered only where the station uses it. */
export const demoWays = (status: Partial<Record<DemoMode, 'on' | 'off'>>) =>
  DEMO_MODES.filter(m => m.id !== 'stem-beats' || status['stem-beats'] === 'on');

/** Plays the made-up demo: which way across, which parts are heard, and where it is. */
export function useStemDemo(first: DemoMode) {
  const [mode, setMode] = useState(first);
  const [heard, setHeard] = useState<ReadonlySet<StemName>>(() => new Set(STEM_NAMES));
  const [playing, setPlaying] = useState(false);
  const [silent, setSilent] = useState(false);
  const demo = useRef<StemDemo | null>(null);
  useEffect(() => () => demo.current?.dispose(), []);
  const position = useCallback((): number | null => demo.current?.position() ?? null, []);

  const stop = () => {
    demo.current?.dispose();
    demo.current = null;
    setPlaying(false);
  };
  const play = (next: DemoMode) => {
    demo.current?.dispose();
    demo.current = playStemDemo(next, heard, stop);
    setSilent(!demo.current);
    setPlaying(!!demo.current);
  };
  return {
    mode, heard, playing,
    /** The browser has no way to play it. */
    silent,
    /** Seconds into the demo, or null when it isn't playing. */
    position,
    playOrStop: () => (playing ? stop() : play(mode)),
    /** Choosing another way while it plays starts that one. */
    pick: (next: DemoMode) => { setMode(next); if (playing) play(next); },
    toggle: (stem: StemName) => {
      const now = new Set(heard);
      if (!now.delete(stem)) now.add(stem);
      demo.current?.setHeard(stem, now.has(stem));
      setHeard(now);
    },
  };
}
