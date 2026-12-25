'use client';

// Stop speech, beside Skip track: an icon there only while a press has something
// to stop (`speechOnAir`, the desk's once-a-second read). Its place is kept while
// it is away, so Skip and the title never move under the pointer.

import { MessageSquareOff } from 'lucide-react';
import type { NowPlayingTrack } from '../../../lib/types';
import { cn } from '../../../lib/cn';
import { Button } from '../../ui/button';
import { useVisualEvents } from '../mixing-desk/visual-events';
import { showStopSpeech } from './stop-speech';

export function StopSpeechButton({ np, busy, onStop }: {
  np: NowPlayingTrack | null | undefined;
  /** The Dash's one busy key, or null. */
  busy: string | null;
  onStop: () => void;
}) {
  const { data, isError } = useVisualEvents();
  const stopping = busy === 'stop-speech';
  const shown = stopping || showStopSpeech({
    speechOnAir: data?.speechOnAir,
    answered: !!data,
    failed: isError,
    noTrack: np !== undefined && !np?.subsonic_id,
  });
  return (
    <Button
      variant="ghost"
      size="icon"
      disabled={!!busy}
      onClick={onStop}
      aria-label="Stop speech"
      title="Stop speech: fade out what the DJ is saying and drop the rest of it. The song plays on."
      // Last on a phone, where the buttons start at the left edge and the kept
      // place would read as an indent.
      className={cn('h-auto min-h-9 w-10 self-stretch max-sm:order-last', !shown && 'invisible')}
    >
      <MessageSquareOff className={cn('size-4', stopping && 'motion-safe:animate-pulse')} strokeWidth={1.75} aria-hidden />
    </Button>
  );
}
