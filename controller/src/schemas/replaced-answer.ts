// The operator's answer to a replaced-file hold (music/replaced-file-policy.ts),
// as POST /library/reconcile and POST /tag-library take it in `confirmReplaced`
// and `acceptReplaced` (#2549): `true` answers every candidate, and 'size' or
// 'time' names the signal that found them. A named answer is about both signals:
// `confirmReplaced: 'size'` clears the size candidates and accepts the
// change-time ones, which is the same answer as `acceptReplaced: 'time'`. The
// policy turns it into one verdict per signal (replacedSignalVerdicts).
//
// Lenient on purpose, like the `=== true` it replaces: a value that is not one of
// these is no answer, never a 400, so a typo leaves the walk held (the safe
// side: nothing is cleared or accepted that the operator did not name).
import { z } from 'zod';

/** The two signals that find a file replaced at the same path: its size, and Navidrome's change time. */
export const REPLACED_SIGNALS = ['size', 'time'] as const;
export type ReplacedSignal = (typeof REPLACED_SIGNALS)[number];

export const replacedAnswerSchema = z.union([z.literal(true), z.enum(REPLACED_SIGNALS)]);
export type ReplacedAnswerValue = z.infer<typeof replacedAnswerSchema>;

/** A request body's value, or undefined for anything that is not an answer. */
export function parseReplacedAnswer(raw: unknown): ReplacedAnswerValue | undefined {
  const parsed = replacedAnswerSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
