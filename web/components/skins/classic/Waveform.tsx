'use client';

import { memo, useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '@/lib/cn';
import { useAnalyser } from '@/lib/hooks';
import { pollWhileVisible } from '@/lib/poll';

const BARS = 120;

// Swept logarithmically, equal distance per octave. A linear bin map put
// >11 kHz on the right half, where music carries almost no energy.
const FREQ_LO = 50;
const FREQ_HI = 16000;

// Resting bar height as a fraction of the band.
const REST = 0.1;

// Minimum ms between paints. rAF fires at display refresh, but the analyser's
// own smoothing makes ~33 ms frames visually indistinguishable.
const FRAME_MS = 30;

// How long every bin may read zero before the live loop declares the analyser
// dead and walks synthetic bars instead.
const DEAD_MS = 2000;

// Cadence of the synthetic walk: stepWalk's 0.45 lerp is tuned for ~60 ms
// steps and flickers at 30 ms. Both walks run on rAF and step on the first
// frame past it, so every step lands on a frame (four at 60 Hz); a 60 ms
// interval drifted against vsync and showed steps 50 and 67 ms apart.
const WALK_MS = 60;

// One step of the synthetic fallback: heavier motion on the left, easing off
// toward the right edge. Shared by the fallback loop and the watchdog.
function stepWalk(levels: Float32Array): void {
  for (let i = 0; i < BARS; i++) {
    const target = Math.pow(Math.random(), 1.4) * (1 - i / (BARS * 2.2));
    levels[i] = (levels[i] ?? 0) + (target - (levels[i] ?? 0)) * 0.45;
  }
}

// Backing-store resolution cap. The band sits at ~0.34 opacity, so 3x phone DPR
// buys nothing visible and triples the pixels painted.
const MAX_DPR = 2;

// A bar's height as a fraction of its box, from its 0-1 level.
function barHeight(level: number): number {
  return Math.min(1, REST + Math.pow(level, 0.7) * (1 - REST));
}

// The glow inside the deck (TransportBar): the same bars on a canvas so small
// that the browser's own smoothing blurs it as CSS stretches it. A
// backdrop-filter would re-blur the whole strip on every frame. One empty
// column each side lets the ends fade out too, so TransportBar lays the canvas
// one column wider than the band at both ends.
const GLOW_COLS = 40;
const GLOW_BARS = BARS / GLOW_COLS;
export const UNDERGLOW_W = GLOW_COLS + 2;
export const UNDERGLOW_H = 6;

// Ink moves the deck's lightness more than the accent does, and the labels'
// contrast with it, so the unplayed part glows fainter.
const GLOW_INK_ALPHA = 0.45;

const glowHeights = new Float32Array(GLOW_COLS);

function paintUnderglow(canvas: HTMLCanvasElement, levels: Float32Array, past: number, palette: Palette): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  for (let c = 0; c < GLOW_COLS; c++) {
    let sum = 0;
    for (let i = 0; i < GLOW_BARS; i++) sum += barHeight(levels[c * GLOW_BARS + i] ?? 0);
    glowHeights[c] = sum / GLOW_BARS;
  }
  // Hung from the deck's top edge, as the band's light carrying on down, each
  // column eased into its neighbours. A part-covered pixel is a softer one.
  const hang = (from: number, to: number) => {
    for (let c = Math.floor(from); c < to; c++) {
      const h = glowHeights[c] ?? 0;
      const eased = ((glowHeights[c - 1] ?? h) + 2 * h + (glowHeights[c + 1] ?? h)) / 4;
      const x = Math.max(c, from);
      ctx.fillRect(x + 1, 0, Math.min(c + 1, to) - x, eased * UNDERGLOW_H);
    }
  };
  const split = past / GLOW_BARS;
  ctx.clearRect(0, 0, UNDERGLOW_W, UNDERGLOW_H);
  ctx.globalAlpha = 1;
  ctx.fillStyle = palette.past;
  hang(0, split);
  ctx.globalAlpha = GLOW_INK_ALPHA;
  ctx.fillStyle = palette.bar;
  hang(split, GLOW_COLS);
}

interface Palette {
  bar: string;
  past: string;
}

// Themes apply as inline custom properties on <html> (lib/theme applyTheme), so
// the cached palette is dropped whenever that element's attributes change.
function resolvePalette(el: HTMLElement): Palette {
  const cs = getComputedStyle(el);
  const bar = cs.getPropertyValue('--color-ink').trim() || cs.getPropertyValue('--ink').trim();
  const past = cs.getPropertyValue('--color-vermilion').trim() || cs.getPropertyValue('--accent').trim();
  return { bar: bar || '#161412', past: past || '#d94b2a' };
}

// Per-bar [start, end) analyser-bin spans, kept FRACTIONAL: at the low end
// several bars fit inside one FFT bin, so the drive loop interpolates between
// neighbouring bins for narrow spans and averages every covered bin for wide
// ones. Only changes with the FFT size or sample rate, so callers cache it.
function buildBinRanges(binCount: number, sampleRate: number): Array<[number, number]> {
  const nyquist = sampleRate / 2;
  const hi = Math.min(FREQ_HI, nyquist);
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < BARS; i++) {
    const f0 = FREQ_LO * Math.pow(hi / FREQ_LO, i / BARS);
    const f1 = FREQ_LO * Math.pow(hi / FREQ_LO, (i + 1) / BARS);
    const p0 = Math.min(binCount - 1, Math.max(0, (f0 / nyquist) * binCount));
    const p1 = Math.min(binCount, Math.max(p0, (f1 / nyquist) * binCount));
    ranges.push([p0, p1]);
  }
  return ranges;
}

export interface WaveformProps {
  audioRef: RefObject<HTMLAudioElement | null>;
  tunedIn: boolean;
  /** Epoch ms when the current track started (from useStationFeed). */
  trackStartedAt: number | null;
  /** Track length in seconds — 0/undefined parks the progress split at 0. */
  duration: number;
  /** The small canvas inside the deck, painted with the same bars. */
  underglowRef?: RefObject<HTMLCanvasElement | null>;
  /** Focus mode: the band goes, and the glow in the deck plays on. */
  hidden?: boolean;
}

// One canvas paint per frame rather than 120 styled spans: ~0.25 ms/frame
// against ~2.8 ms, which is what lets the strip run on Pi-class devices.
export default memo(function Waveform({ audioRef, tunedIn, trackStartedAt, duration, underglowRef, hidden = false }: WaveformProps) {
  const { ready, read, sampleRate } = useAnalyser(audioRef, tunedIn);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelsRef = useRef<Float32Array>(new Float32Array(BARS));
  const pastBarsRef = useRef(0);
  const paletteRef = useRef<Palette | null>(null);
  const rangesRef = useRef<{ key: string; ranges: Array<[number, number]> } | null>(null);

  // prefers-reduced-motion or html.lite. CSS can't stop a JS animation loop, so
  // the gate lives here: no rAF, no fallback interval, static strip. Lite
  // toggles live from the theme menu, hence the observer.
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () =>
      setCalm(mq.matches || document.documentElement.classList.contains('lite'));
    update();
    mq.addEventListener('change', update);
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      mq.removeEventListener('change', update);
      mo.disconnect();
    };
  }, []);

  // Quantised to whole bars, so state changes every few seconds.
  const [pastBars, setPastBars] = useState(0);
  useEffect(() => {
    if (trackStartedAt == null || duration <= 0) {
      setPastBars(0);
      return;
    }
    return pollWhileVisible(() => {
      // Clamped at both ends: trackStartedAt is listener-time and can sit a few
      // seconds in the future on a cold load.
      const progress = Math.max(0, Math.min(1, (Date.now() - trackStartedAt) / 1000 / duration));
      setPastBars(Math.floor(progress * BARS));
    }, 1000);
  }, [trackStartedAt, duration]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    if (!W || !H) return;
    if (!paletteRef.current) paletteRef.current = resolvePalette(canvas);
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const slot = W / BARS;
    const gap = Math.min(2 * dpr, Math.max(1, slot * 0.25));
    const barW = Math.max(1, slot - gap);
    const levels = levelsRef.current;
    const past = pastBarsRef.current;
    ctx.clearRect(0, 0, W, H);
    // Bars grow symmetrically from the vertical centre; fillStyle only changes
    // at the progress boundary.
    ctx.fillStyle = past > 0 ? paletteRef.current.past : paletteRef.current.bar;
    for (let i = 0; i < BARS; i++) {
      if (i === past) ctx.fillStyle = paletteRef.current.bar;
      const bh = Math.max(1, barHeight(levels[i] ?? 0) * H);
      ctx.fillRect(i * slot, (H - bh) / 2, barW, bh);
    }
    const under = underglowRef?.current;
    if (under) paintUnderglow(under, levels, past, paletteRef.current);
  }, [underglowRef]);

  // Repaint on progress flips; the live loops also read the ref every frame.
  useEffect(() => {
    pastBarsRef.current = pastBars;
    draw();
  }, [pastBars, draw]);

  // Backing store tracks the CSS box (breakpoints swap the band height, #576)
  // at capped DPR.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => {
      const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width * dpr));
      const h = Math.max(1, Math.round(r.height * dpr));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      draw();
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [draw]);

  // Theme swaps write custom properties onto <html>, so drop the cached palette.
  useEffect(() => {
    const mo = new MutationObserver(() => {
      paletteRef.current = null;
      draw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    return () => mo.disconnect();
  }, [draw]);

  // Three modes: calm / not tuned in paints the resting strip once; a real
  // analyser drives rAF; and where the analyser can't attach, a rAF loop walks
  // synthetic bars every WALK_MS -- iOS and some desktop-Safari builds return
  // only zeros from createMediaElementSource on a live MP3 stream (#298/#302).
  useEffect(() => {
    const levels = levelsRef.current;
    if (calm || !tunedIn || !ready) {
      levels.fill(0);
      draw();
      if (calm || !tunedIn) return;
      // rAF also pauses in a hidden tab, as the interval it replaced did.
      let walkRaf = 0;
      let lastStep = 0;
      const walk = (now: number) => {
        walkRaf = requestAnimationFrame(walk);
        if (now - lastStep < WALK_MS) return;
        lastStep = now;
        stepWalk(levels);
        draw();
      };
      walkRaf = requestAnimationFrame(walk);
      return () => cancelAnimationFrame(walkRaf);
    }
    let raf = 0;
    let last = 0;
    // Desktop Safari can wire the graph up and then return only zeros (#298/
    // #302) in ways the hook's one-shot 600 ms probe misses, so keep reading and
    // the strip snaps back if the analyser comes alive.
    let deadSince: number | null = null;
    let lastWalk = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < FRAME_MS) return;
      last = now;
      const bins = read();
      if (!bins) return;
      const key = `${bins.length}:${sampleRate ?? 0}`;
      if (rangesRef.current?.key !== key) {
        rangesRef.current = { key, ranges: buildBinRanges(bins.length, sampleRate ?? 48000) };
      }
      const ranges = rangesRef.current.ranges;
      let live = false;
      for (let b = 0; b < bins.length; b++) {
        if (bins[b]) { live = true; break; }
      }
      if (live) {
        deadSince = null;
      } else {
        if (deadSince == null) deadSince = now;
        if (now - deadSince >= DEAD_MS) {
          // Walk at the fallback loop's cadence (WALK_MS).
          if (now - lastWalk >= WALK_MS) {
            lastWalk = now;
            stepWalk(levels);
            draw();
          }
          return;
        }
      }
      for (let i = 0; i < BARS; i++) {
        const [p0, p1] = ranges[i] ?? [0, 1];
        if (p1 - p0 < 1) {
          // Lerp the spectrum at the bar's centre so adjacent bars straddling
          // the same bin still differ.
          const c = Math.min(bins.length - 1, (p0 + p1) / 2);
          const b = Math.floor(c);
          const v0 = bins[b] ?? 0;
          const v1 = bins[b + 1] ?? v0;
          levels[i] = (v0 + (v1 - v0) * (c - b)) / 255;
        } else {
          const b0 = Math.floor(p0);
          const b1 = Math.max(b0 + 1, Math.ceil(p1));
          let sum = 0;
          for (let b = b0; b < b1; b++) sum += bins[b] ?? 0;
          levels[i] = sum / ((b1 - b0) * 255);
        }
      }
      draw();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [calm, tunedIn, ready, read, sampleRate, draw]);

  return (
    <div
      // The band's vertical shape is gated on viewport HEIGHT as well as width
      // (#576). The two wide variants use mutually exclusive height queries so
      // neither depends on class order to win.
      className={cn("pointer-events-none absolute inset-x-3 bottom-24 h-[110px] px-1 opacity-[0.34] sm:right-24 sm:left-0 sm:px-8 dark:opacity-[0.45] [@media(min-width:640px)_and_(max-height:759px)]:bottom-32 [@media(min-width:640px)_and_(max-height:759px)]:h-20 [@media(min-width:640px)_and_(min-height:760px)]:bottom-[128px] [@media(min-width:640px)_and_(min-height:760px)]:h-40", "transition-[opacity,visibility] duration-300", hidden && "invisible opacity-0 dark:opacity-0")}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="h-full w-full" />
    </div>
  );
});
