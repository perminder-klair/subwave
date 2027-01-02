'use client';

// Moves the Dash's widgets to a new layout instead of jumping them there: after a
// step, a drop, a new width, an add or a remove, and in and out of the editor.
//
// A class for getSnapshotBeforeUpdate, the one place React lets the boxes be read
// after a change is decided and before the page has it. They are read as drawn, a
// glide under way included, so a second press turns a widget round where it is.
//
// What moves is the frame inside each slot (`data-glide`). The slot is in its
// final place from the first frame, which is what a drag and a scroll measure.

import { Component, createRef, type ReactNode } from 'react';
import { isLite } from '../../../lib/lite';
import { glideFrames, onScreen, type Box } from './glide-frames';

const TIMING = { duration: 380, easing: 'cubic-bezier(0.4, 0, 0.1, 1)' } as const;

/** Lite mode and reduced motion put things in place with no movement. */
export function movesStill(): boolean {
  return isLite() || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface Props {
  className: string;
  /** What the layout is now. A render that leaves it alone moves nothing. */
  arrangement: string;
  /** The widget being moved, which passes over the others. */
  lead: string | null;
  children: ReactNode;
}

export class Glide extends Component<Props> {
  private readonly root = createRef<HTMLDivElement>();
  private readonly playing = new Map<string, Animation>();

  private frames(): [id: string, el: HTMLElement][] {
    return Array.from(this.root.current?.querySelectorAll<HTMLElement>('[data-glide]') ?? [], el => [el.dataset.glide!, el]);
  }

  override getSnapshotBeforeUpdate(prev: Props): Map<string, Box> | null {
    if (prev.arrangement === this.props.arrangement || movesStill()) return null;
    return new Map(this.frames().map(([id, el]) => [id, el.getBoundingClientRect()]));
  }

  override componentDidUpdate(_prev: Props, _state: unknown, before: Map<string, Box> | null) {
    if (!before) return;
    this.playing.forEach(animation => animation.cancel());
    this.playing.clear();
    // Every box is read before any is moved, so the page is laid out once.
    const now = this.frames().map(([id, el]) => ({ id, el, to: el.getBoundingClientRect() }));
    for (const { id, el, to } of now) {
      const from = before.get(id);
      if (!onScreen(from ?? to, to, window.innerHeight)) continue;
      const frames = from
        ? glideFrames(from, to)
        : [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'scale(1)' }];
      if (!frames) continue;
      const zIndex = id === this.props.lead ? 2 : 1;
      this.playing.set(id, el.animate(frames.map(f => ({ ...f, zIndex })), TIMING));
    }
  }

  override render() {
    return <div ref={this.root} className={this.props.className}>{this.props.children}</div>;
  }
}
