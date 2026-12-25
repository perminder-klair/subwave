'use client';

// What the wizard ends on: the station, on air, playing in the page. Setup
// used to end on two links; the point of the whole thing is the sound, so
// the last screen is a radio with one button, what is playing beside it, and
// the few things worth doing next.
//
// The audio is a plain <audio> on the MP3 mount, started by the press (a
// browser plays nothing without one). It is not the player: no Opus upgrade,
// no reconnect ladder, no station gate. A stream that will not start says so
// and points at the real player, which has all three.

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DEFAULT_STATION_ORIGIN } from '@/lib/stationOrigin';
import type { NoMusic } from './wizardMusic';

interface NowPlaying {
  title: string;
  artist: string;
}

/** The track on air from a /now-playing answer, or null when there is none
 * (a station still choosing its first record). */
export function trackOnAir(body: unknown): NowPlaying | null {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const t = (b.track && typeof b.track === 'object' ? b.track : b) as Record<string, unknown>;
  const title = typeof t.title === 'string' ? t.title.trim() : '';
  if (!title) return null;
  return { title, artist: typeof t.artist === 'string' ? t.artist.trim() : '' };
}

type Tuning = 'off' | 'connecting' | 'playing' | 'failed';

export default function OnAir({ stationName, hosted, noMusic }: { stationName: string; hosted: boolean; noMusic: NoMusic | null }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [tuning, setTuning] = useState<Tuning>('off');
  const [track, setTrack] = useState<NowPlaying | null>(null);

  // What is on air, asked every 5 s like the player does. A fresh station
  // answers with nothing for its first minute or so.
  useEffect(() => {
    let live = true;
    const ask = async () => {
      try {
        const r = await fetch(`${DEFAULT_STATION_ORIGIN.apiUrl}/now-playing`, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) return;
        const body: unknown = await r.json();
        if (live) setTrack(trackOnAir(body));
      } catch {
        // Asked again in 5 s.
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => () => {
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute('src');
      a.load();
    }
  }, []);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (tuning === 'playing' || tuning === 'connecting') {
      a.pause();
      a.removeAttribute('src');
      a.load();
      setTuning('off');
      return;
    }
    // A fresh connection each press: a live mount has no "resume".
    a.src = `${DEFAULT_STATION_ORIGIN.streams.mp3}${DEFAULT_STATION_ORIGIN.streams.mp3.includes('?') ? '&' : '?'}t=${Date.now()}`;
    setTuning('connecting');
    a.play().catch(() => setTuning('failed'));
  };

  const name = stationName.trim() || 'Your station';
  const status =
    noMusic ? 'Set up · waiting for music'
    : tuning === 'playing' ? 'On air · you are listening'
      : tuning === 'connecting' ? 'Tuning in…'
        : tuning === 'failed' ? 'No signal yet'
          : 'On air';

  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <p className="font-mono text-[11px] font-bold tracking-eyebrow text-vermilion uppercase" role="status">● {status}</p>
      {/* A station with no library is saved, not on air: it says which. */}
      <h1 className="mt-1 font-display text-2xl font-bold text-ink">{noMusic ? 'Setup is saved.' : "You're on air."}</h1>

      <div className="mt-6 border border-ink bg-surface p-6">
        <p className="font-display text-4xl leading-tight font-black tracking-tight break-words text-ink">{name}</p>
        <div className="mt-4 min-h-[44px]">
          {track ? (
            <>
              <p className="font-mono text-[10px] font-bold tracking-[0.18em] text-ink-faint uppercase">Now playing</p>
              <p className="mt-0.5 text-sm text-ink">
                {track.title}
                {track.artist ? <span className="text-muted"> · {track.artist}</span> : null}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted">
              {noMusic === 'empty' ? 'Your library is connected, but there is no music in it yet. The station starts playing once there is.'
                : noMusic ? 'No library is connected yet, so there is nothing to play. Connect one in Admin → Music source.'
                  : 'The DJ is choosing the first record. This takes a minute on a new station.'}
            </p>
          )}
        </div>
        <audio
          ref={audioRef}
          preload="none"
          onPlaying={() => setTuning('playing')}
          onError={() => setTuning((t) => (t === 'off' ? t : 'failed'))}
        />
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button variant="solid" size="lg" onClick={toggle} disabled={!!noMusic && tuning === 'off'}>
            {tuning === 'playing' ? '■ Stop' : tuning === 'connecting' ? 'Tuning in…' : '▶ Listen now'}
          </Button>
          <Button asChild variant="outline" size="lg">
            <Link href="/listen">Open the player</Link>
          </Button>
        </div>
        {tuning === 'failed' && (
          <p role="alert" className="mt-3 text-sm text-muted">
            The stream didn&apos;t start. A new station needs a moment before its first track; try again, or open the player, which keeps trying on its own.
          </p>
        )}
        {tuning === 'playing' && (
          <p className="mt-3 text-xs text-muted">
            This is the one stream every listener hears, about twenty seconds behind the booth.
          </p>
        )}
      </div>

      <h2 className="mt-8 font-mono text-[11px] font-bold tracking-[0.18em] text-ink uppercase">{noMusic ? 'Next' : 'While it plays'}</h2>
      <ul className="mt-3 grid gap-2 sm:grid-cols-3">
        {noMusic ? (
          <NextThing
            href="/admin/music?tab=source"
            title={noMusic === 'empty' ? 'Check your music' : 'Connect your music'}
            body="Navidrome, Jellyfin or Plex, or the demo library to hear the station straight away. It goes on air as soon as it has one."
          />
        ) : (
          <NextThing
            href="/admin/library"
            title="The DJ is learning your library"
            body="The first analysis has started on its own: tempo, mood and loudness for every track. Picks get better as it goes."
          />
        )}
        <NextThing
          href="/admin/personas"
          title="Shape who talks"
          body="Rewrite the DJ, give them a voice of their own, or add a second host."
        />
        <NextThing
          href="/admin"
          title="Run the booth"
          body={hosted ? 'Queue a track, schedule shows, and see who is listening.' : 'Queue a track, schedule shows, share the stream, and see who is listening.'}
        />
      </ul>
    </div>
  );
}

function NextThing({ href, title, body }: { href: string; title: string; body: string }) {
  return (
    <li>
      <Link href={href} className="flex h-full flex-col gap-1 border border-soft-border p-3 hover:border-ink">
        <span className="font-display text-base font-bold text-ink">{title}</span>
        <span className="text-xs leading-relaxed text-muted">{body}</span>
        <span className="mt-auto pt-1 font-mono text-[10px] font-bold tracking-[0.18em] text-vermilion uppercase">Open →</span>
      </Link>
    </li>
  );
}
