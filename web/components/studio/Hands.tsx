'use client';

import { useState } from 'react';
import d from './studio.module.css';

// Chapter 4, "Your hands on it": what an operator can send to air from the
// Studio, each as a pad. Pressing one says what it really does. The behaviour
// is the app's and the station's (getsubwave/apps, apps/desktop: app/DESIGN.md and
// app/src/live/mic.ts; controller routes/mic.ts and settings defaults); keep
// the two in step.

const PADS = [
  {
    cap: 'Say',
    name: 'Say a line',
    note: 'Type it and the host says it on air, word for word or in their own style, with a sound effect under it if you like.',
  },
  {
    cap: 'Seg',
    name: 'Fire a segment',
    note: 'A station ID, a time check, some banter, or one of the station’s skills. It lands now, or at one of the next three track changes.',
  },
  {
    cap: 'Jgl',
    name: 'Play a jingle',
    note: 'It waits for the next safe boundary between tracks.',
  },
  {
    cap: 'Fx',
    name: 'Sound effect',
    note: 'Plays the moment you press.',
  },
  {
    cap: 'Skip',
    name: 'Skip the track',
    note: 'Asks once, then moves the whole station on. It can take up to about twenty seconds.',
  },
  {
    cap: 'Fade',
    name: 'Fade out now',
    note: 'The track fades over the station’s fade length and the next one starts at full level.',
  },
  {
    cap: 'Q',
    name: 'Queue music',
    note: 'One track, a whole album, or a run of three, five or ten by one artist. Then move it up, down or out of the on-air queue.',
  },
  {
    cap: 'Rec',
    name: 'Record a voice drop',
    note: 'Up to two minutes of your own voice. Air it, or place it in the queue.',
  },
  {
    cap: 'V',
    name: 'Open a live mic',
    note: 'Press V twice. The station holds the music at the next track change and opens your mic; V again and the next track starts. Three minutes unless the station sets another limit. The station has to have its mic switched on, and this computer needs the mic scope.',
  },
] as const;

export default function Hands() {
  const [at, setAt] = useState(PADS.length - 1);
  const pad = PADS[at] ?? PADS[0];
  return (
    <div className={d.hands}>
      <div role="tablist" aria-label="What you can send to air" className={d.pads}>
        {PADS.map((p, i) => (
          <button
            key={p.cap}
            type="button"
            role="tab"
            id={`pad-${i}`}
            aria-selected={i === at}
            aria-controls="pad-note"
            className={d.keyCell}
            onClick={() => setAt(i)}
          >
            <span className={d.cap}>{p.cap}</span>
          </button>
        ))}
      </div>
      <p id="pad-note" role="tabpanel" aria-labelledby={`pad-${at}`} className={d.tourNote}>
        <b>{pad.name}</b>
        {pad.note}
      </p>
    </div>
  );
}
