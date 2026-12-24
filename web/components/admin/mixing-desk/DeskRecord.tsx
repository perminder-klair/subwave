'use client';

// The record on the Mixing Desk: the song on air, turning beside its waveform.
// Before a stem change the next record shows underneath; during it the record
// leans back and each ring is thrown off as that part changes songs. An ordinary
// change swaps no ring: the whole record fades into the next.
//
// It stands beside the waveform and never over it, because the operator syncs by
// what is under "now". The two sets of rings alternate song by song with the
// deck's own two colours, so the record a change ends on is the one that stays.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { useLiteMode } from '@/hooks/useLiteMode';
import { TURN } from '../../stem-dial/geometry';
import { StemDial, type StemDialHandle } from '../../stem-dial/StemDial';
import { WHOLE, deskDial, deskDialLine, deskSwaps, leaning, partName } from './desk-dial';
import type { StemName, StemTransition } from './stem-preview';
import styles from './DeskRecord.module.css';

/** Drawn this often where nothing moves between draws. */
const STILL_MS = 250;
const ease = (v: number) => v * v * (3 - 2 * v);

export function DeskRecord({ onAirId, warm, crossSec, stem, startAt, sure, incoming, syncOffsetMs, hot, onHot }: {
  onAirId: string | undefined;
  /** Whether the outgoing song of `stem`, or the one on air without it, has the deck's first colour. */
  warm: boolean;
  /** How long the song before this one overlapped it. */
  crossSec: number;
  /** The stem change this song is part of, until its clip has ended. */
  stem: StemTransition | null;
  /** When the clip starts for this listener (epoch ms). */
  startAt: number | null;
  /** The clip has been seen to start; before that `startAt` is a forecast. */
  sure: boolean;
  incoming: string;
  syncOffsetMs: number;
  hot: StemName | null;
  onHot: (stem: StemName | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const dial = useRef<StemDialHandle>(null);
  const { lite } = useLiteMode();
  const still = !!useReducedMotion() || lite;
  const swaps = useMemo(() => stem && deskSwaps(stem), [stem]);

  // A song that came in without stems fades in over the one before. Worked out
  // while rendering, or the new record would show whole for a frame first.
  const stemTo = stem?.incomingId;
  const [was, setWas] = useState({ onAirId, stemTo });
  const [fade, setFade] = useState<{ seconds: number } | null>(null);
  if (was.onAirId !== onAirId || was.stemTo !== stemTo) {
    setWas({ onAirId, stemTo });
    if (was.onAirId !== onAirId) {
      const plain = was.onAirId && onAirId && was.stemTo !== onAirId && stemTo !== onAirId;
      setFade(plain ? { seconds: Math.max(0.8, Math.min(20, crossSec)) } : null);
    }
  }

  const [lean, setLean] = useState(false);
  const [line, setLine] = useState('');
  const fadeFrom = useRef<{ fade: object | null; at: number }>({ fade: null, at: 0 });
  const waiting = useRef({ shown: 0, at: 0 });

  const draw = () => {
    const now = performance.now();
    if (fadeFrom.current.fade !== fade) fadeFrom.current = { fade, at: now };
    const faded = fade ? Math.min(1, (now - fadeFrom.current.at) / 1000 / fade.seconds) : 0;
    // A forecast can run out before the clip is seen to start: hold at the start.
    const clock = startAt == null ? null : (Date.now() + syncOffsetMs - startAt) / 1000;
    const at = clock == null || sure ? clock : Math.min(clock, 0);
    const parts = stem && swaps && at != null && !fade ? deskDial(stem, swaps, at) : WHOLE;
    // The next record slides in and out, also when the change is called off.
    const w = waiting.current;
    w.shown += (parts.waiting - w.shown) * (still ? 1 : 1 - Math.exp(-(now - w.at) / 220));
    w.at = now;
    dial.current?.draw({ ...parts, turn: onAirId ? TURN * now / 1000 : 0, waiting: w.shown, dissolve: ease(faded), voice: 0 });
    setLean(!!stem && at != null && !fade && leaning(stem, at));
    setLine(stem && swaps ? deskDialLine(stem, swaps, at, sure, incoming, hot) : hot ? partName(hot) : '');
    if (fade && faded >= 1) setFade(null);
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
    const tick = () => { latest.current(); frame = requestAnimationFrame(tick); };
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

  // While one song fades into another, the song on air is the incoming record.
  const first = fade ? !warm : warm;
  return <div ref={box} className={styles.record} data-leaning={lean || undefined}>
    <StemDial ref={dial} className={styles.dial} warm={first ? 'from' : 'to'} tilted={lean} loose hot={hot} onHover={onHot} />
    <p className={styles.line}>{line}</p>
  </div>;
}
