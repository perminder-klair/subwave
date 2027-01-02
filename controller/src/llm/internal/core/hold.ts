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
//   failing — the target is down or overloaded: 5xx, rate limits,
//             unreachable. From the second consecutive failed call, calls wait
//             30 s, 1, 2, 4… up to 15 min (jittered), or the target's own
//             Retry-After when longer (capped at an hour).
//
// A provider request timeout is neither. It says as much about the call as the
// target: a slow homelab Ollama times out on a 25-track tagging batch and
// answers the next short link, and a hold keyed per target would pause both.
// A call that got no answer is not billed either, so it is not what this
// guards against.
//
// While a hold lasts, a call fails at once with HoldError and no network
// request; callers take the path they already take when the model fails.
// When it expires, ONE call is let through as the probe (the others still
// wait); its success clears the hold, its failure lengthens it. A hold is
// keyed by target and a hash of the key, so a new key in Settings starts
// clean, and so does a new target. Process-local: a restart forgets it, which
// costs one probe.
//
// An LLM leg is two targets (HoldTarget): its host (provider, endpoint and
// key) and the model on it. A leg with per-call models (schemas/
// llm-call-models.ts) sends several models to one host, and what a failure
// says decides which it holds (failureScope): an unreachable host or a
// refusal of the key itself (401, 402, auth wording, a quota that names no
// model: pure.ts isKeyRefusal) is the host's, so every model on it waits
// after two failed calls in all, not two per model, and a new model in
// Settings stays held with it; any other 403 (a moderation flag, a
// region-locked or gated model), a retired model, a quota naming its model,
// a 5xx or a rate limit stays the model's, so a healthy model on the same
// host and key, a backup there included, keeps working and a new model starts
// clean. A call is turned away while either of its two is held.
//
// A failure no rule above reads still settles the probe: one with an HTTP
// status (a 400, say) means the target answered, which clears the hold, and
// one without (our own deadline, a cancel) frees the probe slot for the next
// caller instead of turning calls away until PROBE_TIMEOUT_MS.
//
// A failed call that reports while its target is already on a `failing` hold,
// with no probe out, was sent before the hold began, beside the ones that started
// it. It is the same failure, so it never lengthens the hold, except to a longer
// Retry-After of its own: eight tag batches in flight (music/tag-library/tag.ts)
// would otherwise turn one rate limit's 30 s into 15 min.
//
// An operator's own press goes through regardless (withHoldBypass): manual
// triggers are exempt from every automatic gate, and a press after a plan
// upgrade on the same key is how the operator finds out it worked. It claims
// no probe slot, and its outcome is noted like any other call.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import {
  errReason, retryAfterMs, isGenerationControlError, isKeyRefusal, isModelQuota, isModelUnavailable, isQuotaOrAuthError,
  isRateLimited, isServerExhausted, isTransient, isUnreachable, isUpstreamOverloaded, unwrapSdkError,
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
const FAILING_BASE_MS = 30_000;
export const FAILING_MAX_MS = 15 * 60_000;
const RETRY_AFTER_MAX_MS = 60 * 60_000;
// A probe that never reports (its caller was cancelled) frees the slot after this.
const PROBE_TIMEOUT_MS = 2 * 60_000;
// Failed calls in a row before a `failing` hold starts: one bad call is a blip.
const FAILING_THRESHOLD = 2;

const holds = new Map<string, HoldState>();

// An operator press in flight (withHoldBypass). The scope closes when its
// function settles, so work it left running (a fire-and-forget drain) does
// not keep the bypass.
interface BypassScope { open: boolean }
const bypass = new AsyncLocalStorage<BypassScope>();

/** Run an operator's manual press: calls inside it are not turned away by a hold. */
export async function withHoldBypass<T>(fn: () => Promise<T>): Promise<T> {
  const scope: BypassScope = { open: true };
  try {
    return await bypass.run(scope, fn);
  } finally {
    scope.open = false;
  }
}

function bypassing(): boolean {
  return bypass.getStore()?.open === true;
}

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

/** An LLM leg's two hold keys: the model on its host, and the host itself. */
export interface HoldTarget {
  model: string;
  host: string;
  label: string;      // the model's label, as `provider:model`
  hostLabel: string;  // the host's, as `provider (endpoint)`
}

/** The hold target for a model on a host: `label` is `provider:model`. */
export function holdTarget(provider: string, label: string, endpoint: string, apiKey: unknown): HoldTarget {
  return {
    model: holdKey(label, endpoint, apiKey),
    host: holdKey(`host:${provider}`, endpoint, apiKey),
    label,
    hostLabel: endpoint && endpoint !== provider ? `${provider} (${endpoint})` : provider,
  };
}

/** Whose failure this is: the host's (unreachable, or the key itself refused:
 *  every model it serves fails the same) or one model's (retired, any other
 *  403, a quota that names the model, a 5xx, a rate limit). Pure. */
export function failureScope(err: unknown): 'host' | 'model' {
  const e = err as Parameters<typeof isModelUnavailable>[0];
  if (!e || isModelUnavailable(e) || isModelQuota(e)) return 'model';
  return isUnreachable(e) || isKeyRefusal(e) ? 'host' : 'model';
}

function keysOf(target: string | HoldTarget): string[] {
  return typeof target === 'string' ? [target] : [target.host, target.model];
}

/** What a failed call says about its target. Pure. */
export function classifyFailure(err: unknown): HoldKind | null {
  const e = err as any;
  if (!e || isHoldError(e)) return null;
  // The caller's own budget or cancellation says nothing about the target, and
  // neither does a provider request timeout (the header above).
  if (isGenerationControlError(e)) return null;
  if (isQuotaOrAuthError(e) || isModelUnavailable(e)) return 'refused';
  if (isUnreachable(e) || isServerExhausted(e) || isRateLimited(e)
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
 * expired hold lets exactly one caller through as the probe. An operator press
 * (withHoldBypass) always goes through and claims no probe.
 */
export function checkHold(target: string | HoldTarget, now: number = Date.now()): void {
  if (bypassing()) return;
  const keys = keysOf(target);
  // Every key is judged before any claims its probe, so a call one key turns
  // away never holds the other's probe slot.
  for (const key of keys) {
    const h = holds.get(key);
    if (!h?.kind) continue;
    if (now < h.until || now < h.probeUntil) {
      h.calls++;
      throw new HoldError(h.label, h.kind, Math.max(h.until, h.probeUntil), h.reason);
    }
  }
  for (const key of keys) {
    const h = holds.get(key);
    if (h?.kind) h.probeUntil = now + PROBE_TIMEOUT_MS;
  }
}

/** True if `target` would be turned away now. Read-only: claims no probe. */
export function isHeld(target: string | HoldTarget, now: number = Date.now()): boolean {
  return keysOf(target).some((key) => {
    const h = holds.get(key);
    return !!h?.kind && (now < h.until || now < h.probeUntil);
  });
}

export function noteSuccess(target: string | HoldTarget): void {
  for (const key of keysOf(target)) {
    const h = holds.get(key);
    if (!h) continue;
    holds.delete(key);
    if (h.kind) console.log(`[llm-hold] ${h.label} answering again — calls resume (${h.calls} held back)`);
  }
}

/** Record a failed call on an LLM leg: the host or the model is charged with
 *  it by failureScope, and the other only settles any probe it let through. */
export function noteTargetFailure(t: HoldTarget, err: unknown, now: number = Date.now()): HoldKind | null {
  if (!classifyFailure(err)) {
    noteFailure(t.host, t.hostLabel, err, now);
    noteFailure(t.model, t.label, err, now);
    return null;
  }
  if (failureScope(err) === 'host') {
    releaseProbe(t.model);
    return noteFailure(t.host, t.hostLabel, err, now);
  }
  // The model's own failure: a host that answered it is up and took the key.
  if (answered(err)) noteSuccess(t.host);
  else releaseProbe(t.host);
  return noteFailure(t.model, t.label, err, now);
}

function releaseProbe(key: string): void {
  const h = holds.get(key);
  if (h) h.probeUntil = 0;
}

/** Record a failed call; returns the hold it started or extended, if any. */
export function noteFailure(key: string, label: string, err: unknown, now: number = Date.now()): HoldKind | null {
  const kind = classifyFailure(err);
  const prev = holds.get(key);
  if (!kind) {
    if (!prev || isHoldError(err)) return null;
    if (answered(err)) noteSuccess(key);
    else prev.probeUntil = 0;
    return null;
  }
  if (kind === 'failing' && prev?.kind && now < prev.until && !prev.probeUntil && !bypassing()) {
    prev.until = Math.max(prev.until, now + Math.min(retryAfterMs(err) ?? 0, RETRY_AFTER_MAX_MS));
    return prev.kind;
  }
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

// The target sent an HTTP answer, even an error one: it is up and not refusing.
function answered(err: unknown): boolean {
  const e = unwrapSdkError(err as any) as any;
  const status = e?.statusCode ?? e?.status ?? e?.cause?.statusCode ?? e?.cause?.status;
  return typeof status === 'number' && status > 0;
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
