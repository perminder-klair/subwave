'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import d from './desktop.module.css';

// "It has a key for everything. So does this page." Five of the app's screens,
// each on the key that opens it in the app. The keys are real buttons (a
// tablist), and the same keys on the visitor's keyboard work too, as long as no
// field has focus and no modifier is held. Two of them are Cmd combinations in
// the app; here the bare key stands in, and the caption says so.

const STOPS = [
  {
    key: '3',
    label: 'Live',
    src: '/screenshots/desktop/live.webp',
    note: 'The stage: the cover, the track with its tempo, key and moods, the host on the mic, and a waveform that fills as the track plays.',
  },
  {
    key: '4',
    label: 'Booth',
    src: '/screenshots/desktop/booth.webp',
    note: 'A stop on the dial opens beside the stage, which shrinks instead of leaving. This one is the booth: every line the DJ said, as it was said.',
  },
  {
    key: 'Y',
    label: 'Lyrics',
    src: '/screenshots/desktop/lyrics.webp',
    note: 'Synced lyrics take the stage when the station has them for the track on air.',
  },
  {
    key: 'K',
    label: 'Stations',
    hint: '⌘K in the app',
    src: '/screenshots/desktop/stations.webp',
    note: 'The station you are on, the ones you tuned to lately, and the directory with who is on air right now. Paste an address to add one.',
  },
  {
    key: ',',
    label: 'Back panel',
    hint: '⌘, in the app',
    src: '/screenshots/desktop/back-panel.webp',
    note: 'Stream format, the station’s themes, a sleep timer that fades out, lyrics timing, notifications and the audio output.',
  },
] as const;

export default function KeyTour() {
  const [at, setAt] = useState(0);
  const active = STOPS[at] ?? STOPS[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const i = STOPS.findIndex((s) => s.key.toLowerCase() === e.key.toLowerCase());
      if (i >= 0) setAt(i);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className={d.tour}>
      <div id="tour-screen" role="tabpanel" aria-labelledby={`tour-key-${at}`} className={d.screens}>
        {STOPS.map((s, i) => (
          // Static public/ assets at one fixed size; next/image adds nothing here.
          <img
            key={s.key}
            src={s.src}
            alt={i === at ? `The SUB/WAVE desktop app: ${s.label}` : ''}
            aria-hidden={i === at ? undefined : true}
            data-on={i === at || undefined}
            width={1400}
            height={943}
            loading={i === 0 ? 'eager' : 'lazy'}
            decoding="async"
          />
        ))}
      </div>

      <div className={d.tourSide}>
        <div role="tablist" aria-label="Screens of the app" className={d.keys}>
          {STOPS.map((s, i) => (
            <button
              key={s.key}
              type="button"
              role="tab"
              id={`tour-key-${i}`}
              aria-selected={i === at}
              aria-controls="tour-screen"
              className={d.keyCell}
              onClick={() => setAt(i)}
            >
              <kbd className={d.cap}>{s.key}</kbd>
              <span>{s.label}</span>
            </button>
          ))}
        </div>
        <p className={d.tourNote} aria-live="polite">
          <b>
            {active.label}
            {'hint' in active ? <span> · {active.hint}</span> : null}
          </b>
          {active.note}
        </p>
        <p className={cn(d.small, d.soft)}>
          Press the key on your own keyboard, or click one. The dial has three more stops:
          Shows on 1, Timeline on 2 and Request on 5.
        </p>
      </div>
    </div>
  );
}
