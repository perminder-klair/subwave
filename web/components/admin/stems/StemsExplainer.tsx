'use client';

// What a stem is, shown rather than told: one lane per part, song A above the
// line and song B below it, and three ways across. The words a reader needs
// are in HTML; the drawing is decoration to a screen reader.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioWaveform, Drum, Guitar, Mic, Play, Square, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { Btn, Card, Pill } from '../ui';
import { STEM_NAMES, type StemName } from '../mixing-desk/stem-preview';
import { StemDial, type StemDialHandle } from '../../stem-dial/StemDial';
import { demoDial, demoDialLine } from './demo-dial';
import { DEMO_BINS, DEMO_LEAD_SEC, DEMO_SEC, demoChangeSec, demoWave, type DemoMode } from './stem-demo';
import { playStemDemo, type StemDemo } from './stem-demo-audio';

const PARTS: Record<StemName, { name: string; icon: LucideIcon }> = {
  vocals: { name: 'Vocals', icon: Mic },
  drums: { name: 'Drums', icon: Drum },
  bass: { name: 'Bass', icon: AudioWaveform },
  other: { name: 'The rest', icon: Guitar },
};

const MODES: { id: DemoMode; name: string; what: string; listen: string }[] = [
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

const HEIGHT = 48;
const bars = (values: number[], up: boolean) => values.map((value, bin) => {
  const h = Math.sqrt(value) * (HEIGHT / 2 - 2);
  return h < 0.4 ? '' : `M${bin + 0.5},${HEIGHT / 2}v${(up ? -h : h).toFixed(1)}`;
}).join('');

export function StemsExplainer({ status }: { status: Partial<Record<DemoMode, 'on' | 'off'>> }) {
  const [mode, setMode] = useState<DemoMode>('crossfade');
  const [heard, setHeard] = useState<ReadonlySet<StemName>>(() => new Set(STEM_NAMES));
  const [playing, setPlaying] = useState(false);
  const [silent, setSilent] = useState(false);
  const demo = useRef<StemDemo | null>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const dial = useRef<StemDialHandle>(null);
  const [hot, setHot] = useState<StemName | null>(null);
  // Where the dial is: it stays where the demo stopped until another begins.
  const at = useRef(0);
  const [line, setLine] = useState(() => demoDialLine('crossfade', 0));
  const show = useCallback((seconds: number) => {
    at.current = seconds;
    dial.current?.draw(demoDial(mode, seconds, heard));
    setLine(demoDialLine(mode, seconds));
  }, [mode, heard]);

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
  useEffect(() => () => demo.current?.dispose(), []);

  useEffect(() => {
    if (!playing) {
      show(at.current);
      return;
    }
    let frame = 0;
    const tick = () => {
      const seconds = demo.current?.position() ?? at.current;
      lanes.current?.style.setProperty('--demo-at', `${seconds / DEMO_SEC * 100}%`);
      show(seconds);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, show]);

  const toggle = (stem: StemName) => {
    const next = new Set(heard);
    if (!next.delete(stem)) next.add(stem);
    demo.current?.setHeard(stem, next.has(stem));
    setHeard(next);
  };
  const chosen = MODES.find(m => m.id === mode)!;

  return (
    <Card bodyClass="!p-0" anchor="stems-demo">
      <div className="grid gap-2 border-b border-ink p-4 sm:p-5">
        <h2 className="m-0 text-[22px] leading-tight font-extrabold tracking-[-0.02em] text-ink">A song is four parts mixed together</h2>
        <p className="max-w-[68ch] text-sm leading-relaxed text-muted">
          Vocals, drums, bass, and everything else. The station can split a finished song back into those parts,
          and each one is called a <strong className="text-ink">stem</strong>. With stems it can change songs one part
          at a time instead of fading everything at once. Pick a way across and press play.
        </p>
      </div>

      <div role="group" aria-label="Ways to change songs" className="grid border-b border-ink md:grid-cols-3">
        {MODES.map(m => (
          <button key={m.id} type="button" aria-pressed={mode === m.id}
            onClick={() => { if (m.id !== mode) at.current = 0; setMode(m.id); if (playing) play(m.id); }}
            className={cn(
              'relative grid cursor-pointer content-start gap-1 border-ink p-4 text-left transition-colors max-md:[&:not(:first-child)]:border-t md:[&:not(:first-child)]:border-l',
              'focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[var(--accent)]',
              mode === m.id ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--ink-soft)]',
            )}>
            {mode === m.id && <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-[var(--accent)]" />}
            <span className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
              {m.name}
              {status[m.id] && <Pill tone={status[m.id] === 'on' ? 'accent' : undefined}>{status[m.id] === 'on' ? 'On here' : 'Off here'}</Pill>}
            </span>
            <span className="text-xs leading-relaxed text-muted">{m.what}</span>
          </button>
        ))}
      </div>

      <div className="grid gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Btn tone="accent" onClick={() => (playing ? stop() : play(mode))}>
            {playing ? <Square size={13} /> : <Play size={13} />} {playing ? 'Stop' : 'Play the demo'}
          </Btn>
          <span className="flex items-center gap-4 text-xs text-muted">
            <span className="flex items-center gap-1.5"><i aria-hidden className="inline-block size-2.5 bg-ink" />Song A, ending</span>
            <span className="flex items-center gap-1.5"><i aria-hidden className="inline-block size-2.5 bg-[var(--accent)]" />Song B, starting</span>
          </span>
        </div>
        {silent && <p role="alert" className="text-sm text-destructive">This browser can’t play the demo.</p>}

        <div className="grid grid-cols-1 items-center gap-x-6 gap-y-4 lg:grid-cols-[auto_minmax(0,1fr)]">
          <div className="grid justify-items-center gap-2">
            <StemDial ref={dial} loose className="[--dial:min(17rem,72vw)]" songs={['SONG A', 'SONG B']}
              tilted={playing && mode !== 'crossfade'} hot={hot} onHover={setHot} onPress={toggle} />
            <p className="text-xs font-semibold text-ink">{line}</p>
          </div>
          <div ref={lanes} className="grid gap-1.5">
            {STEM_NAMES.map(stem => {
              const { name, icon: Icon } = PARTS[stem];
              const on = heard.has(stem);
              const Speaker = on ? Volume2 : VolumeX;
              return (
                <div key={stem} onPointerEnter={e => { if (e.pointerType === 'mouse') setHot(stem); }} onPointerLeave={() => setHot(null)}
                  className="grid grid-cols-[7.25rem_minmax(0,1fr)] items-stretch gap-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
                  <button type="button" aria-pressed={on} onClick={() => toggle(stem)}
                    title={on ? `Mute ${name.toLowerCase()}` : `Hear ${name.toLowerCase()}`}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 border px-2.5 text-left text-xs font-semibold transition-colors',
                      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
                      on ? 'border-ink text-ink' : 'border-dashed border-separator-strong text-muted',
                      hot === stem && 'bg-[var(--ink-soft)]',
                    )}>
                    <Icon size={15} aria-hidden className="shrink-0" />
                    <span className="min-w-0 flex-1">{name}</span>
                    <Speaker size={13} aria-hidden className="shrink-0" />
                  </button>
                  <div className={cn('relative h-12 border border-separator-strong bg-[var(--ink-softer)] transition-opacity', !on && 'opacity-25')}>
                    <svg aria-hidden viewBox={`0 0 ${DEMO_BINS} ${HEIGHT}`} preserveAspectRatio="none" className="block h-full w-full">
                      <rect x={DEMO_LEAD_SEC / DEMO_SEC * DEMO_BINS} width={demoChangeSec(mode) / DEMO_SEC * DEMO_BINS} height={HEIGHT} className="fill-[var(--ink-soft)]" />
                      <path d={bars(demoWave(mode, 'a', stem), true)} vectorEffect="non-scaling-stroke" strokeWidth="2.5" className="fill-none stroke-[var(--ink)]" />
                      <path d={bars(demoWave(mode, 'b', stem), false)} vectorEffect="non-scaling-stroke" strokeWidth="2.5" className="fill-none stroke-[var(--accent)]" />
                    </svg>
                    {playing && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-[var(--demo-at,0%)] w-0.5 bg-ink" />}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <p className="text-sm leading-relaxed text-ink" aria-live="polite"><strong>Listen for:</strong> {chosen.listen}</p>
        <p className="text-xs leading-relaxed text-muted">
          Press a part’s name, or its ring on the record, to mute it in both songs. The shaded stretch is the changeover. The demo’s tune is made up
          in your browser: it plays only to you, never on air.
        </p>
      </div>
    </Card>
  );
}
