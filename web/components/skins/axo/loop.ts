// The AXO loop's bookkeeping, kept free of React so its promises can be
// pinned by tests. An SVG child is never a layer of its own: any attribute or
// style write repaints the node's box, in WebKit on the CPU and even for the
// value already there, and a frame's many small boxes merge into one large
// one. That repaint is nearly all the skin costs, so the loop writes only what
// changed and runs about 30 times a second in every browser.

import { foldBpm } from '../shared';
import { levelsFromBins, syntheticLevels, type Levels } from '../levels';

/** The DOM calls the loop makes on a node. */
export interface LoopNode {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  readonly style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): string;
  };
}

export interface Writer {
  /** Set an attribute, or remove it with null, unless that is what this
   *  writer last wrote there. */
  attr(el: LoopNode, name: string, value: string | null): void;
  /** The same for an inline style property. */
  style(el: LoopNode, prop: string, value: string | null): void;
}

/** A write-on-change memory for one run of the loop. It remembers only its
 *  own writes, so it suits what React leaves alone while the loop runs; a
 *  fresh run starts empty and writes everything once. */
export function createWriter(): Writer {
  const memory = new WeakMap<LoopNode, Map<string, string | null>>();
  const changed = (el: LoopNode, key: string, value: string | null) => {
    let seen = memory.get(el);
    if (!seen) memory.set(el, (seen = new Map()));
    if (seen.has(key) && seen.get(key) === value) return false;
    seen.set(key, value);
    return true;
  };
  return {
    attr(el, name, value) {
      if (!changed(el, name, value)) return;
      if (value == null) el.removeAttribute(name);
      else el.setAttribute(name, value);
    },
    style(el, prop, value) {
      if (!changed(el, `style:${prop}`, value)) return;
      if (value == null) el.style.removeProperty(prop);
      else el.style.setProperty(prop, value);
    },
  };
}

/** The loop's frame spacing: about 30 a second, set a little under 33 ms so
 *  every other frame of a 60 Hz display clears it through rAF's jitter. */
export const FRAME_MS = 30;

/** Lets a frame through once `minMs` has passed since the last one it let
 *  through; 0 lets every frame through. */
export function frameGate(minMs: number): (now: number) => boolean {
  let last = -Infinity;
  return now => {
    if (now - last < minMs) return false;
    last = now;
    return true;
  };
}

/** Whether the loop can stop: nothing is playing or tuning, and everything it
 *  moves has landed. A cone's scale is written to a thousandth, so a kick this
 *  small already draws as none. */
export function atRest(s: { phase: string; arm: number; armTarget: number; punch: number; scrolling: boolean }): boolean {
  return s.phase !== 'live' && s.phase !== 'connecting' && s.arm === s.armTarget && s.punch < 0.004 && !s.scrolling;
}

/** What the speakers hear each frame. `bins` is the analyser's frame, null
 *  where it can't be read (iOS). Once it has carried a sound its silence is
 *  believed and the speakers rest; until then all zeros may be a WebKit build
 *  that never answers, so those keep the stand-in pulse at the track's tempo. */
export function createEar(): (bins: Uint8Array | null, seconds: number, bpm: number | null) => Levels {
  let heard = false;
  return (bins, seconds, bpm) => {
    if (bins) {
      heard ||= bins.some(v => v > 0);
      if (heard) return levelsFromBins(bins);
    }
    return syntheticLevels(seconds, foldBpm(bpm, 70, 150));
  };
}
