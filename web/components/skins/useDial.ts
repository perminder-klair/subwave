'use client';

// One way to turn every knob, fader and thumbwheel a skin draws. The skin owns
// the drawing; this owns the hand on it:
//
//   drag    up or right is more, down or left is less. Both axes, because a
//           knob in the corner of a phone has no room below it. A drag moves
//           from where the value stands, so a press never makes it jump, and
//           Escape puts it back. A fader passes `jump`, and a press on its
//           track goes there.
//   wheel   by distance, so a mouse notch and a touchpad glide agree. The page
//           doesn't scroll under it, and a page scroll that carries the dial
//           under the pointer never turns it. `wheelPx: null` turns this off.
//   keys    arrows, Page Up/Down, Home and End, repeating while held. They
//           preventDefault, so a skin's window shortcuts don't step it again.
//
// The drag is UI SDK's bindDrag, and dial.ts has the arithmetic.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, RefCallback, RefObject } from 'react';
import { bindDrag, dragThreshold } from '@ui-sdk/core';
import { toast } from 'sonner';
import { useIsIOS } from '@/lib/hooks';
import {
  WHEEL_GAP_MS, dragAxis, dragBy, keyTo, settle, takeSteps, wheelTravel, type DialAxis, type DialRange,
} from './dial';

type Drawn = HTMLElement | SVGElement;

/** How long the readout stays after the last turn. */
const READOUT_MS = 900;

/** A callback ref whose element reports wheel turns in whole steps, up or
 *  right positive. React's onWheel is passive, so it can't keep the page
 *  still; this listens natively. */
export function useWheelSteps<E extends Drawn>(onSteps: (steps: number) => void, pxPerStep: number): RefCallback<E> {
  const latest = useRef({ onSteps, pxPerStep });
  useLayoutEffect(() => { latest.current = { onSteps, pxPerStep }; });
  return useCallback((el: E | null) => {
    if (!el) return;
    let last = -Infinity;
    let rest = 0;
    let ours = false;
    let pointed = false;
    // Whose gesture this is, settled at its first event. Scrolling the page
    // moves the dial under a still pointer, so after a scroll elsewhere the
    // pointer has to move on the dial before the wheel is the dial's.
    const watch = (e: WheelEvent) => {
      const over = e.target instanceof Node && el.contains(e.target);
      if (e.timeStamp - last > WHEEL_GAP_MS) {
        ours = over && pointed;
        rest = 0;
      }
      if (!over) pointed = false;
      last = e.timeStamp;
    };
    // By position: a scroll under a still pointer sends moves too, and WebKit
    // leaves movementX at 0.
    let x = NaN;
    let y = NaN;
    const onMove = (e: globalThis.PointerEvent) => {
      const moved = e.clientX !== x || e.clientY !== y;
      x = e.clientX;
      y = e.clientY;
      if (moved && e.target instanceof Node && el.contains(e.target)) pointed = true;
    };
    const onWheel = (event: Event) => {
      const e = event as WheelEvent;
      // Ctrl with the wheel is a pinch: the page's zoom, not ours.
      if (!ours || e.ctrlKey) return;
      e.preventDefault();
      const turn = takeSteps(rest, wheelTravel(e), latest.current.pxPerStep);
      rest = turn.rest;
      if (turn.steps) latest.current.onSteps(turn.steps);
    };
    window.addEventListener('wheel', watch, { capture: true, passive: true });
    window.addEventListener('pointermove', onMove, { capture: true, passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('wheel', watch, true);
      window.removeEventListener('pointermove', onMove, true);
      el.removeEventListener('wheel', onWheel);
    };
  }, []);
}

export interface DialOptions extends DialRange {
  label: string;
  value: number;
  onChange: (value: number) => void;
  valueText?: string;
  /** Pixels of drag to a step, or measured from the element as a drag starts. */
  dragPx: number | ((el: Element) => number);
  /** Pixels of wheel to a step. A mouse notch is about a hundred. Null, fixed
   *  for the control's life, leaves the wheel to the page. */
  wheelPx: number | null;
  /** The one axis a fader runs along; a knob takes either. */
  axis?: DialAxis;
  /** For a fader: the value under a press, or null on its thumb. */
  jump?: (e: PointerEvent<Element>) => number | null;
  /** What to do instead when the dial can't turn anything here. */
  locked?: (() => void) | null;
}

export interface Dial<E extends Drawn> {
  /** Spread on the element that is the control. */
  props: {
    ref: RefCallback<E>;
    role: 'slider';
    tabIndex: 0;
    'aria-label': string;
    'aria-valuemin'?: number;
    'aria-valuemax'?: number;
    'aria-valuenow': number;
    'aria-valuetext'?: string;
    'aria-disabled'?: true;
    onPointerDown: (e: PointerEvent<E>) => void;
    onKeyDown: (e: KeyboardEvent<E>) => void;
  };
  node: RefObject<E | null>;
  /** True while it is being turned and just after: when to show the value. */
  turning: boolean;
}

export function useDial<E extends Drawn>(options: DialOptions): Dial<E> {
  const latest = useRef(options);
  // Where the value stands, ahead of React: several wheel events can land
  // between two renders.
  const at = useRef(options.value);
  const seen = useRef(options.value);
  const busy = useRef(false);
  const [turning, setTurning] = useState(false);
  useLayoutEffect(() => {
    latest.current = options;
    // Mid-turn, a render for some other reason can still carry the old value;
    // taking it would lose the step just made.
    if (!busy.current || options.value !== seen.current) at.current = options.value;
    seen.current = options.value;
  });

  const timer = useRef(0);
  const showValue = useCallback((held: boolean) => {
    window.clearTimeout(timer.current);
    busy.current = true;
    setTurning(true);
    if (held) return;
    timer.current = window.setTimeout(() => {
      busy.current = false;
      setTurning(false);
    }, READOUT_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const set = useCallback((next: number, held = false) => {
    showValue(held);
    const settled = settle(next, latest.current);
    if (settled === at.current) return;
    at.current = settled;
    latest.current.onChange(settled);
  }, [showValue]);

  const stopDrag = useRef<(() => void) | null>(null);
  const node = useRef<E | null>(null);
  const wheelRef = useWheelSteps<E>(steps => {
    const o = latest.current;
    if (o.locked) o.locked();
    else set(at.current + steps * o.step);
  }, options.wheelPx ?? Infinity);
  const ref = useCallback((el: E | null) => {
    node.current = el;
    const unbind = latest.current.wheelPx == null ? undefined : wheelRef(el);
    // touch-action: none is not enough on an SVG shape: Chromium still pans
    // the page from it and cancels the drag. Claiming the touch does it.
    const claim = (e: Event) => { if (e.cancelable) e.preventDefault(); };
    el?.addEventListener('touchstart', claim, { passive: false });
    return () => {
      el?.removeEventListener('touchstart', claim);
      node.current = null;
      stopDrag.current?.();
      stopDrag.current = null;
      if (typeof unbind === 'function') unbind();
    };
  }, [wheelRef]);

  const onPointerDown = useCallback((e: PointerEvent<E>) => {
    // The first finger keeps the dial; a second changes nothing.
    if (e.button !== 0 || stopDrag.current) return;
    const el = e.currentTarget;
    const o = latest.current;
    el.focus({ preventScroll: true });
    if (o.locked) { o.locked(); return; }

    const before = at.current;
    const pressed = o.jump?.(e) ?? null;
    if (pressed != null) set(pressed, true);
    // As settled: a press past the end of a track starts from the end.
    let exact = pressed == null ? before : at.current;
    const px = typeof o.dragPx === 'number' ? o.dragPx : o.dragPx(el);
    const from = { x: e.clientX, y: e.clientY };
    let axis = o.axis;
    let last: number | null = o.jump && axis ? from[axis] : null;
    // bindDrag is typed for HTML elements and uses nothing an SVG one lacks.
    stopDrag.current = bindDrag(el as unknown as HTMLElement, e.nativeEvent, {
      threshold: o.jump ? 0 : dragThreshold,
      cancelOnEscape: true,
      onMove: p => {
        axis ??= dragAxis(p.x - from.x, p.y - from.y);
        const here = p[axis];
        // The pixels that made this a drag don't count, so it starts level. Only
        // those: a flick can arrive whole in one frame.
        last ??= from[axis] + Math.sign(here - from[axis]) * Math.min(dragThreshold, Math.abs(here - from[axis]));
        const moved = axis === 'x' ? here - last : last - here;
        last = here;
        exact = dragBy(exact, moved, px, latest.current);
        set(exact, true);
      },
      onEnd: (_event, canceled) => {
        stopDrag.current = null;
        if (canceled) set(before);
        else if (last != null) showValue(false);
      },
    });
  }, [set, showValue]);

  const onKeyDown = useCallback((e: KeyboardEvent<E>) => {
    const o = latest.current;
    const next = keyTo(at.current, e.nativeEvent, o);
    if (next == null) return;
    e.preventDefault();
    if (o.locked) o.locked();
    else set(next);
  }, [set]);

  return {
    node,
    turning,
    props: {
      ref,
      role: 'slider',
      tabIndex: 0,
      'aria-label': options.label,
      'aria-valuemin': options.min,
      'aria-valuemax': options.max,
      'aria-valuenow': options.value,
      'aria-valuetext': options.valueText,
      'aria-disabled': options.locked ? true : undefined,
      onPointerDown,
      onKeyDown,
    },
  };
}

/** iOS keeps a page's volume at full (#298), so a turn there would move the
 *  drawing and not the sound. Say what does work instead. */
export function sayDeviceVolume(): void {
  toast('Volume is on your device’s buttons.', {
    id: 'device-volume',
    description: 'iPhone and iPad don’t let a web page change it.',
  });
}

/** The volume, as a dial: whole percent, 200 px of drag end to end. */
export function useVolumeDial<E extends Drawn>(
  volume: number,
  setVolume: (v: number) => void,
  fader?: Pick<DialOptions, 'dragPx' | 'axis' | 'jump'>,
): Dial<E> {
  const ios = useIsIOS();
  const percent = Math.round(volume * 100);
  return useDial<E>({
    label: 'Volume',
    value: percent,
    onChange: v => setVolume(v / 100),
    valueText: `${percent}%`,
    min: 0,
    max: 100,
    step: 1,
    keyStep: 5,
    pageStep: 10,
    dragPx: 2,
    wheelPx: 20,
    locked: ios ? sayDeviceVolume : null,
    ...fader,
  });
}
