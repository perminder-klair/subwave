import { useEffect, useState } from 'react';

/** The time, re-read twice a minute: for a card whose clock moves with no new
 *  data to redraw it. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
