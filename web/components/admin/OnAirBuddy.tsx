'use client';

import { useState } from 'react';
import LiveBuddy, { type LiveBuddyProps } from '../booth-buddy/LiveBuddy';
import { useCoverThumb } from '@/hooks/useCoverThumb';
import { ADMIN_API_URL } from '@/lib/adminAuth';
import { thumbLoadOk } from '@/lib/thumbRetry';
import type { NowPlayingTrack } from '@/lib/types';

// DJ Doc with the station on: the record on its head carries the cover of the
// track on air, and it bobs at that track's tempo.
//
// The cover is loaded by a hidden <img>, not by the drawing: an SVG <image>
// can't say it loaded a picture with no pixels, so it couldn't take part in the
// thumbnails' shared retries (lib/thumbRetry.ts). The record gets the art once
// it is known to be a picture, and keeps its plain label until then.

type OnAirBuddyProps = Omit<LiveBuddyProps, 'cover' | 'bpm'> & { track: NowPlayingTrack | null };

export default function OnAirBuddy({ track, ...props }: OnAirBuddyProps) {
  const id = track?.subsonic_id;
  const cover = useCoverThumb(id ? `${ADMIN_API_URL}/cover/${encodeURIComponent(id)}` : null);
  const [good, setGood] = useState<string | null>(null);
  const onLoad: typeof cover.onLoad = e => {
    cover.onLoad(e);
    if (thumbLoadOk(e.currentTarget)) setGood(cover.src);
  };
  return (
    <>
      {cover.src && <img key={cover.src} src={cover.src} alt="" hidden onLoad={onLoad} onError={cover.onError} />}
      <LiveBuddy {...props} cover={cover.src && good === cover.src ? cover.src : null} bpm={track?.bpm ?? null} />
    </>
  );
}
