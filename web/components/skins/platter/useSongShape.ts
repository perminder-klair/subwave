'use client';

// The song's loudness, cut to the part of it that airs (groove.ts cutShape).
// null while it isn't known and for a song the station hasn't measured; the
// record's groove is even then, never a guess.

import { useEffect, useState } from 'react';
import { useStationClient } from '@/lib/stationClient';
import { SHAPE_POINTS, cutShape } from './groove';

/** A station that didn't answer is asked again, further apart each time. */
const RETRY_MS = [5_000, 15_000, 45_000];

export function useSongShape(songId: string | null | undefined): Uint8Array | null {
  const client = useStationClient();
  const id = songId || null;
  const [answer, setAnswer] = useState<{ id: string; shape: Uint8Array | null } | null>(null);

  useEffect(() => {
    if (!id) return;
    let live = true;
    let timer: number | undefined;
    const ask = async (attempt: number) => {
      const peaks = await client.currentPeaks(id, SHAPE_POINTS);
      if (!live) return;
      if (peaks === null) {
        const wait = RETRY_MS[attempt];
        if (wait != null) timer = window.setTimeout(() => void ask(attempt + 1), wait);
        return;
      }
      setAnswer({ id, shape: peaks === 'gone' || peaks.id !== id ? null : cutShape(peaks) });
    };
    void ask(0);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [client, id]);

  return answer && answer.id === id ? answer.shape : null;
}
