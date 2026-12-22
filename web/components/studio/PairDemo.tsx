'use client';

import { useEffect, useRef, useState } from 'react';
import d from './studio.module.css';

// Chapter 2, "Pair your computer": the two halves of a pairing, side by side.
// The station's half is the admin's Connect › Access tab (tick the scopes, make
// a code); the app's half is the Studio's sign-in sheet (type the code). Here
// the visitor presses the station's button and the app's half types the code
// by itself. The rules shown are the station's: six digits, once, five minutes
// (controller/src/access/tokens.ts), with read and air ticked to begin with.
// It is a walk-through: the code is made up in the browser and pairs nothing.

const SCOPES = [
  ['read', 'See the queue, the library and what is on air'],
  ['air', 'Queue, say, drops, jingles, skip, fade, the mode'],
  ['shows', 'Take over a show, edit the schedule'],
  ['stream', 'Restart the mixer, stop and start the streams'],
  ['mic', 'Go on air with a live mic'],
] as const;

type Scope = (typeof SCOPES)[number][0];
const CODE_SECONDS = 5 * 60;
const TYPE_MS = 260;

export default function PairDemo() {
  const [scopes, setScopes] = useState<Scope[]>(['read', 'air']);
  const [code, setCode] = useState<string | null>(null);
  // Digits the app has typed so far; six is paired.
  const [typed, setTyped] = useState(0);
  const [left, setLeft] = useState(CODE_SECONDS);
  const timers = useRef<ReturnType<typeof setInterval>[]>([]);

  const stop = () => {
    timers.current.forEach(clearInterval);
    timers.current = [];
  };
  useEffect(() => stop, []);

  const paired = code !== null && typed >= 6;

  const make = () => {
    stop();
    setCode(String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0'));
    setLeft(CODE_SECONDS);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setTyped(6);
      return;
    }
    setTyped(0);
    timers.current = [
      setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000),
      setInterval(() => {
        setTyped((n) => {
          if (n + 1 >= 6) stop();
          return Math.min(6, n + 1);
        });
      }, TYPE_MS),
    ];
  };

  const toggle = (s: Scope) => {
    // A code is for the scopes ticked when it was made, so a change starts over.
    stop();
    setCode(null);
    setTyped(0);
    setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  };

  return (
    <div className={d.pair}>
      <div className={d.pairSide}>
        <p className={d.plate}>The station · Admin › Connect › Access</p>
        <ul className={d.scopes}>
          {SCOPES.map(([id, words]) => (
            <li key={id}>
              <label>
                <input type="checkbox" checked={scopes.includes(id)} onChange={() => toggle(id)} />
                <b>{id}</b>
                <span>{words}</span>
              </label>
            </li>
          ))}
        </ul>
        <button type="button" className={d.make} onClick={make} disabled={scopes.length === 0}>
          {code ? 'Make another code' : 'Make a pairing code'}
        </button>
        <p className={d.codeLine} aria-live="polite">
          {code ? (
            <>
              <b>{code}</b>
              <span>
                Works once ·{' '}
                {paired ? 'used' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`}
              </span>
            </>
          ) : (
            <span>No code yet. Press the button.</span>
          )}
        </p>
      </div>

      <div className={d.pairSide} data-paired={paired || undefined}>
        <p className={d.plate}>The app · Studio</p>
        <p className={d.pairAsk}>{paired ? 'Paired. The Studio is open.' : 'Type the code from your station.'}</p>
        <p className={d.digits} aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} data-on={i < typed || undefined}>
              {code && i < typed ? code[i] : ''}
            </span>
          ))}
        </p>
        <p className={d.small}>
          {paired
            ? `This computer may: ${scopes.join(', ')}. Nothing else.`
            : 'The computer names itself, and Enter pairs it.'}
        </p>
      </div>
      <p className={d.demoNote}>A walk-through. The code is made up here and pairs nothing.</p>
    </div>
  );
}
