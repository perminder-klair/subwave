'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { gaEvent } from '@/lib/gaEvents';
import type { Station } from '@/lib/stations';
import { createTuningNoise, type TuningNoise } from './tuningNoise';

// One radio for the whole page: one <audio>, so two stations never play at once.
// It is a taste of a station, not its player: a stream that drops says so and
// stops, and the reconnecting, the requests and the rest are on the station's own
// site. Nothing connects until a listener presses Listen.

export type Signal = 'tuning' | 'playing' | 'lost';

/** How long a station gets to be heard before the receiver gives up on it. */
const GIVE_UP_MS = 15_000;

export function useReceiver() {
  const [heard, setHeard] = useState<{ slug: string; signal: Signal } | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const noise = useRef<TuningNoise | null>(null);
  const giveUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The press each callback belongs to; a later press outdates the earlier ones.
  const press = useRef(0);

  const silence = useCallback(() => {
    press.current += 1;
    clearTimeout(giveUp.current);
    noise.current?.stop();
    const el = audio.current;
    if (!el) return;
    el.onplaying = el.onended = el.onerror = null;
    el.pause();
    // Pausing leaves the connection open; taking the source away closes it.
    el.removeAttribute('src');
    el.load();
  }, []);

  const stop = useCallback(() => {
    silence();
    setHeard(null);
  }, [silence]);

  const listen = useCallback(
    (station: Station) => {
      silence();
      const mine = press.current;
      const { slug, url } = station;
      const el = (audio.current ??= new Audio());
      noise.current ??= createTuningNoise();
      noise.current?.start();
      setHeard({ slug, signal: 'tuning' });
      gaEvent('stream_play');

      const lose = () => {
        if (press.current !== mine) return;
        silence();
        setHeard({ slug, signal: 'lost' });
      };
      el.onplaying = () => {
        clearTimeout(giveUp.current);
        noise.current?.stop();
        setHeard({ slug, signal: 'playing' });
      };
      el.onended = lose;
      el.onerror = lose;
      giveUp.current = setTimeout(lose, GIVE_UP_MS);

      // A query of its own, so no cache answers with an old piece of the stream.
      el.src = `${url}/stream.mp3?t=${Date.now()}`;
      el.play().catch((err: unknown) => {
        if (press.current !== mine) return;
        // The browser wants a press for this one: back to the button, no fault.
        if (err instanceof DOMException && err.name === 'NotAllowedError') stop();
        else lose();
      });
    },
    [silence, stop],
  );

  useEffect(
    () => () => {
      silence();
      noise.current?.close();
      noise.current = null;
    },
    [silence],
  );

  return { heard, listen, stop };
}
