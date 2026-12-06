// Auto-return (S19, getsubwave/desktop#20): a station left in Manual with
// nobody driving goes back to Auto by itself. Every rule of the clock is here,
// as pure functions over a small state the queue holds; the queue, the mode
// routes and the on-air write middleware only call them.
//
// The rules, decided 2026-12-02:
//   * The clock runs only while the mode runs as Manual (Manual, or Assist
//     until it exists), no DJ track is queued AND no DJ track is on air. A DJ
//     with tracks queued is driving, however long ago their last press, and a
//     DJ's track still playing holds the desk however long it is (a 12-minute
//     mix under a 10-minute setting plays out first). So the clock starts when
//     the DJ's last track ENDS: the moment the fallback playlist takes over,
//     seen by the queue's watcher as the track on air changing (decided
//     2026-12-02).
//   * A DJ track is one an operator put there (`operator`, a studio push or a
//     queue block) or a steer opened (`steer`). A listener request is not: a
//     request line that keeps filling would otherwise hold a desk nobody is at
//     in Manual for ever, which is the thing this exists to end.
//   * Any operator on-air write resets it (middleware/operator-on-air.ts lists
//     the routes); reads never do, so an app that only polls never holds the
//     desk. A lost connection does nothing by itself: the station cannot tell
//     a closed app from a DJ who is listening.
//   * The deadline is the later of "the DJ's last track ended" and "the last
//     operator on-air write", plus the configured minutes. It is read off
//     the stored minutes every time, so a changed setting moves a running
//     deadline (and one already past fires at the next tick).
//   * When it is due, the mode becomes `auto` through station-mode.ts
//     setStationMode, the path a switch by hand takes, persisted, with
//     `reason: 'auto-return'`.
//   * There is no off. The minutes have a floor of 1 (schemas/settings.ts
//     AUTO_RETURN_MINUTES_BOUNDS) and a stored 0 is repaired to the default.
//
// The state is memory only. A controller restart in Manual with nothing queued
// starts the clock again from boot: the station still comes back, a little
// later, and nothing a restart writes could hold it there.

import * as settings from '../settings.js';
import { DEFAULTS } from '../settings/defaults.js';
import { normalizeAutoReturnMinutes } from '../settings/normalize.js';

export interface AutoReturnClock {
  /** When the station last went from holding a DJ track (queued or on air)
   *  to holding none, while the clock could run; null while it holds one or
   *  the clock is stopped. */
  emptySince: number | null;
  /** The last operator on-air write, whatever the mode. */
  lastPress: number | null;
}

export const STOPPED_CLOCK: AutoReturnClock = { emptySince: null, lastPress: null };

/** The configured minutes, repaired: never 0, never off. */
export function autoReturnMinutes(): number {
  return normalizeAutoReturnMinutes(settings.get()?.autoReturn?.minutes, DEFAULTS.autoReturn.minutes);
}

/** Is this queued item the DJ's own, so that it holds the desk? */
export function isDjTrack(item: { operator?: boolean | null; steer?: unknown }): boolean {
  return item.operator === true || !!item.steer;
}

type Held = { operator?: boolean | null; steer?: unknown };

/** May the clock run at all: the mode runs as Manual, no DJ track waits, and
 *  none is on air. `onAir` is the queue's current item, null before the first
 *  play; a fallback (coast) play is never the DJ's. */
export function clockRuns(runsAs: 'auto' | 'manual', upcoming: readonly Held[], onAir: Held | null | undefined): boolean {
  return runsAs === 'manual' && !upcoming.some(isDjTrack) && !(onAir && isDjTrack(onAir));
}

/** The clock after looking at the station: starts when it may run and has no
 *  start yet, stops when it may not. Observing never resets a running clock. */
export function observe(clock: AutoReturnClock, runs: boolean, now: number): AutoReturnClock {
  if (!runs) return clock.emptySince == null ? clock : { ...clock, emptySince: null };
  return clock.emptySince == null ? { ...clock, emptySince: now } : clock;
}

/** An operator on-air write: the clock starts again from now. */
export function press(clock: AutoReturnClock, now: number): AutoReturnClock {
  return { ...clock, lastPress: now };
}

/** The instant (epoch ms) the station returns to Auto, or null when the clock
 *  is not running. */
export function deadline(clock: AutoReturnClock, runs: boolean, minutes: number): number | null {
  if (!runs || clock.emptySince == null) return null;
  return Math.max(clock.emptySince, clock.lastPress ?? -Infinity) + minutes * 60_000;
}

/** Should the station return to Auto now? */
export function due(clock: AutoReturnClock, runs: boolean, minutes: number, now: number): boolean {
  const at = deadline(clock, runs, minutes);
  return at != null && now >= at;
}

/** What the mode object on GET /state and GET /dj/mode carries: the minutes
 *  always (a console states the rule before a switch), the deadline as an ISO
 *  instant only while the clock really runs. Station time, never shifted by the
 *  listener buffer: this is an operator surface. */
export function autoReturnView(at: number | null, minutes: number): { minutes: number; at?: string } {
  return at == null ? { minutes } : { minutes, at: new Date(at).toISOString() };
}
