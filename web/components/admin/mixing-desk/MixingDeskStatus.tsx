'use client';

// The desk header's word on the pair, song on air to next song. One word at rest;
// a press shows what it stands on. The list floats over the desk, so opening it
// moves nothing.

import { useId, useState } from 'react';
import { ArrowLeftToLine, ArrowRightToLine, AudioLines, Check, ChevronDown, CircleDot, CircleHelp, Disc3, X } from 'lucide-react';
import { useStationFeed } from '../../../hooks/useStationFeed';
import { cn } from '../../../lib/cn';
import { deskReadiness } from './desk-view';
import { cueStatusLabel, gridStatusLabel, MixingDeskStatusIcon, pairStatusLabel, showsStemBeatsCues } from './MixingDeskStatusIcon';
import { useVisualEvents } from './visual-events';

const MARK = { verified: Check, ready: Check, suitable: CircleDot, unavailable: X, unknown: CircleHelp };
const grid = (found: boolean | null | undefined) => found == null ? 'unknown' as const : found ? 'ready' as const : 'unavailable' as const;

export function MixingDeskStatus() {
  const { nowPlaying } = useStationFeed();
  const status = useVisualEvents().data?.stemStatus;
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!nowPlaying?.subsonic_id) return null;
  const cues = showsStemBeatsCues(status?.regular, status?.stemBeats);
  const head = cues ? status?.incomingCue ?? 'unknown' : grid(status?.currentHeadGrid);
  const tail = cues ? status?.outgoingCue ?? 'unknown' : grid(status?.currentTailGrid);
  const blend = status?.regular ?? 'unknown';
  const beats = status?.stemBeats ?? 'unknown';
  const { state, word } = deskReadiness(status?.regular, status?.stemBeats);
  const Mark = MARK[state];
  const rows = [
    { icon: ArrowLeftToLine, state: head, label: cues ? cueStatusLabel('Incoming', head) : gridStatusLabel('Current head', head), edge: true },
    { icon: ArrowRightToLine, state: tail, label: cues ? cueStatusLabel('Outgoing', tail) : gridStatusLabel('Current tail', tail), edge: true },
    { icon: AudioLines, state: blend, label: pairStatusLabel('Stem Blend', blend), edge: false },
    { icon: Disc3, state: beats, label: pairStatusLabel('Stem Beats', beats), edge: false },
  ];
  return <div className="relative"
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
    <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(value => !value)}
      className="v3-focus flex min-h-6 cursor-pointer items-center gap-1.5 text-[12px] font-semibold text-ink max-sm:min-h-9">
      <Mark size={14} strokeWidth={2.4} aria-hidden="true" />
      {word}
      <ChevronDown size={13} aria-hidden="true" className={cn('text-muted transition-transform', open && 'rotate-180')} />
    </button>
    {/* Focusable, so a press on the list itself doesn't blur it shut. */}
    <ul id={listId} hidden={!open} tabIndex={-1}
      className="absolute top-full right-0 z-20 mt-2 w-max max-w-[min(20rem,80vw)] space-y-2 border border-ink bg-[var(--card-bg)] p-3 text-[12px] text-ink outline-none">
      {rows.map(row => <li key={row.label} className="flex items-center gap-3">
        <span className="flex w-8 shrink-0" aria-hidden="true">
          <MixingDeskStatusIcon icon={row.icon} state={row.state} label="" grid={row.edge && !cues} cue={row.edge && cues} />
        </span>
        <span>{row.label}</span>
      </li>)}
    </ul>
  </div>;
}
