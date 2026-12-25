'use client';

import { useEffect, useState } from 'react';
import { pollWhileVisible } from '@/lib/poll';
import type { Station } from '@/lib/stations';

// What every listed station is playing, asked of each station's own
// /api/now-playing from the listener's browser (wide-open CORS, so no proxy).
// Nothing here throws to render: a station that can't be read says why it can't.

export type LiveStatus =
  | 'checking'
  | 'on'
  /** It answered, and its stream is down. */
  | 'off'
  /** No answer: down, unreachable, or it refused the read. */
  | 'silent'
  /** An http:// station read from an https:// page: the browser won't ask it. */
  | 'blocked';

export interface Live {
  status: LiveStatus;
  title?: string;
  artist?: string;
  show?: string;
  host?: string;
  cover?: string;
}

const POLL_MS = 30_000;
const TIMEOUT_MS = 6_000;
const CHECKING: Live = { status: 'checking' };

/** The page is https:// and the station is not, so nothing of it loads here. */
function blockedHere(url: string): boolean {
  return window.location.protocol === 'https:' && url.startsWith('http:');
}

interface NowPlaying {
  nowPlaying?: { title?: string; artist?: string; subsonic_id?: string } | null;
  activeShow?: { name?: string; persona?: { name?: string } | null } | null;
  streamOnline?: boolean;
}

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

async function probe(url: string, stop: AbortSignal): Promise<Live> {
  if (blockedHere(url)) return { status: 'blocked' };
  try {
    const res = await fetch(`${url}/api/now-playing`, {
      signal: AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]),
      // A stale CDN copy must not mask a station that is down.
      cache: 'no-store',
    });
    if (!res.ok) return { status: 'silent' };
    const data = (await res.json()) as NowPlaying;
    if (data.streamOnline === false) return { status: 'off' }; // undefined: assume up
    const id = text(data.nowPlaying?.subsonic_id);
    return {
      status: 'on',
      title: text(data.nowPlaying?.title),
      artist: text(data.nowPlaying?.artist),
      show: text(data.activeShow?.name),
      host: text(data.activeShow?.persona?.name),
      cover: id ? `${url}/api/cover/${encodeURIComponent(id)}` : undefined,
    };
  } catch {
    return { status: 'silent' };
  }
}

const same = (a: Live | undefined, b: Live) =>
  !!a &&
  a.status === b.status &&
  a.title === b.title &&
  a.artist === b.artist &&
  a.show === b.show &&
  a.host === b.host &&
  a.cover === b.cover;

/** Every station's latest answer, by slug, and the clock of the last round. */
export function useStationsLive(stations: Station[], startedAt: number) {
  const [live, setLive] = useState<Record<string, Live>>({});
  const [now, setNow] = useState(startedAt);

  useEffect(() => {
    const stop = new AbortController();
    const round = () => {
      setNow(Date.now());
      for (const s of stations) {
        void probe(s.url, stop.signal).then((next) => {
          if (stop.signal.aborted) return;
          // The same answer keeps the same object, so its card does not redraw.
          setLive((was) => (same(was[s.slug], next) ? was : { ...was, [s.slug]: next }));
        });
      }
    };
    const stopPolling = pollWhileVisible(round, POLL_MS);
    return () => {
      stop.abort();
      stopPolling();
    };
  }, [stations]);

  return { now, liveOf: (slug: string): Live => live[slug] ?? CHECKING };
}
