'use client';

import { useState } from 'react';
import d from './studio.module.css';

// Chapter 3, "Switch to Manual": the station mode as a two-way switch, and who
// does each job on air in each. The words for the two modes are the app's own
// (getsubwave/apps, apps/desktop/app/src/mode/Mode.tsx); what the station keeps doing in
// Manual is docs/internals/broadcast.md. Assist is left out: no station has it
// yet.

const MODES = [
  {
    id: 'auto',
    label: 'Auto',
    about: 'SUB/WAVE picks the music, writes the links and talks on its schedule.',
  },
  {
    id: 'manual',
    label: 'Manual',
    about: 'You pick the music and trigger every word. SUB/WAVE does nothing on air by itself.',
  },
] as const;

// [the job, who has it in Auto, who has it in Manual]. `true` is the station.
const JOBS: [string, boolean, boolean][] = [
  ['Picks the next track', true, false],
  ['Writes and speaks the links', true, false],
  ['Runs the scheduled talk', true, false],
  ['Rotates the jingles', true, true],
  ['Queues listener requests', true, true],
  ['Fills a silence from the fallback playlist', true, true],
];

export default function ModeSwitch() {
  const [at, setAt] = useState(0);
  const mode = MODES[at] ?? MODES[0];
  const manual = mode.id === 'manual';

  return (
    <div className={d.mode}>
      <div className={d.modeLeft}>
        <div role="group" aria-label="Station mode" className={d.ways}>
          {MODES.map((m, i) => (
            <button key={m.id} type="button" aria-pressed={i === at} className={d.way} onClick={() => setAt(i)}>
              {m.label}
            </button>
          ))}
        </div>
        <p className={d.modeAbout} aria-live="polite">
          {mode.about}
        </p>
        <p className={d.small}>
          {manual
            ? 'Back to Auto in 10:00. The clock starts when your last track ends, and every press at the desk starts it again.'
            : 'Flip it to Manual to see what changes hands.'}
        </p>
      </div>
      <ul className={d.jobs}>
        {JOBS.map(([job, auto, man]) => {
          const station = manual ? man : auto;
          return (
            <li key={job} data-you={!station || undefined}>
              <span>{job}</span>
              <b>{station ? 'The station' : 'You'}</b>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
