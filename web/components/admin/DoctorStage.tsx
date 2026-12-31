'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PokePart } from '../booth-buddy/LiveBuddy';
import OnAirBuddy from './OnAirBuddy';
import { useAdminStationFeed } from './AdminStationFeed';
import { cn } from '@/lib/cn';
import { SpeechBubble, usePassingLine } from '../booth-buddy/SpeechBubble';
import { doctorPageMood } from './doctor-mood';
import { doctorLine, onTheMeter, pokeLine, type DoctorTalk } from './doctor-lines';

// The doctor page's one DJ Doc, on its turntable with a speech bubble. It turns
// to the part of the rig being measured, then to the one to fix first, then to
// whatever the operator points at, and otherwise watches the pointer.

/** How long it stares at the part to fix first when a run lands. */
const VERDICT_LOOK_MS = 3200;

export default function DoctorStage({ talk, className }: { talk: DoctorTalk; className?: string }) {
  const { nowPlaying } = useAdminStationFeed();
  const trackId = nowPlaying?.subsonic_id ?? null;
  const [poked, say] = usePassingLine();
  const onPoke = useCallback((part: PokePart, streak: number) => say(pokeLine(part, streak)), [say]);

  // The moment a run lands, it looks at what it found.
  const [landed, setLanded] = useState(false);
  const wasRunning = useRef(talk.running);
  useEffect(() => {
    const finished = wasRunning.current && !talk.running;
    wasRunning.current = talk.running;
    if (!finished) return;
    setLanded(true);
    const t = window.setTimeout(() => setLanded(false), VERDICT_LOOK_MS);
    return () => window.clearTimeout(t);
  }, [talk.running]);

  const watching = onTheMeter(talk.states) ?? talk.pointed ?? (landed ? talk.first : null);

  return (
    <div className={cn('flex flex-col-reverse items-center gap-1 sm:flex-row sm:gap-3', className)}>
      <OnAirBuddy
        track={nowPlaying}
        mood={doctorPageMood(talk)}
        size={96}
        full
        playful
        restYaw={26}
        lookAt={watching ? `[data-rig-part="${watching}"]` : null}
        cue={trackId ? { id: trackId, mood: 'happy', ms: 1600 } : null}
        onPoke={onPoke}
      />
      <SpeechBubble line={poked ?? doctorLine(talk)} />
    </div>
  );
}
