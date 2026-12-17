// Same-leg retry decisions that depend on WHERE an attempt runs. Only an
// unpinned primary with a usable backup may give up on its own leg early, and
// the SDK's retries and withTransientRetry decide in the same per-attempt
// scope, so the two never disagree.
//
//   refusal       — a refused, unresolvable or connect-timed-out host: not
//                   coming back within a retry backoff, so the backup decides
//                   at once (pure.ts isConnectionRefused).
//   first answer  — the agent strategy cuts an attempt whose leg has not
//                   answered once (strategy/agent.ts, FIRST_ANSWER_SHARE in
//                   failover-policy.ts); `firstAnswerWatch` hands it the leg's
//                   answer state only where the backup can take over.
//   timed out     — on either leg of an unpinned call with a backup, an
//                   attempt that timed out before its leg answered once is not
//                   sent again on that leg (`timedOutResendBarred`), so a call
//                   that times out sends at most twice: primary, then backup.
//                   A single-leg station and pinned calls keep the agent's
//                   done-tool rescue of a hung native call.
import { AsyncLocalStorage } from 'node:async_hooks';
import { isConnectionRefused } from './pure.js';

interface AttemptScope {
  canFailover: () => boolean;
  answered: () => boolean;
  inFailoverPair: () => boolean;
}

const attemptScope = new AsyncLocalStorage<AttemptScope>();

// Enter a scope even when failover is disabled, so nested pinned/backup calls
// cannot inherit an enclosing primary's eligibility. Resolve the backup lazily.
// `answered` reports whether this attempt's leg has returned any generation;
// `inFailoverPair` whether the call is unpinned with a backup that can take it
// (either leg; a held backup cannot), defaulting to `canFailover`.
export function withRefusalFailover<T>(
  canFailover: () => boolean,
  fn: () => Promise<T>,
  answered: () => boolean = () => false,
  inFailoverPair: () => boolean = canFailover,
): Promise<T> {
  return attemptScope.run({ canFailover, answered, inFailoverPair }, fn);
}

export function shouldFailoverRefusal(err: Parameters<typeof isConnectionRefused>[0]): boolean {
  return isConnectionRefused(err) && attemptScope.getStore()?.canFailover() === true;
}

// The leg's answer state, or null where an unanswered leg must keep its whole
// budget: pinned calls, the backup leg, a primary whose backup is missing or
// held (cutting it early would only fail the call sooner).
export function firstAnswerWatch(): (() => boolean) | null {
  const scope = attemptScope.getStore();
  return scope && scope.canFailover() && scope.inFailoverPair() ? scope.answered : null;
}

// Whether this attempt timed out without its leg answering once, on a call
// that has a backup leg: then it ends here instead of being sent again.
export function timedOutResendBarred(): boolean {
  const scope = attemptScope.getStore();
  return !!scope && scope.inFailoverPair() && !scope.answered();
}
