'use client';

import { useSyncExternalStore } from 'react';
import { pollWhileVisible } from '@/lib/poll';
// What is on air belongs to this deployment's own station, so it goes through
// the same-origin default client, like the theme registry.
import { defaultStationClient } from '@/lib/stationClient';

export interface OnAir {
  title: string;
  artist: string;
  /** The persona hosting the show on air, when the station names one. */
  host: string | null;
  /** The show on air, when the station names one. */
  show: string | null;
  /** The track's Subsonic id, for its cover; null when the station gives none. */
  coverId: string | null;
}

// One poll for every reader (the header chip and the landing hero mount
// together), started by the first subscriber and stopped by the last.
let current: OnAir | null = null;
let stopPoll: (() => void) | null = null;
const listeners = new Set<() => void>();

function same(a: OnAir | null, b: OnAir | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.title === b.title &&
    a.artist === b.artist &&
    a.host === b.host &&
    a.show === b.show &&
    a.coverId === b.coverId
  );
}

function publish(next: OnAir | null): void {
  if (same(current, next)) return;
  current = next;
  for (const l of listeners) l();
}

async function read(): Promise<void> {
  try {
    const r = await defaultStationClient.nowPlaying();
    const t = r.nowPlaying;
    if (r.streamOnline === false || !t?.title) {
      publish(null);
      return;
    }
    publish({
      title: t.title,
      artist: t.artist ?? '',
      host: r.activeShow?.persona?.name ?? null,
      show: r.activeShow?.name || null,
      coverId: t.subsonic_id || null,
    });
  } catch {
    // Unreachable controller: keep what we last knew; the next poll retries.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  stopPoll ??= pollWhileVisible(() => { void read(); }, 20_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stopPoll) {
      stopPoll();
      stopPoll = null;
    }
  };
}

/** The track on air on this deployment's station, or null when it is off air,
 *  unreachable or not yet read. Null on the server and for the first paint. */
export function useOnAir(): OnAir | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}
