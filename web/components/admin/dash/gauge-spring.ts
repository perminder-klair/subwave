// The springs behind the Dash's needles. Critically damped: they ease and
// settle, and never overshoot.

export interface Spring {
  x: number;
  v: number;
}

/** Moves the spring on by `dt` seconds and says whether it is still moving.
 *  Within `rest` of its target and slow enough to stay there, it lands on it
 *  exactly: a spring only ever approaches, so without this it never stops. */
export function springStep(s: Spring, target: number, dt: number, omega: number, rest: number): boolean {
  const a = omega * omega * (target - s.x) - 2 * omega * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
  if (Math.abs(target - s.x) >= rest || Math.abs(s.v) >= rest * omega) return true;
  s.x = target;
  s.v = 0;
  return false;
}
