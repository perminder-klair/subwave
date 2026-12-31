'use client';

import Link from 'next/link';
import { useCallback } from 'react';
import LiveBuddy, { type PokePart } from '../booth-buddy/LiveBuddy';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../ui/hover-card';
import { relTime } from '@/lib/format';
import type { NowPlayingTrack } from '@/lib/types';
import OnAirBuddy from './OnAirBuddy';
import { SpeechBubble, usePassingLine } from '../booth-buddy/SpeechBubble';
import { pokeLine } from './doctor-lines';
import type { StationBuddy } from './doctor-mood';
import type { DoctorSummary } from './doctor-queries';

// DJ Doc in the top bar. It watches the pointer from up there, perks up and bobs
// at a new track, wears the station's trouble on its face, and then holds still:
// it is on every page of the console, all day.
// Hovering brings it down in full, where it can be poked and spun; the badge is
// still a plain link to its page, and nothing in the card is only in the card.

interface DoctorBadgeProps {
  buddy: StationBuddy;
  summary: DoctorSummary | null;
  nowPlaying: NowPlayingTrack | null;
}

export default function DoctorBadge({ buddy, summary, nowPlaying }: DoctorBadgeProps) {
  const trackId = nowPlaying?.subsonic_id ?? null;
  // Trouble keeps its face through a track change.
  const cue = trackId && buddy.mood === 'content' ? { id: trackId, mood: 'happy' as const, ms: 1800 } : null;
  return (
    <HoverCard openDelay={180} closeDelay={160}>
      <HoverCardTrigger asChild>
        <Link href="/admin/doctor" className="group inline-flex min-h-9 min-w-9 items-center justify-center no-underline sm:min-h-0" aria-label={`DJ Doc: ${buddy.note}`}>
          <span className="-my-2.5 origin-bottom transition-transform duration-200 group-hover:scale-110 motion-reduce:transition-none">
            <LiveBuddy mood={buddy.mood} size={25} restYaw={-20} rests stir={trackId} bpm={nowPlaying?.bpm ?? null} cue={cue} />
          </span>
        </Link>
      </HoverCardTrigger>
      <HoverCardContent
        align="end"
        sideOffset={12}
        collisionPadding={12}
        className="w-[21rem] max-w-[calc(100vw-1.5rem)] rounded-none border-ink bg-[var(--bg)] p-4 tracking-normal text-ink normal-case"
      >
        <BadgeCard buddy={buddy} summary={summary} nowPlaying={nowPlaying} />
      </HoverCardContent>
    </HoverCard>
  );
}

function BadgeCard({ buddy, summary, nowPlaying }: DoctorBadgeProps) {
  const [poked, say] = usePassingLine();
  const onPoke = useCallback((part: PokePart, streak: number) => say(pokeLine(part, streak)), [say]);
  return (
    <>
      <div className="flex items-center gap-2">
        <OnAirBuddy
          track={nowPlaying}
          mood={buddy.mood}
          size={62}
          full
          playful
          restYaw={18}
          onPoke={onPoke}
          className="-ml-2"
        />
        <SpeechBubble
          small
          line={poked ?? buddy.line}
          className="before:top-1/2 before:bottom-auto before:-left-[5.5px] before:-mt-1.5 before:ml-0 before:border-r-0 before:border-l"
        />
      </div>
      <div className="mt-3 flex items-center gap-4 border-t border-[color:var(--separator-strong)] pt-3 text-[11px]">
        <Link href="/admin/doctor?run=1" className="font-bold text-[var(--accent)] no-underline hover:underline">
          Run the levels
        </Link>
        <Link href="/admin/doctor" className="text-ink no-underline hover:underline">
          {summary?.t ? 'Last report' : 'Meet DJ Doc'}
        </Link>
        {summary?.t && <span className="ml-auto text-muted">checked {relTime(summary.t)} ago</span>}
      </div>
    </>
  );
}
