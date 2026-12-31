'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import d from './studio.module.css';

// The Studio page's hero picture: the desktop app on a laptop, on a desk. The
// screen is a small computer desktop (a menu bar and a wallpaper) with the
// app's window on it, crossfading through the Studio's rooms (the Desk, the
// Library, Mixes, Host, the station mode and the on-air queue), then the
// player's LIVE stage. The Studio windows are rendered from the app's design
// boards (getsubwave/apps, apps/desktop docs/design-reference, the spec its screens are
// built to); LIVE is the app's own screenshot. Beside the laptop float two
// things the app does around the window: the mini player (Cmd Shift M) and a
// notification for each new track, their covers cropped from the screenshots.
//
// The lid opens as the page scrolls (a scroll-driven animation; the resting
// frame is open), and the screens advance on their own until one is picked,
// or not at all under reduced motion.

const SCREENS: { id: string; label: string; cap?: string; src: string; alt: string }[] = [
  { id: 'desk', label: 'Desk', cap: '6', src: '/screenshots/studio/desk.webp', alt: 'The Studio’s Desk mid-seam: both decks, the mixer, the lanes for the link, voice, jingle, bed and effects, the pads, and your hands.' },
  { id: 'library', label: 'Library', src: '/screenshots/studio/library.webp', alt: 'The Library: tracks searched in plain words, with year, moods, energy and length, each one to hear privately or queue on air.' },
  { id: 'mixes', label: 'Mixes', src: '/screenshots/studio/mixes.webp', alt: 'Mixes: what sits well after the last track in the queue, ranked by tempo and key, with a preview of the join.' },
  { id: 'host', label: 'Host', src: '/screenshots/studio/host.webp', alt: 'Host: say a line, fire a segment or run a skill, and pick when it airs.' },
  { id: 'mode', label: 'Manual', src: '/screenshots/studio/mode.webp', alt: 'The station mode sheet: Auto, Assist or Manual, and what changes in Manual.' },
  { id: 'queue', label: 'On-air queue', src: '/screenshots/studio/queue.webp', alt: 'The on-air queue: what plays next and when.' },
  { id: 'live', label: 'Live', cap: '3', src: '/screenshots/desktop/live.webp', alt: 'LIVE: the cover, the track with its tempo, key and moods, the host on the mic, and the waveform.' },
];

const ADVANCE_MS = 4200;

export default function DeskScene() {
  const [at, setAt] = useState(0);
  const [held, setHeld] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Advance on a timer while the scene is on screen, the tab is visible and
  // nobody has picked a screen; never under reduced motion.
  useEffect(() => {
    if (held) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let visible = true;
    const io = new IntersectionObserver(([e]) => {
      visible = e?.isIntersecting ?? true;
    });
    if (root.current) io.observe(root.current);
    const t = window.setInterval(() => {
      if (visible && document.visibilityState === 'visible') setAt((i) => (i + 1) % SCREENS.length);
    }, ADVANCE_MS);
    return () => {
      window.clearInterval(t);
      io.disconnect();
    };
  }, [held]);

  const current = SCREENS[at] ?? SCREENS[0]!;

  return (
    <div ref={root} className={d.scene}>
      <div className={d.sceneStage}>
        <div className={d.laptop}>
          <div className={d.lid}>
            <div className={d.bezel}>
              <span className={d.camera} aria-hidden="true" />
              <div className={d.screen}>
                <div className={d.menubar} aria-hidden="true">
                  <span className={d.menuApple} />
                  <b>SUB/WAVE</b>
                  <span>Station</span>
                  <span>View</span>
                  <span>Studio</span>
                  <span>Window</span>
                  <i>Tue 7:41 PM</i>
                </div>
                <div className={d.window}>
                  {SCREENS.map((s, i) => (
                     
                    <img
                      key={s.id}
                      src={s.src}
                      alt={i === at ? s.alt : ''}
                      aria-hidden={i === at ? undefined : true}
                      className={cn(i === at && d.windowOn)}
                      loading={i <= 1 ? 'eager' : 'lazy'}
                      decoding="async"
                    />
                  ))}
                </div>
                <span className={d.glare} aria-hidden="true" />
              </div>
            </div>
          </div>
          <div className={d.base} aria-hidden="true">
            <span className={d.notch} />
          </div>
        </div>

        <figure className={d.mini} aria-label="The mini player, Command Shift M">
          <span className={cn(d.miniCover, d.coverLive)} aria-hidden="true" />
          <figcaption>
            <span className={d.miniTag}>
              <span className={d.miniDot} aria-hidden="true" />
              On air
            </span>
            <b>Erika</b>
            <span>Arietys</span>
            <span className={d.miniWave} aria-hidden="true">
              {Array.from({ length: 22 }, (_, i) => (
                <i key={i} className={cn(i < 9 && d.miniPlayed)} />
              ))}
            </span>
          </figcaption>
          <span className={d.miniKeys} aria-hidden="true">⌘⇧M</span>
        </figure>

        <figure className={d.toast} aria-label="A notification for the next track">
          { }
          <img src="/screenshots/desktop/icon.webp" alt="" className={d.toastIcon} />
          <figcaption>
            <span className={d.toastHead}>
              <b>SUB/WAVE</b>
              <i>now</i>
            </span>
            <b>Sounds From The Past</b>
            <span>mindthings · with Indigo</span>
          </figcaption>
          <span className={cn(d.toastCover, d.coverBooth)} aria-hidden="true" />
        </figure>

        <span className={d.deskGlow} aria-hidden="true" />
      </div>

      <div className={d.sceneKeys} role="group" aria-label="Screens of the app">
        {SCREENS.map((s, i) => (
          <button
            key={s.id}
            type="button"
            className={d.sceneKey}
            aria-pressed={i === at}
            onClick={() => {
              setHeld(true);
              setAt(i);
            }}
          >
            {s.cap ? (
              <span className={d.sceneCap} aria-hidden="true">
                {s.cap}
              </span>
            ) : null}
            {s.label}
          </button>
        ))}
        <span className="sr-only" aria-live="polite">
          {current.label}
        </span>
      </div>
    </div>
  );
}
