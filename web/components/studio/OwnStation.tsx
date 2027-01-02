'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import d from './studio.module.css';

// "A station of your own": the two ways the app offers, each as the steps the
// app walks through. Flipping the switch lights the steps one at a time and
// ends on air. It is a walk-through of what the app does: nothing is installed
// or bought from this page, and the line under the switch says so.

const WAYS = [
  {
    id: 'local',
    tab: 'On this computer',
    steps: [
      'Starts the station’s engine.',
      'Fetches the station’s own installer and verifies it.',
      'Installs the whole station and starts it.',
      'Sends you to the station’s setup page.',
      'Tunes in when setup is done.',
    ],
    after:
      'Afterwards the same sheet starts it, stops it, updates it and puts it on a public address. On a Mac the app brings everything it needs. On Linux it also needs QEMU, and on Windows WSL.',
  },
  {
    id: 'hosted',
    tab: 'Hosted by SUB/WAVE',
    steps: [
      'Sign in with a code sent to your email.',
      'Pick a name for the station.',
      'Pay at Stripe, in your browser.',
      'We build the station.',
      'The app tunes in when it is ready.',
    ],
    after: 'No server and no Docker. We run the mixer, the stream, the DJ and its voice.',
  },
] as const;

const STEP_MS = 750;

export default function OwnStation({ hosted }: { hosted: boolean }) {
  const ways = hosted ? WAYS : WAYS.slice(0, 1);
  const [wayAt, setWayAt] = useState(0);
  // How many steps are lit: 0 is off, steps.length is on air.
  const [lit, setLit] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const way = ways[wayAt] ?? ways[0];
  const total = way ? way.steps.length : 0;
  const onAir = lit >= total && total > 0;

  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);

  const flip = () => {
    stop();
    if (lit > 0) {
      setLit(0);
      return;
    }
    // Reduced motion: no countdown, straight to the end state.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLit(total);
      return;
    }
    setLit(1);
    timer.current = setInterval(() => {
      setLit((n) => {
        if (n + 1 >= total) stop();
        return Math.min(n + 1, total);
      });
    }, STEP_MS);
  };

  if (!way) return null;
  return (
    <div className={d.own}>
      <div className={d.ownLeft}>
        {ways.length > 1 && (
          <div role="group" aria-label="Where the station runs" className={d.ways}>
            {ways.map((w, i) => (
              <button
                key={w.id}
                type="button"
                aria-pressed={i === wayAt}
                className={d.way}
                onClick={() => {
                  stop();
                  setLit(0);
                  setWayAt(i);
                }}
              >
                {w.tab}
              </button>
            ))}
          </div>
        )}
        <button type="button" className={d.power} aria-pressed={lit > 0} onClick={flip}>
          <svg aria-hidden="true" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
            <path d="M12 3v9" />
            <path d="M6.3 6.8a8 8 0 1 0 11.4 0" />
          </svg>
          <span>{lit === 0 ? 'Flip the switch' : onAir ? 'On air. Switch off' : 'Starting…'}</span>
        </button>
        <p className={d.small}>A walk-through of what the app does. Nothing is installed from this page.</p>
      </div>

      <div className={d.ownRight}>
        <ol className={d.steps} aria-live="polite">
          {way.steps.map((s, i) => (
            <li key={s} data-lit={i < lit || undefined}>
              <i aria-hidden="true">{String(i + 1).padStart(2, '0')}</i>
              {s}
            </li>
          ))}
        </ol>
        <p className={cn(d.lamp, onAir && d.lampOn)}>
          <span aria-hidden="true" />
          {onAir ? 'On air' : 'Off air'}
        </p>
        <p className={d.small}>{way.after}</p>
      </div>
    </div>
  );
}
