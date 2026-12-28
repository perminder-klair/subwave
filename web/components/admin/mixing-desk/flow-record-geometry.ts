// Radii in the deck's 100 × 100 coordinate system.
export const FLOW_OUTER_RADIUS = 46;
// The label extends to radius 22. Leave a visible run-out gap for the headshell.
export const FLOW_INNER_RADIUS = 27;

export function flowBands(size: number, durations?: number[]) {
  const lengths = Array.from({ length: size }, (_, i) => durations?.[i] ?? 0);
  const valid = lengths.every(n => Number.isFinite(n) && n > 0);
  const weights = valid ? lengths : lengths.map(() => 1);
  const total = weights.reduce((a, b) => a + b, 0);
  let outer = FLOW_OUTER_RADIUS;
  return weights.map(weight => {
    const inner = outer - (FLOW_OUTER_RADIUS - FLOW_INNER_RADIUS) * weight / total;
    const band = { outer, inner };
    outer = inner;
    return band;
  });
}

export const FLOW_ARM_PIVOT = [92, 8] as const;

// The stylus tip in TurntableArm's local coordinates is (1.39, 53.15).
// Solve the pivot rotation for the requested distance from the spindle.
export function armAngle(radius: number) {
  radius = Math.max(FLOW_INNER_RADIUS, Math.min(FLOW_OUTER_RADIUS, radius));
  let lo = -10, hi = 25;
  for (let i = 0; i < 24; i++) {
    const angle = (lo + hi) / 2;
    const a = angle * Math.PI / 180;
    const x = FLOW_ARM_PIVOT[0] + 1.39 * Math.cos(a) - 53.15 * Math.sin(a);
    const y = FLOW_ARM_PIVOT[1] + 1.39 * Math.sin(a) + 53.15 * Math.cos(a);
    if (Math.hypot(x - 50, y - 50) > radius) lo = angle;
    else hi = angle;
  }
  return (lo + hi) / 2;
}
