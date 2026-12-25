'use client';

// SW-9's dot-matrix screen: the level columns or the wave, on one canvas of
// whole cells (meter.ts has the sums). Unlit cells stay faintly visible, as
// they do on a real panel.
//
// The loop runs only while there is sound to show and somewhere to show it:
// the desk and the phone layouts are both mounted, and the hidden one measures
// 0 wide and never starts. When the music stops the columns fall to rest and
// the loop ends. Lite mode and reduced motion get one still frame. A frame
// redraws only the columns whose cells changed.

import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { useAnalyser } from '@/lib/hooks';
import { cn } from '@/lib/cn';
import { createColorProbe, readThemeRgb, watchTheme } from '@/lib/theme-rgb';
import { foldBpm } from '../shared';
import { useSkinCalm } from '../sharedHooks';
import {
  bandLevel, bandRanges, columnBox, follow, gridFor, levelColumn, settled, syntheticLevel, syntheticWave,
  waveColumn, waveSampler, type Column, type Follower, type Grid, type Picture,
} from './meter';

// Fixed hardware colours, as the glass is (Unit.module.css); only the peak
// dots take the theme's accent.
const LIT = '#f4f0e6';
const UNLIT = 'rgba(244, 240, 230, 0.055)';

/** The analyser's own smoothing makes ~33 ms frames visually identical. */
const FRAME_MS = 30;

/** How long every bin may read zero before the stand-in takes over. Desktop
 *  Safari wires the graph up then returns silence on a live MP3 mount
 *  (#298/#302) in ways the hook's one-shot probe can miss. */
const DEAD_MS = 2000;

/** The still frame's moment: a full, uneven profile. */
const STILL_SEC = 3.1;

const REST: Follower = { level: 0, peak: 0, since: 0 };
const flat = () => 0;

function paintColumn(ctx: CanvasRenderingContext2D, grid: Grid, w: number, i: number, c: Column, accent: string): void {
  const { x, width } = columnBox(grid, w, i);
  const cellH = grid.pitchY - grid.gapY;
  const cells = (from: number, to: number, fill: string) => {
    ctx.fillStyle = fill;
    for (let r = from; r < to; r++) ctx.fillRect(x, grid.height - (r + 1) * grid.pitchY + grid.gapY, width, cellH);
  };
  ctx.clearRect(x, 0, width, grid.height);
  cells(0, c.lo, UNLIT);
  cells(c.lo, c.hi, LIT);
  cells(c.hi, grid.rows, UNLIT);
  if (c.peak >= 0) {
    ctx.clearRect(x, grid.height - (c.peak + 1) * grid.pitchY + grid.gapY, width, cellH);
    cells(c.peak, c.peak + 1, accent);
  }
}

export interface UnitScreenProps {
  picture: Picture;
  playing: boolean;
  bpm: number | null | undefined;
  audioRef: RefObject<HTMLAudioElement | null>;
  className?: string;
}

export default memo(function UnitScreen({ picture, playing, bpm, audioRef, className }: UnitScreenProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const calm = useSkinCalm();
  const [size, setSize] = useState({ w: 0, h: 0, dpr: 1 });
  const [accent, setAccent] = useState(LIT);
  const visible = size.w > 0 && size.h > 0;
  const { ready, read, readWave, sampleRate } = useAnalyser(audioRef, playing && !calm && visible);
  // Kept across a change of picture or size, so neither drops the columns.
  const followers = useRef<Follower[]>([]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(el.clientWidth * dpr);
      const h = Math.round(el.clientHeight * dpr);
      setSize(cur => (cur.w === w && cur.h === h && cur.dpr === dpr ? cur : { w, h, dpr }));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      // iOS counts a canvas against its memory cap until it is zeroed.
      el.width = el.height = 0;
    };
  }, []);

  useEffect(() => {
    const el = canvasRef.current;
    const probe = createColorProbe();
    if (!el || !probe) return;
    const take = () => setAccent(`rgb(${readThemeRgb(el, probe).accent.join(',')})`);
    take();
    return watchTheme(take);
  }, []);

  useEffect(() => {
    const el = canvasRef.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx || !visible) return;
    const { w, h, dpr } = size;
    if (el.width !== w) el.width = w;
    if (el.height !== h) el.height = h;
    ctx.clearRect(0, 0, w, h);

    const grid = gridFor(picture, w, h, dpr);
    const tempo = foldBpm(bpm, 60, 140);
    let ranges: Array<[number, number]> = [];
    const drawn: Array<Column | undefined> = [];
    const put = (i: number, c: Column) => {
      const was = drawn[i];
      if (was && was.lo === c.lo && was.hi === c.hi && was.peak === c.peak) return;
      drawn[i] = c;
      paintColumn(ctx, grid, w, i, c, accent);
    };
    const putWave = (sample: (x: number) => number) => {
      for (let i = 0; i < grid.cols; i++) put(i, waveColumn(sample, i, grid.cols, grid.rows));
    };

    if (calm) {
      if (picture === 'wave') putWave(playing ? syntheticWave(STILL_SEC, tempo) : flat);
      else {
        for (let i = 0; i < grid.cols; i++) {
          const level = playing ? syntheticLevel(STILL_SEC, tempo, i, grid.cols) : 0;
          put(i, levelColumn({ level, peak: level, since: 0 }, grid.rows));
        }
      }
      return;
    }

    let raf = 0;
    let last = 0;
    let heard = -Infinity;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < FRAME_MS) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const sec = now / 1000;

      const bins = playing ? read() : null;
      if (bins?.some(v => v > 0)) heard = now;
      if (heard === -Infinity && bins) heard = now;
      const live = !!bins && now - heard < DEAD_MS;

      if (picture === 'wave') {
        const wave = live ? readWave() : null;
        putWave(!playing ? flat : wave ? waveSampler(wave) : syntheticWave(sec, tempo));
        if (!playing) cancelAnimationFrame(raf);
        return;
      }
      if (bins && !ranges.length) ranges = bandRanges(grid.cols, bins.length, sampleRate ?? 48_000);
      let still = true;
      for (let i = 0; i < grid.cols; i++) {
        const range = ranges[i];
        const target = !playing ? 0
          : live && range ? bandLevel(bins, range, i / Math.max(1, grid.cols - 1))
            : syntheticLevel(sec, tempo, i, grid.cols);
        const f = follow(followers.current[i] ?? REST, target, dt);
        followers.current[i] = f;
        if (!settled(f)) still = false;
        put(i, levelColumn(f, grid.rows));
      }
      if (!playing && still) cancelAnimationFrame(raf);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [visible, size, picture, playing, calm, ready, read, readWave, sampleRate, bpm, accent]);

  return (
    // A span, because the tune-in gate stands one inside its button.
    <span className={cn('relative block min-w-0', className)} aria-hidden="true">
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
    </span>
  );
});
