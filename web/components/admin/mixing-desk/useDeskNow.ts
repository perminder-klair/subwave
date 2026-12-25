import { useEffect, useState } from 'react';

/** The listener's clock (epoch ms, sync offset added), for what the desk shows by
 *  time. It moves once a second, and right on each of `times`, so a view that is
 *  due to change does not wait out the second. */
export function useDeskNow(times: readonly number[], syncOffsetMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  const next = times.reduce((soonest, at) => at > now + syncOffsetMs && at < soonest ? at : soonest, now + syncOffsetMs + 1000);
  useEffect(() => {
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, next - syncOffsetMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [now, next, syncOffsetMs]);
  return now + syncOffsetMs;
}
