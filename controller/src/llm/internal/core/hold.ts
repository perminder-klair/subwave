// Cross-call backoff per LLM or cloud-voice target (subwave-brain issue #30).
//
// withTransientRetry smooths a blip inside ONE call, and failover.ts's sticky
// window steers calls to a configured backup. Neither remembers anything when
// there is no backup, so every new call (each track, each director tick) went
// straight back to a target that had just refused or failed. On the hosted
// DJ Brain that meant one station calling once a minute for nine days after
// its monthly cap (15k refusals), and another making ~16k calls a day through
// an outage. A hold is that memory:
//
//   refused — the target said no and will keep saying it: a spent monthly cap
//             or quota, a rejected or inactive key, a retired model. Calls
//             stop at once. The hold lasts until the target's Retry-After (the
//             brain sends the month reset) but at most PROBE_EVERY_MS, so one
//             probe an hour picks up a plan upgrade or a raised cap the same
//             day instead of on the 1st.
//   failing — the target is down or overloaded: 5xx, rate limits, timeouts,
//             unreachable. From the second consecutive failed call, calls wait
//             30 s, 1, 2, 4… up to 15 min (jittered), or the target's own
//             Retry-After when longer (capped at an hour).
//
// While a hold lasts, a call fails at once with HoldError and no network
// request; callers take the path they already take when the model fails.
// When it expires, ONE call is let through as the probe (the others still
// wait); its success clears the hold, its failure lengthens it. A hold is
// keyed by target, model and a hash of the key, so changing any of them in
// Settings starts clean. Process-local: a restart forgets it, which costs one
// probe.

import { createHash } from 'node:crypto';
import {
  errReason, retryAfterMs, isGenerationControlError, isModelUnavailable, isProviderRequestTimeout, isQuotaOrAuthError,
  isRateLimited, isServerExhausted, isTransient, isUnreachable, isUpstreamOverloaded,
} from './pure.js';

export type HoldKind = 'refused' | 'failing';

interface HoldState {
  kind: HoldKind | null;   // null: failures counted, not yet held
  until: number;
  failures: number;        // consecutive failed calls
  reason: string;
  since: number;
  label: string;
  probeUntil: number;      // a probe is in flight until then
  calls: number;           // calls turned away by this hold
}

export const PROBE_EVERY_MS = 60 * 60_000;
export const FAILING_BASE_MS = 30_000;
export const FAILING_MAX_MS = 15 * 60_000;
const RETRY_AFTER_MAX_MS = 60 * 60_000;
// A probe that never reports (its caller was cancelled) frees the slot after this.
const PROBE_TIMEOUT_MS = 2 * 60_000;
// Failed calls in a row before a `failing` hold starts: one bad call is a blip.
const FAILING_THRESHOLD = 2;

const holds = new Map<string, HoldState>();

export class HoldError extends Error {
  readonly code = 'LLM_ON_HOLD';
  constructor(readonly target: string, readonly kind: HoldKind, readonly retryAt: number, readonly reason: string) {
    // Deliberately free of status codes and provider wording, so no classifier
    // in pure.ts reads a hold as a transient, quota or unreachable error.
    super(`${target} is paused until ${new Date(retryAt).toISOString()} (${kind === 'refused' ? 'refused' : 'failing'})`);
    this.name = 'HoldError';
  }
}

export function isHoldError(err: unknown): err is HoldError {
  return (err as { code?: unknown } | null)?.code === 'LLM_ON_HOLD';
}

/** The hold key for one target: label + endpoint + a short hash of the key. */
export function holdKey(label: string, endpoint: string, apiKey: unknown): string {
  const k = typeof apiKey === 'string' && apiKey ? createHash('sha256').update(apiKey).digest('hex').slice(0, 12) : '-';
  return `${label}|${endpoint}|${k}`;
}

/** What a failed call says about its target. Pure. */
export function classifyFailure(err: unknown): HoldKind | null {
  const e = err as any;
  if (!e || isHoldError(e)) return null;
  // The caller's own budget or cancellation says nothing about the target; a
  // provider request timeout (no answer at all) does.
  if (isGenerationControlError(e) && !isProviderRequestTimeout(e)) return null;
  if (isQuotaOrAuthError(e) || isModelUnavailable(e)) return 'refused';
  if (isProviderRequestTimeout(e) || isUnreachable(e) || isServerExhausted(e) || isRateLimited(e)
    || isUpstreamOverloaded(e) || isTransient(e)) return 'failing';
  return null;
}

/** How long a hold lasts. Pure; `random` is a test seam. */
export function holdMs(kind: HoldKind, failures: number, retryAfter: number | null, random: () => number = Math.random): number {
  if (kind === 'refused') return Math.min(retryAfter ?? PROBE_EVERY_MS, PROBE_EVERY_MS);
  const step = Math.min(FAILING_BASE_MS * 2 ** Math.max(0, failures - FAILING_THRESHOLD), FAILING_MAX_MS);
  const jittered = Math.round(step * (0.8 + 0.4 * random()));
  return Math.max(jittered, Math.min(retryAfter ?? 0, RETRY_AFTER_MAX_MS));
}

/**
 * Throws HoldError if `key` is held; otherwise lets the call through. An
 * expired hold lets exactly one caller through as the probe.
 */
export function checkHold(key: string, now: number = Date.now()): void {
  const h = holds.get(key);
  if (!h || !h.kind) return;
  if (now < h.until || now < h.probeUntil) {
    h.calls++;
    throw new HoldError(h.label, h.kind, Math.max(h.until, h.probeUntil), h.reason);
  }
  h.probeUntil = now + PROBE_TIMEOUT_MS;
}

/** True if `key` would be turned away now. Read-only: claims no probe. */
export function isHeld(key: string, now: number = Date.now()): boolean {
  const h = holds.get(key);
  return !!h?.kind && (now < h.until || now < h.probeUntil);
}

export function noteSuccess(key: string): void {
  const h = holds.get(key);
  if (!h) return;
  holds.delete(key);
  if (h.kind) console.log(`[llm-hold] ${h.label} answering again — calls resume (${h.calls} held back)`);
}

/** Record a failed call; returns the hold it started or extended, if any. */
export function noteFailure(key: string, label: string, err: unknown, now: number = Date.now()): HoldKind | null {
  const kind = classifyFailure(err);
  if (!kind) return null;
  const prev = holds.get(key);
  const failures = (prev?.failures ?? 0) + 1;
  const reason = errReason(err as any);
  if (kind === 'failing' && failures < FAILING_THRESHOLD) {
    holds.set(key, { kind: null, until: 0, failures, reason, since: prev?.since ?? now, label, probeUntil: 0, calls: 0 });
    return null;
  }
  const ms = holdMs(kind, failures, retryAfterMs(err));
  holds.set(key, { kind, until: now + ms, failures, reason, since: prev?.kind ? prev.since : now, label, probeUntil: 0, calls: prev?.calls ?? 0 });
  console.log(`[llm-hold] ${label} ${kind === 'refused' ? 'refused' : 'failing'} (${reason}) — pausing calls for ${Math.round(ms / 1000)}s`);
  return kind;
}

export interface HoldSnapshot {
  target: string;
  kind: HoldKind;
  reason: string;
  since: number;
  retryAt: number;
  failures: number;
  heldCalls: number;
}

/** Current holds, for /debug and the doctor. */
export function holdsSnapshot(now: number = Date.now()): HoldSnapshot[] {
  const out: HoldSnapshot[] = [];
  for (const h of holds.values()) {
    if (!h.kind) continue;
    out.push({ target: h.label, kind: h.kind, reason: h.reason, since: h.since, retryAt: Math.max(h.until, h.probeUntil, now), failures: h.failures, heldCalls: h.calls });
  }
  return out;
}

/** Test seam. */
export function resetHoldsForTest(): void {
  holds.clear();
}
