import { useEffect, useState } from 'react';
import { nextCount } from './desk-view';

/** The listener's clock (epoch ms, sync offset added), for what the desk shows by
 *  time. It moves once a second, and right on each of `times`, so a view that is
 *  due to change does not wait out the second. `countTo` is what the desk counts
 *  down to: the second turns with that count, so two countdowns never disagree. */
export function useDeskNow(times: readonly number[], syncOffsetMs: number, countTo = 0): number {
  // An object, so every wake renders and sets the next timer. A bare number that
  // reads the same millisecond twice renders nothing, and the clock stops there.
  const [clock, setClock] = useState(() => ({ now: Date.now() }));
  const now = clock.now + syncOffsetMs;
  const next = times.reduce((soonest, at) => at > now && at < soonest ? at : soonest, nextCount(now, countTo));
  useEffect(() => {
    // Rounded up: a stem change starts on part of a millisecond, and a timer drops
    // the part, so it would wake just short of the change.
    const timer = window.setTimeout(() => setClock({ now: Date.now() }), Math.max(0, Math.ceil(next - syncOffsetMs - Date.now())));
    return () => window.clearTimeout(timer);
  }, [clock, next, syncOffsetMs]);
  return now;
}
