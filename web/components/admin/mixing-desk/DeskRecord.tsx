'use client';

// The record on the Mixing Desk: the song on air, turning beside its waveform.
// Before a stem change the next record shows underneath; during it the record
// leans back and each ring is thrown off as that part changes songs. An ordinary
// change swaps no ring: the whole record fades into the next.
//
// It stands beside the waveform and never over it, because the operator syncs by
// what is under "now". The two sets of rings are the deck's two colours: cool for
// the song on air, warm for the one coming in. So a record that has come in fades
// from warm to cool a little later, as its waveform does (desk-view.ts).
//
// The caption under it says what its rings show, or what the one picked out does.
// The whole change is told in the sentence under the desk.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { useLiteMode } from '@/hooks/useLiteMode';
import { restSlot } from '@/lib/restFrames';
import { TURN } from '../../stem-dial/geometry';
import { StemDial, type StemDialHandle } from '../../stem-dial/StemDial';
import { WHOLE, deskDial, deskDialLine, leaning, partName, type StemSwaps } from './desk-dial';
import { recordDissolve } from './desk-view';
import type { StemName, StemTransition } from './stem-preview';
import styles from './DeskRecord.module.css';

/** Drawn this often where nothing moves between draws. */
const STILL_MS = 250;

export function DeskRecord({ onAirId, onAirAt, crossSec, settleFrom, stem, swaps, startAt, sure, incoming, syncOffsetMs, hot, onHot }: {
  onAirId: string | undefined;
  /** When the song on air came in for this listener (epoch ms), 0 while unknown. */
  onAirAt: number;
  /** How long the song before this one overlapped it. */
  crossSec: number;
  /** When the song on air starts to take the outgoing look (epoch ms). */
  settleFrom: number;
  /** The stem change this song is part of, until its clip has ended. */
  stem: StemTransition | null;
  swaps: StemSwaps | null;
  /** When the clip starts for this listener (epoch ms). */
  startAt: number | null;
  /** The clip has been seen to start; before that `startAt` is a forecast. */
  sure: boolean;
  /** The title of the song coming in. */
  incoming: string;
  syncOffsetMs: number;
  hot: StemName | null;
  onHot: (stem: StemName | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const dial = useRef<StemDialHandle>(null);
  const { lite } = useLiteMode();
  const still = !!useReducedMotion() || lite;

  const [lean, setLean] = useState(false);
  const [line, setLine] = useState('');
  const waiting = useRef({ shown: 0, at: 0 });

  /** Paints now, and says whether anything but the slow turn is moving. */
  const draw = (): boolean => {
    const now = performance.now();
    const listener = Date.now() + syncOffsetMs;
    // A forecast can run out before the clip is seen to start: hold at the start.
    const clock = startAt == null ? null : (listener - startAt) / 1000;
    const at = clock == null || sure ? clock : Math.min(clock, 0);
    const settled = stem?.incomingId === onAirId && listener >= settleFrom;
    const changing = !!stem && !!swaps && at != null && !settled;
    const parts = changing ? deskDial(stem, swaps, at) : WHOLE;
    // The rings of a stem change carry it across; nothing else may fade over them.
    const dissolve = changing && stem.incomingId === onAirId ? 0 : recordDissolve(listener, onAirAt, crossSec, settleFrom);
    // The next record slides in and out, also when the change is called off.
    const w = waiting.current;
    w.shown += (parts.waiting - w.shown) * (still ? 1 : 1 - Math.exp(-(now - w.at) / 220));
    w.at = now;
    dial.current?.draw({ ...parts, turn: onAirId ? TURN * now / 1000 : 0, waiting: w.shown, dissolve, voice: 0 });
    setLean(changing && leaning(stem, at));
    setLine(stem && swaps && !settled ? deskDialLine(stem, swaps, at, sure, incoming, hot) : hot ? partName(hot) : '');
    return changing || (dissolve > 0 && dissolve < 1) || Math.abs(parts.waiting - w.shown) > 0.002;
  };
  const latest = useRef(draw);
  useLayoutEffect(() => {
    latest.current = draw;
    // At once, so new rings never show for a frame in the old song's place.
    draw();
  });

  useEffect(() => {
    if (!box.current) return;
    let frame = 0;
    let timer = 0;
    const stop = () => { cancelAnimationFrame(frame); window.clearInterval(timer); };
    let slot = -1;
    let busy = false;
    const tick = (now: number) => {
      if (busy || restSlot(now) !== slot) {
        slot = restSlot(now);
        busy = latest.current();
      }
      frame = requestAnimationFrame(tick);
    };
    // Scrolled away it rests; everything it draws is worked out from the clock.
    const seen = new IntersectionObserver(([entry]) => {
      stop();
      if (!entry?.isIntersecting) return;
      if (still) timer = window.setInterval(() => latest.current(), STILL_MS);
      else frame = requestAnimationFrame(tick);
    });
    seen.observe(box.current);
    return () => { stop(); seen.disconnect(); };
  }, [still]);

  return <div ref={box} className={styles.record} data-leaning={lean || undefined}>
    <StemDial ref={dial} className={styles.dial} tilted={lean} loose hot={hot} onHover={onHot} />
    <p className={styles.line}>{line}</p>
  </div>;
}
