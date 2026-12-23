// Malformed convenience vars warn and fall back; they must not stop boot.
// Required vars keep explicit call-site checks. envIssues feeds the startup booth log.

import { z } from 'zod';

export interface EnvIssue {
  name: string;
  value: string;
  problem: string;
  usedInstead: string;
}

const issues: EnvIssue[] = [];
// name + value already reported: a var read on every request (envParsed) warns
// once per distinct value, not once per read.
const reported = new Set<string>();

/** Every malformed env var seen while building config, in read order. */
export function envIssues(): readonly EnvIssue[] {
  return issues;
}

function note(name: string, value: string, problem: string, usedInstead: unknown): void {
  const key = `${name}\0${value}`;
  if (reported.has(key)) return;
  reported.add(key);
  issues.push({ name, value, problem, usedInstead: String(usedInstead) });
  console.warn(`[env] ${name}="${value}" ${problem} — using ${String(usedInstead)} instead`);
}

// Absent/empty means unset; malformed nonempty values warn and fall back.
// `usedInstead` names the fallback in the warning when its value alone would
// not say what happens (an `undefined` that means "no ceiling").
function read<T>(name: string, schema: z.ZodType<T>, fallback: T, reportIssue = true, usedInstead: unknown = fallback): T {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return fallback;
  const parsed = schema.safeParse(raw.trim());
  if (parsed.success) return parsed.data;
  if (reportIssue) note(name, raw, parsed.error.issues[0]?.message || 'is not valid', usedInstead);
  return fallback;
}

export interface NumOptions {
  /** Inclusive floor, default 1. Pass 0 explicitly where zero means "disabled". */
  min?: number;
  max?: number;
}

function bounded(base: z.ZodNumber, { min = 1, max }: NumOptions): z.ZodNumber {
  const s = base.min(min, `must be at least ${min}`);
  return max == null ? s : s.max(max, `must be at most ${max}`);
}

/** An integer var; floats are rejected outright rather than truncated. */
export function envInt(name: string, fallback: number, opts: NumOptions = {}): number {
  const schema = z
    .string()
    .regex(/^[-+]?\d+$/, 'is not a whole number')
    .transform(Number)
    .pipe(bounded(z.number().int(), opts));
  return read(name, schema, fallback);
}

/** A decimal var (speeds, seconds). */
export function envFloat(name: string, fallback: number, opts: NumOptions = {}): number {
  const schema = z
    .string()
    .regex(/^[-+]?(\d+\.?\d*|\.\d+)$/, 'is not a number')
    .transform(Number)
    .pipe(bounded(z.number().finite(), opts));
  return read(name, schema, fallback);
}

/** An http(s) URL var; a bare host or non-http scheme is rejected. */
export function envUrl(name: string, fallback: string, { reportIssue = true } = {}): string {
  // A refine can run after URL parsing fails and throw from new URL().
  // Use one check to preserve the never-throw contract.
  const schema = z.string().refine((u) => {
    try {
      return /^https?:$/.test(new URL(u).protocol);
    } catch {
      return false;
    }
  }, 'is not an http(s) URL');
  return read(name, schema, fallback, reportIssue);
}

/** A plain string var; nothing to fail, so it never warns. */
export function envStr(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

const ON_WORDS = ['1', 'true', 'yes', 'on'];
const OFF_WORDS = ['0', 'false', 'no', 'off'];

/** An on/off var: 1/true/yes/on or 0/false/no/off, in any case. Anything else
 *  (`enable`, a typo) warns and keeps the fallback rather than reading as off. */
export function envBool(name: string, fallback: boolean): boolean {
  const schema = z
    .string()
    .refine((v) => ON_WORDS.includes(v.toLowerCase()) || OFF_WORDS.includes(v.toLowerCase()),
      'is not on or off (1/true/yes/on, 0/false/no/off)')
    .transform((v) => ON_WORDS.includes(v.toLowerCase()));
  return read(name, schema, fallback);
}

/**
 * An on/off var whose absence means something of its own: `null` when unset
 * (or malformed, which warns), so a saved setting can decide instead. An env
 * value set either way wins over that setting.
 */
export function envBoolOrUnset(name: string, unsetMeans: string): boolean | null {
  const schema = z
    .string()
    .refine((v) => ON_WORDS.includes(v.toLowerCase()) || OFF_WORDS.includes(v.toLowerCase()),
      'is not on or off (1/true/yes/on, 0/false/no/off)')
    .transform((v) => ON_WORDS.includes(v.toLowerCase()));
  return read<boolean | null>(name, schema, null, true, unsetMeans);
}

/** A string var constrained to a fixed set of values. */
export function envEnum<T extends string>(name: string, values: readonly T[], fallback: T): T {
  const schema = z.enum(values as unknown as [T, ...T[]]);
  return read<T>(name, schema, fallback);
}

/**
 * A var parsed by a shared schema, for a var with more than one reader: the
 * web reads the same SUBWAVE_* vars through the generated mirror of the same
 * schema (schemas/hosted.ts), so both sides parse one value one way. Read on
 * every call, never cached; a malformed value warns once (see `note`).
 */
export function envParsed<T>(
  name: string,
  schema: z.ZodType<T, string>,
  fallback: T,
  { fallbackLabel }: { fallbackLabel?: string } = {},
): T {
  return read<T>(name, schema, fallback, true, fallbackLabel ?? fallback);
}
