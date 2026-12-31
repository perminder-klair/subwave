// When a library file counts as replaced: the walk keeps a track's id when its
// file is replaced at the same path (Navidrome derives the id from the path),
// so one of these signals is the only way the new audio ever gets measured.
// Pure: scripts/replaced-file.test.ts. Callers: library-db.upsertTrackMeta (the
// size), music/file-changes.ts (Navidrome's own change time) and the walk
// (tag-library/flags.ts), which clears or accepts the candidates of each signal
// behind decideReplacedClear.

import { pruneHoldThreshold } from './prune-policy.js';
import { REPLACED_SIGNALS, type ReplacedAnswerValue, type ReplacedSignal } from '../schemas/replaced-answer.js';

// Any Subsonic server: the walked size differs from a known stored one. A
// stored NULL (a row walked before file facts existed) is not a change. Misses
// a repaired file that kept its exact size, which is what the change time is for.
export function fileReplaced(storedSize: number | null | undefined, walkedSize: number | null | undefined): boolean {
  return storedSize != null && storedSize > 0 && walkedSize != null && walkedSize > 0 && storedSize !== walkedSize;
}

// Navidrome: the server re-imported the file (its native `updatedAt`) after
// SUB/WAVE last measured the whole track (the oldest analysis facet row). A
// track never measured has nothing stale to clear. A re-import also follows a
// tag-only edit, so such a track is re-analysed too: the accepted cost.
// `updatedAt` is the FILE's mtime (Navidrome's ModTime), not a server clock: a
// device with a wrong clock or a timezone-shifted SMB/FAT mount can date a file
// in the future, where it would postdate every measurement for ever and be
// re-analysed on every walk. A date past now + the margin is no change.
export function changedAfterMeasure(
  updatedAt: string | null | undefined,
  lastMeasuredAt: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!updatedAt || !lastMeasuredAt) return false;
  const changed = Date.parse(updatedAt);
  const measured = Date.parse(lastMeasuredAt);
  if (!Number.isFinite(changed) || !Number.isFinite(measured)) return false;
  if (futureDated(changed, now)) return false;
  return changed > measured;
}

// When an accepted file's measurements stand from: now, or the file's own date
// when that is later. A file dated up to the margin ahead is still a change
// (futureDated above lets it through), so a stamp of now would leave it newer
// than its measurement and the next walk would find it again.
export function acceptedAt(updatedAt: string | null | undefined, now: number = Date.now()): string {
  const changed = updatedAt ? Date.parse(updatedAt) : NaN;
  return new Date(Number.isFinite(changed) ? Math.max(changed, now) : now).toISOString();
}

// How far back each walk asks Navidrome for changes: from the newest change
// time the previous walk saw, less a margin for clock skew and a scan still
// writing while the previous walk read. No mark (the first walk) is null here,
// and file-changes.changedFiles then stops at the library's oldest measurement.
// A mark in the future (saved before the cap below, or by a skewed clock) is
// read as now: above every real change, it would blind the signal.
// The limit: `updatedAt` is the file's mtime, and the mark reads it as an import
// clock. A file whose mtime predates the floor is never read, however recently
// Navidrome imported it (cp -p, rsync -t, mv from another folder, a restore).
// A size change still finds it; a same-size one is missed.
export const CHANGE_MARK_MARGIN_MS = 6 * 3_600_000;
export function changesFloor(mark: string | null | undefined, now: number = Date.now()): number | null {
  const t = mark ? Date.parse(mark) : NaN;
  return Number.isFinite(t) ? Math.min(t, now) - CHANGE_MARK_MARGIN_MS : null;
}

/** A file date past now + the margin: a wrong clock, never a real change. */
export function futureDated(changedMs: number, now: number = Date.now()): boolean {
  return changedMs > now + CHANGE_MARK_MARGIN_MS;
}

/** The mark a walk may save: the newest change it read, never later than now. */
export function capMark(newest: string | null | undefined, now: number = Date.now()): string | null {
  const t = newest ? Date.parse(newest) : NaN;
  if (!Number.isFinite(t)) return null;
  return t > now ? new Date(now).toISOString() : newest!;
}

// How many replaced tracks one walk may clear on its own. Clearing throws away
// the analyzer's work for each (days of it at library scale) and drops its
// stems, and some real events trip both signals across the whole library: a
// ReplayGain, Picard or beets "save all" (size and mtime on every file), a
// NAS migration or restore that does not keep mtimes, then a full scan. Held
// like a mass prune (music/prune-policy.ts, the same threshold, on the total of
// both signals): above it the walk clears nothing and says so. The candidates
// are found again by the next walk (the size is not stored and the change-time
// mark does not move while held), until the operator answers.
//
// The answer is one verdict per signal (#2549), because the two usually have
// different causes: a change time on a file of the same size is almost always a
// tag write in place (accept), a new size is often a real replacement, such as a
// quality upgrade at the same path (clear). A file found by both counts as size
// (the walk checks the size first), so it follows the size verdict.
//   clear:  the candidate's analysis is erased for re-analysis (clearTrackAudio).
//   accept: nothing is cleared: the sizes are stored, the measurements date from
//           now (acceptedAt) and the mark moves, so the same files are not found
//           again (library-db acceptReplacedFiles).
// --confirm-replaced clears every signal and --accept-replaced accepts every
// signal, as before. A named one answers both: --confirm-replaced=size clears
// the size candidates and accepts the change-time ones, the same answer as
// --accept-replaced=time. Every flag given votes on each signal, and accept wins
// a disagreement, since it loses nothing (both bare flags accept everything, as
// they always did). A signal nobody answered clears under the threshold, as
// every candidate did before this answer existed, and holds the walk above it.
// A named answer applies under the threshold too: there, --accept-replaced=time
// keeps the analysis of change-time candidates that would otherwise have
// cleared on their own.
export type ReplacedVerdict = 'clear' | 'accept';

/** The operator's answer: every value each flag was given (a CLI may repeat one). */
export interface ReplacedAnswer {
  confirm?: readonly ReplacedAnswerValue[];
  accept?: readonly ReplacedAnswerValue[];
}

// What one flag value says about one signal: its own verdict for a signal it
// covers (true, or that signal's name), the opposite for the other signal.
function vote(value: ReplacedAnswerValue, signal: ReplacedSignal, own: ReplacedVerdict): ReplacedVerdict {
  if (value === true || value === signal) return own;
  return own === 'clear' ? 'accept' : 'clear';
}

/** Each signal's verdict, or null when nobody answered it. Accept wins a disagreement. */
export function replacedSignalVerdicts(answer: ReplacedAnswer): Record<ReplacedSignal, ReplacedVerdict | null> {
  const verdict = (signal: ReplacedSignal): ReplacedVerdict | null => {
    const votes = [
      ...(answer.confirm ?? []).map(v => vote(v, signal, 'clear')),
      ...(answer.accept ?? []).map(v => vote(v, signal, 'accept')),
    ];
    if (votes.includes('accept')) return 'accept';
    return votes.length ? 'clear' : null;
  };
  return { size: verdict('size'), time: verdict('time') };
}

/**
 * The answer a walk was started with, from its command line. The value may
 * follow `=` or a space (`--confirm-replaced=size`, `--confirm-replaced size`),
 * as `--limit N` takes its number: the spaced slip must never read as the bare
 * flag, which would clear the signal the operator meant to keep. The CLI takes
 * no positional arguments, so a word after the flag that is not another flag is
 * its value. An unknown value (`=all`, ` all`) is no answer.
 */
export function replacedAnswerFromArgs(args: readonly string[]): ReplacedAnswer {
  const named = (value: string): ReplacedAnswerValue[] =>
    (REPLACED_SIGNALS as readonly string[]).includes(value) ? [value as ReplacedSignal] : [];
  const values = (flag: string): ReplacedAnswerValue[] => args.flatMap((arg, i): ReplacedAnswerValue[] => {
    if (arg.startsWith(`${flag}=`)) return named(arg.slice(flag.length + 1));
    if (arg !== flag) return [];
    const next = args[i + 1];
    return next !== undefined && !next.startsWith('-') ? named(next) : [true];
  });
  return { confirm: values('--confirm-replaced'), accept: values('--accept-replaced') };
}

/** How a hold's candidates split between the signals: on the hold event and the tagger's `replacedHold`. */
export interface ReplacedSplit { bySize: number; byChangeTime: number }

export type ReplacedDecision =
  | { held: false; size: ReplacedVerdict; time: ReplacedVerdict }
  | { held: true; message: string };

export function decideReplacedClear(opts: ReplacedSplit & { knownTracks: number; answer?: ReplacedAnswer }): ReplacedDecision {
  const verdicts = replacedSignalVerdicts(opts.answer ?? {});
  const candidates = opts.bySize + opts.byChangeTime;
  const limit = pruneHoldThreshold(opts.knownTracks);
  const unanswered = (opts.bySize > 0 && !verdicts.size) || (opts.byChangeTime > 0 && !verdicts.time);
  if (candidates <= limit || !unanswered) {
    return { held: false, size: verdicts.size ?? 'clear', time: verdicts.time ?? 'clear' };
  }
  const n = (x: number) => x.toLocaleString('en-GB');
  return {
    held: true,
    message: `${n(candidates)} tracks look replaced at the same path since they were measured `
      + `(more than ${n(limit)}; ${n(opts.bySize)} by size, ${n(opts.byChangeTime)} by change time): `
      + 'their audio analysis was NOT cleared. A tag editor\'s "save all" or a restore that reset file dates does '
      + 'this. If the audio did not change, run the reconcile with --accept-replaced to keep the analysis. If the '
      + 'files really were replaced, run it with --confirm-replaced to clear it for re-analysis. To answer the two '
      + 'apart, --confirm-replaced=size clears the files whose size changed and keeps the analysis of those found '
      + 'by change time alone (usually a tag write in place). docs/deployment.md has the commands.',
  };
}
