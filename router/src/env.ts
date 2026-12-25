// Numeric env vars. A mistyped value warns and falls back to the default, and
// never stops the router: a bare Number() turns a typo into NaN, which
// setTimeout fires at once. The same rule as the controller's util/env.ts,
// which this package cannot import.

/** A whole number. `min` defaults to 1; pass 0 where zero means something. */
export function envInt(name: string, fallback: number, { min = 1, max = Infinity }: { min?: number; max?: number } = {}): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = /^[-+]?\d+$/.test(raw) ? Number(raw) : NaN;
  const problem = Number.isNaN(value) ? 'is not a whole number'
    : value < min ? `must be at least ${min}`
      : value > max ? `must be at most ${max}`
        : null;
  if (!problem) return value;
  console.warn(`[env] ${name}="${raw}" ${problem} — using ${fallback} instead`);
  return fallback;
}
