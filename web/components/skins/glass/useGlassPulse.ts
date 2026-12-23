'use client';

// Glass's one frame loop: the music into the room, and in a dive the lens to
// wherever it is going (./motion.ts holds the sums).
//
// It renders nothing and re-renders nothing. Each frame it writes four custom
// properties on the room, which Glass.module.css reads (`--kick` and `--level`
// for the fog, the veil, the ring and the type; `--lx` and `--ly`, the lens's
// offset from its post), and the lens's optics into the one object the lens
// was handed, which the engine reads again on every frame it draws.
//
// The loop runs only while `on`: sound is coming out and motion is allowed.
// Off, the properties are removed and every rule falls back to its resting
// value, so lite mode and reduced motion get the finished still frame. The
// music arrives through the shared analyser; where that can't be read (iOS) a
// pulse at the track's tempo stands in.

import { useEffect, useRef, type RefObject } from 'react';
import type { GlassOptics } from '@/components/liquid-glass/glass-layer';
import { usePlayerAudio } from '@/components/player/PlayerCore';
import { useAnalyser } from '@/lib/hooks';
import { ease, levelsFromBins, syntheticLevels } from '../levels';
import { diveLens, kickOptics, lensTarget, restPulse, stepPulse, wanderPoint, type Point } from './motion';

const VARS = ['--kick', '--level', '--lx', '--ly'] as const;

export function useGlassPulse({ roomRef, on, dive, bpm, base, optics, wordRef }: {
  roomRef: RefObject<HTMLElement | null>;
  on: boolean;
  /** The lens has left its post: it follows the pointer, the sung word, or
   *  its own walk. */
  dive: boolean;
  bpm: number;
  /** The lens's resting optics, and the object the lens reads. */
  base: GlassOptics;
  optics: GlassOptics;
  /** The centre of the word being sung, in the room's own px; null when no
   *  line is on the page. Written by GlassLyrics. */
  wordRef: RefObject<Point | null>;
}): void {
  const { audioRef } = usePlayerAudio();
  const { read } = useAnalyser(audioRef, on);
  const live = useRef({ dive, bpm });
  live.current = { dive, bpm };

  useEffect(() => {
    const room = roomRef.current;
    if (!on || !room) return;

    let w = room.clientWidth;
    let h = room.clientHeight;
    const ro = new ResizeObserver(() => {
      w = room.clientWidth;
      h = room.clientHeight;
    });
    ro.observe(room);

    let pointer: (Point & { at: number }) | null = null;
    const onMove = (e: PointerEvent) => {
      const box = room.getBoundingClientRect();
      pointer = { x: e.clientX - box.left, y: e.clientY - box.top, at: performance.now() };
    };
    const onLeave = () => { pointer = null; };
    room.addEventListener('pointermove', onMove);
    room.addEventListener('pointerleave', onLeave);

    const pulse = restPulse();
    const written: Record<string, string> = {};
    const put = (name: (typeof VARS)[number], value: string) => {
      if (written[name] === value) return;
      written[name] = value;
      room.style.setProperty(name, value);
    };

    let raf = 0;
    let last = 0;
    let walk = 0;
    let pos: Point | null = null;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      // A long gap is a hidden tab coming back, not a frame: don't leap.
      const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
      last = now;

      const bins = read();
      stepPulse(pulse, bins ? levelsFromBins(bins) : syntheticLevels(now / 1000, live.current.bpm), dt);
      put('--kick', pulse.kick.toFixed(2));
      put('--level', pulse.level.toFixed(2));
      kickOptics(base, pulse.kick, optics);

      if (!live.current.dive) {
        if (pos) {
          pos = null;
          delete written['--lx'];
          delete written['--ly'];
          room.style.removeProperty('--lx');
          room.style.removeProperty('--ly');
        }
        return;
      }
      // The walk runs on the music's clock: a louder passage walks faster.
      walk += dt * (0.3 + 0.9 * pulse.level);
      const target = lensTarget({
        now,
        pointer,
        word: wordRef.current,
        wander: wanderPoint(walk, w, h, diveLens(w, h)),
      });
      pos ??= { x: w / 2, y: h / 2 };
      pos.x = ease(pos.x, target.x, target.rate, dt);
      pos.y = ease(pos.y, target.y, target.rate, dt);
      put('--lx', `${(pos.x - w / 2).toFixed(1)}px`);
      put('--ly', `${(pos.y - h / 2).toFixed(1)}px`);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      room.removeEventListener('pointermove', onMove);
      room.removeEventListener('pointerleave', onLeave);
      for (const name of VARS) room.style.removeProperty(name);
      // The lens draws its last frame at rest: this cleanup runs before the
      // lens's own effect answers the same change of `live`.
      kickOptics(base, 0, optics);
    };
  }, [on, read, roomRef, base, optics, wordRef]);
}
