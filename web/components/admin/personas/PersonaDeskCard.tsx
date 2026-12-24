'use client';

// DJ mode, in a section of its own: what it does, a switch, and the moves it
// makes, played on two made-up songs before anyone has to turn it on. The words
// describe what the station does with the flag (settings.effectsActive and
// effectiveFrequency in the controller), so a change there is a change here.

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useController, useWatch, type Control } from 'react-hook-form';
import { Play, Square } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { Btn, Card, Pill, Toggle } from '../ui';
import { settingsHref } from '../settings/settings-link';
import iso from '../../iso/Iso.module.css';
import { FREQUENCIES } from './constants';
import { DeskDrawing, FADER_TRAVEL } from './DeskDrawing';
import {
  DESK_BINS, DESK_SEC, LEAD_SEC, MOVES, SEAM_SEC,
  deskFrequency, deskWave, seamAt, type DeskMove,
} from './desk-demo';
import { playDeskDemo, type DeskDemo } from './desk-demo-audio';
import type { PersonasFormValues, SettingsResponse } from './types';

type Effects = NonNullable<NonNullable<SettingsResponse['values']>['transitions']>['effects'];

interface PersonaDeskCardProps {
  index: number;
  control: Control<PersonasFormValues>;
  /** The station's own switch per move (Settings → DJ transition effects). */
  effects: Effects;
}

const frequencyLabel = (id: string) => FREQUENCIES.find(f => f.id === id)?.label ?? id;

function talkFact(frequency: string): string {
  if (frequency === 'silent') return 'Talk frequency is Silent, and DJ mode never overrides that.';
  const bumped = deskFrequency(frequency, true);
  const often = bumped === frequency
    ? `${frequencyLabel(frequency)} is already the top talk frequency, so that stays.`
    : `Set to ${frequencyLabel(frequency)}, it talks as often as ${frequencyLabel(bumped)}.`;
  return `${often} Lines between songs are trimmed to end before the singing starts.`;
}

const LANE = 40;
const bars = (values: number[]) => values.map((value, bin) => {
  const h = Math.sqrt(value) * (LANE - 6);
  return h < 0.8 ? '' : `M${bin + 0.5},${((LANE - h) / 2).toFixed(1)}v${h.toFixed(1)}`;
}).join('');

export function PersonaDeskCard({ index, control, effects }: PersonaDeskCardProps) {
  const djMode = useController({ control, name: `personas.${index}.djMode` });
  const frequency = useWatch({ control, name: `personas.${index}.frequency` }) || 'moderate';
  const on = !!djMode.field.value;

  const switchedOff = (id: DeskMove) => id !== 'plain' && effects?.[id] === false;
  // Until a move is picked, the demo shows what the switch gives.
  const [picked, setPicked] = useState<DeskMove | null>(null);
  const move = picked ?? (on ? MOVES.find(m => m.id !== 'plain' && !switchedOff(m.id))?.id ?? 'plain' : 'plain');
  const chosen = MOVES.find(m => m.id === move)!;

  const [playing, setPlaying] = useState(false);
  const [silent, setSilent] = useState(false);
  const demo = useRef<DeskDemo | null>(null);
  const tape = useRef<HTMLDivElement>(null);
  const crossfader = useRef<SVGGElement>(null);

  const stop = () => {
    demo.current?.dispose();
    demo.current = null;
    setPlaying(false);
  };
  const play = (next: DeskMove) => {
    demo.current?.dispose();
    demo.current = playDeskDemo(next, stop);
    setSilent(!demo.current);
    setPlaying(!!demo.current);
  };
  useEffect(() => () => demo.current?.dispose(), []);

  useEffect(() => {
    if (!playing) return;
    const fader = crossfader.current;
    let frame = 0;
    const tick = () => {
      const at = demo.current?.position() ?? 0;
      tape.current?.style.setProperty('--demo-at', `${at / DESK_SEC * 100}%`);
      fader?.setAttribute('transform', `translate(${(seamAt(at) * FADER_TRAVEL).toFixed(2)} 0)`);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      fader?.removeAttribute('transform');
    };
  }, [playing]);

  const flip = () => {
    stop();
    setPicked(null);
    djMode.field.onChange(!on);
  };

  const facts = [
    { title: 'Mixes the songs', text: 'Picks a move to suit each pair, or a plain crossfade when that fits best.' },
    {
      title: 'Plays in runs',
      text: frequency === 'silent'
        ? 'Not at Silent. At any other talk frequency it sometimes lines up two or three songs close in tempo and key.'
        : 'Sometimes lines up two or three songs close in tempo and key.',
    },
    { title: 'Talks more, and to time', text: talkFact(frequency) },
  ];

  return (
    <Card flat title="DJ mode" sub="mix the songs, or only talk between them">
      <div className="border border-ink">
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <div className={cn(iso.sheet, iso.grid, 'grid place-items-center border-b border-ink px-4 py-3 lg:border-r lg:border-b-0')}>
            <DeskDrawing live={on || (playing && move !== 'plain')} crossfader={crossfader} className="max-w-[270px] sm:max-w-[400px]" />
          </div>

          <div className="grid content-center gap-4 p-4 sm:p-6">
            <div className="grid gap-1.5">
              <h3 className="m-0 text-[20px] leading-tight font-extrabold tracking-[-0.02em] text-ink sm:text-[24px]">
                Mix the songs like a real DJ
              </h3>
              <p className="m-0 max-w-[60ch] text-[13px] leading-relaxed text-muted">
                With DJ mode off, every song simply crossfades into the next and this persona talks between them.
                Turn it on and the persona works the change itself.
              </p>
            </div>

            <div className={cn(
              'flex items-center justify-between gap-4 border px-4 py-3 transition-colors',
              on ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-ink',
            )}>
              <span className="text-[15px] font-bold text-ink">DJ mode is {on ? 'on' : 'off'}</span>
              <Toggle on={on} onClick={flip} ariaLabel="DJ mode" />
            </div>

            <dl className="m-0 grid gap-3">
              {facts.map(f => (
                <div key={f.title} className="grid gap-0.5">
                  <dt className="text-[13px] font-bold text-ink">{f.title}</dt>
                  <dd className="m-0 text-[12px] leading-relaxed text-muted">{f.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-ink p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Btn tone="accent" onClick={() => (playing ? stop() : play(move))}>
              {playing ? <Square size={13} aria-hidden /> : <Play size={13} aria-hidden />} {playing ? 'Stop' : `Hear the ${chosen.name.toLowerCase()}`}
            </Btn>
            <span className="flex items-center gap-4 text-xs text-muted">
              <span className="flex items-center gap-1.5"><i aria-hidden className="inline-block size-2.5 bg-ink" />Song A, ending</span>
              <span className="flex items-center gap-1.5"><i aria-hidden className="inline-block size-2.5 bg-[var(--accent)]" />Song B, starting</span>
            </span>
          </div>
          {silent && <p role="alert" className="m-0 text-sm text-destructive">This browser can’t play the demo.</p>}

          <div role="group" aria-label="Ways to change songs" className="grid grid-cols-2 gap-px border border-ink bg-ink sm:grid-cols-4 xl:grid-cols-7">
            {MOVES.map(m => (
              <button
                key={m.id}
                type="button"
                aria-pressed={move === m.id}
                onClick={() => { setPicked(m.id); if (playing) play(m.id); }}
                className={cn(
                  'relative grid cursor-pointer content-start gap-0.5 border-0 px-3 py-2.5 text-left transition-colors',
                  // The odd one out takes the spare cells, so the grid closes.
                  m.id === 'plain' && 'col-span-2 xl:col-span-1',
                  'focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[var(--accent)]',
                  move === m.id
                    ? 'bg-[color-mix(in_oklab,var(--accent)_14%,var(--bg))]'
                    : 'bg-bg hover:bg-[color-mix(in_oklab,var(--ink)_6%,var(--bg))]',
                )}
              >
                {move === m.id && <span aria-hidden className="absolute inset-x-0 top-0 h-[3px] bg-[var(--accent)]" />}
                <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-bold text-ink">
                  {m.name}
                  {switchedOff(m.id) && <Pill className="text-[8px]">Off here</Pill>}
                </span>
                <span className="text-[11px] leading-snug text-muted">{m.when}</span>
              </button>
            ))}
          </div>

          <div ref={tape} className="relative border border-separator-strong bg-[var(--ink-softer)]">
            <svg aria-hidden viewBox={`0 0 ${DESK_BINS} ${LANE * 2}`} preserveAspectRatio="none" className="block h-24 w-full">
              <rect
                x={LEAD_SEC / DESK_SEC * DESK_BINS}
                width={SEAM_SEC / DESK_SEC * DESK_BINS}
                height={LANE * 2}
                className="fill-[var(--ink-soft)]"
              />
              <path d={bars(deskWave(move, 'a'))} vectorEffect="non-scaling-stroke" strokeWidth="2.5" className="fill-none stroke-[var(--ink)]" />
              <path d={bars(deskWave(move, 'b'))} transform={`translate(0 ${LANE})`} vectorEffect="non-scaling-stroke" strokeWidth="2.5" className="fill-none stroke-[var(--accent)]" />
            </svg>
            {playing && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-[var(--demo-at,0%)] w-0.5 bg-ink" />}
          </div>

          <p className="m-0 text-sm leading-relaxed text-ink" aria-live="polite">
            <strong>{chosen.name}:</strong> {chosen.listen}
            {switchedOff(move) && ' This move is switched off for the whole station.'}
          </p>
          <p className="m-0 text-xs leading-relaxed text-muted">
            The demo is made in your browser and never goes on air. On air the persona chooses the move, and the station
            drops one that doesn’t suit the two songs’ tempo and key, so analyse your library to get the best of it.{' '}
            {/* A new tab: the editor may hold unsaved changes. */}
            <Link
              href={settingsHref('broadcast', 'dj-transition-effects')}
              target="_blank"
              className="font-bold text-ink underline underline-offset-2 hover:text-vermilion"
            >
              Choose which moves are allowed
            </Link>
          </p>
        </div>
      </div>
    </Card>
  );
}
