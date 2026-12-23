'use client';

// The Mixing Desk's playhead as a Liquid Glass lens: the track swells and bends
// as it passes under "now".
//
// The glass can only bend what it can picture, and WaveSurfer draws inside a
// shadow root the glass does not look into. So the strip under the lens is
// copied each frame into a small canvas that sits exactly over the original,
// and the glass pictures that alone. This is also what keeps it cheap: the
// deck's hundreds of beat ticks are never walked as DOM.

import { useEffect, useRef, useState, type RefObject } from 'react';
import { GlassLayer, type GlassOptics } from '../../liquid-glass/glass-layer';
import { useGlassRemeasure } from '../../../hooks/useGlassRemeasure';
import styles from './NowPlayingWaveform.module.css';

const OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.55,
  // Any stronger and the beat ticks along the top leave the glass.
  zoom: 1.2,
  rimShine: 0.9,
  shadow: 0.7,
};

/** How long the list of things to copy is trusted before it is looked up again. */
const SOURCES_MS = 250;

interface Tick { x: number; y1: number; y2: number; downbeat: boolean }
interface Source {
  segment: HTMLElement;
  waves: HTMLCanvasElement[];
  ticks: Tick[];
  beat: string | null;
  downbeat: string | null;
}

/** A tick's stroke as the page shows it, or null where it is hidden. */
function strokeOf(line: Element | undefined): string | null {
  if (!line) return null;
  const style = getComputedStyle(line);
  return style.display === 'none' ? null : style.stroke;
}

function readSources(timeline: HTMLElement, ticksOf: WeakMap<Element, { key: string; ticks: Tick[] }>): Source[] {
  return [...timeline.querySelectorAll<HTMLElement>('[data-track-id]')].map(segment => {
    const waves = [...segment.querySelectorAll('div')].flatMap(el =>
      el.shadowRoot ? [...el.shadowRoot.querySelectorAll<HTMLCanvasElement>('.canvases canvas')] : []);
    const svg = segment.querySelector('svg');
    if (!svg) return { segment, waves, ticks: [], beat: null, downbeat: null };
    const lines = [...svg.children];
    const key = `${svg.getAttribute('viewBox')}:${lines.length}`;
    let known = ticksOf.get(svg);
    if (known?.key !== key) {
      known = {
        key,
        ticks: lines.map(line => {
          const y2 = Number(line.getAttribute('y2'));
          return {
            x: Number(line.getAttribute('x1')),
            y1: Number(line.getAttribute('y1')),
            y2,
            downbeat: line.hasAttribute('data-downbeat'),
          };
        }),
      };
      ticksOf.set(svg, known);
    }
    return {
      segment,
      waves,
      ticks: known.ticks,
      beat: strokeOf(lines.find(line => !line.hasAttribute('data-downbeat'))),
      downbeat: strokeOf(lines.find(line => line.hasAttribute('data-downbeat'))),
    };
  });
}

export function PlayheadLens({ timeline }: { timeline: RefObject<HTMLDivElement | null> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useGlassRemeasure(hostRef, true);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!visible || !canvas || !ctx) return;
    const ticksOf = new WeakMap<Element, { key: string; ticks: Tick[] }>();
    let sources: Source[] = [];
    let readAt = -Infinity;
    let frame = 0;

    const paint = (now: number) => {
      frame = requestAnimationFrame(paint);
      const root = timeline.current;
      if (!root) return;
      if (now - readAt > SOURCES_MS || sources.some(s => s.waves.some(wave => !wave.isConnected))) {
        sources = readSources(root, ticksOf);
        readAt = now;
      }
      const box = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(box.width * dpr);
      const h = Math.round(box.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, box.width, box.height);

      for (const source of sources) {
        const seg = source.segment.getBoundingClientRect();
        const left = seg.left - box.left;
        const top = seg.top - box.top;
        if (left > box.width || left + seg.width < 0) continue;
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, seg.width, seg.height);
        ctx.clip();
        for (const wave of source.waves) {
          const r = wave.getBoundingClientRect();
          if (!wave.width || !wave.height || r.right < box.left || r.left > box.right) continue;
          ctx.drawImage(wave, r.left - box.left, r.top - box.top, r.width, r.height);
        }
        for (const tick of source.ticks) {
          const x = left + tick.x;
          const stroke = tick.downbeat ? source.downbeat : source.beat;
          if (!stroke || x < -1 || x > box.width + 1) continue;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = tick.downbeat ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(x, top + tick.y1);
          ctx.lineTo(x, top + tick.y2);
          ctx.stroke();
        }
        ctx.restore();
      }
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [timeline, visible]);

  return (
    <>
      <span data-playhead-lens="" className={styles.lens} aria-hidden="true">
        <canvas ref={canvasRef} className={styles.lensPicture} />
        <span ref={hostRef} data-glass-host="" className={styles.lensGlass}>
          <GlassLayer
            material="clear"
            backdrop="[data-playhead-lens]"
            tint={0.06}
            swell={false}
            live={visible}
            optics={OPTICS}
          />
        </span>
      </span>
      {/* Outside the box the glass pictures, or it would bend its own needle. */}
      <span className={styles.lensNeedle} />
    </>
  );
}
