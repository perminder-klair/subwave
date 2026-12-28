'use client';

import { useEffect, useRef } from 'react';
import type { PreviewSnapshot } from './preview-player';

export function beatPhase(seconds: number, bpm: number, offset: number) {
  const beat = (seconds - offset) * bpm / 60;
  return ((beat % 1) + 1) % 1;
}

// The preview player publishes time updates at the browser's timeupdate rate.
// Interpolate between them while playing, and re-anchor on seeks and pauses.
export function VisualMetronome({ snap, stored, proposed, label = 'Visual metronome' }: {
  snap: PreviewSnapshot; stored: number | null; proposed: number | null; label?: string;
}) {
  const clock = useRef({ time: snap.time, at: 0, playing: false });
  const offset = useRef(0);
  const lights = useRef<Array<HTMLSpanElement | null>>([]);
  const valid = (n: number | null) => n != null && Number.isFinite(n) && n > 0 ? n : null;
  const tempos = [valid(stored), valid(proposed)];
  const position = () => {
    const c = clock.current;
    return c.time + (c.playing ? Math.max(0, performance.now() - c.at) / 1000 : 0);
  };

  useEffect(() => {
    clock.current = { time: snap.time, at: performance.now(), playing: snap.status === 'playing' };
  }, [snap.time, snap.status]);

  useEffect(() => {
    offset.current = 0;
  }, [snap.id]);

  useEffect(() => {
    if (snap.status !== 'playing') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const currentLights = lights.current;
    let frame = 0;
    const tick = () => {
      const time = position();
      tempos.forEach((bpm, i) => {
        const light = currentLights[i];
        if (!light || !bpm) return;
        const phase = beatPhase(time, bpm, offset.current);
        const pulse = media.matches ? 1 : Math.exp(-5 * phase);
        light.style.opacity = String(0.55 + 0.45 * pulse);
        light.style.transform = `scale(${0.85 + 0.15 * pulse})`;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      currentLights.forEach(light => {
        if (light) {
          light.style.opacity = '1';
          light.style.transform = '';
        }
      });
    };
    // The primitive tempos keep the animation stable across player updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.status, stored, proposed]);

  return (
    <div className="flex flex-wrap items-center gap-3 py-2 text-xs text-muted">
      <span>{label}</span>
      {tempos.map((bpm, i) => <span key={i} className="flex items-center gap-2">
        <span ref={el => { lights.current[i] = el; }} aria-hidden
          className={`inline-block size-6 rounded-full border border-current ${i === 0
            ? 'bg-[var(--accent)] text-[var(--accent)]'
            : 'bg-[var(--accent-2)] text-[var(--accent-2)]'}`} />
        {i === 0 ? 'Stored' : 'Proposed'} {bpm == null ? '—' : `${bpm} BPM`}
      </span>)}
      <button type="button" className="underline" disabled={snap.status !== 'playing'}
        title="Press on a beat to align both lights."
        onClick={() => { offset.current = position(); }}>Align to beat</button>
    </div>
  );
}
