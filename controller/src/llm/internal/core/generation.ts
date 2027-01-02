// Provider generation lifecycle. Counts are client observations in this
// process, never provider queue depth or a promise of remote slot release.
//
// A streamed generation (djChat only) is one row from the request to its last
// chunk. Its deadline is the same setting, counted from the last chunk instead
// of the start: a slow local model writing a long answer is not hung.
import { randomUUID } from 'node:crypto';
import { shouldFailoverRefusal } from './retry-policy.js';
import { wrapLanguageModel, type LanguageModel } from 'ai';
import { isModelUnavailable, isQuotaOrAuthError, retryAfterMs, MAX_RETRY_AFTER_MS } from './pure.js';

export interface GenerationMetadata {
  kind: string;
  leg: 'primary' | 'fallback';
  provider: string;
  modelLabel: string;
  targetId: string;
  timeoutMs: number;
}
interface ActiveGeneration extends GenerationMetadata {
  requestId: string;
  startedAt: string;
  startedMono: number;
  /** The last sign of life: the start, or a stream's latest chunk. */
  heardMono: number;
}
interface TimeoutEvidence {
  requestId: string;
  at: string;
  mono: number;
  timeoutMs: number;
}
interface TargetEvidence {
  provider: string;
  timeout?: TimeoutEvidence;
}

export class ProviderRequestTimeoutError extends Error {
  readonly code = 'PROVIDER_REQUEST_TIMEOUT';
  constructor(readonly requestId: string, readonly metadata: GenerationMetadata) {
    super(`Provider generation exceeded ${metadata.timeoutMs}ms (${metadata.provider}, ${metadata.leg}, ${requestId})`);
    this.name = 'ProviderRequestTimeoutError';
  }
}
export class GenerationCancelledError extends Error {
  readonly code = 'GENERATION_CANCELLED';
  constructor(reason: unknown) {
    super('Generation cancelled by caller', { cause: reason });
    this.name = 'GenerationCancelledError';
  }
}
function cancellationError(signal: AbortSignal): Error {
  // Agent budgets remain a distinct control error, not a provider failure.
  if (signal.reason instanceof Error && signal.reason.name === 'AgentDeadlineError') return signal.reason;
  return new GenerationCancelledError(signal.reason);
}
export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancellationError(signal);
}

const TIMEOUT_RETENTION_MS = 300_000;
const MAX_RETAINED_TARGETS = 128;

// Injecting time is solely a test seam. Production always uses monotonic age.
export function createGenerationLifecycle(now = () => performance.now(), wallNow = () => Date.now()) {
  const active = new Map<string, ActiveGeneration>();
  const evidence = new Map<string, TargetEvidence>();
  function retain(targetId: string, value: TargetEvidence) {
    evidence.delete(targetId);
    evidence.set(targetId, value);
    while (evidence.size > MAX_RETAINED_TARGETS) evidence.delete(evidence.keys().next().value!);
  }
  function snapshot() {
    const mono = now();
    for (const [id, value] of evidence) {
      if (!value.timeout || mono - value.timeout.mono >= TIMEOUT_RETENTION_MS) evidence.delete(id);
    }
    const requests = [...active.values()].map(({ startedMono, heardMono, ...row }) => ({
      ...row,
      ageMs: Math.max(0, mono - startedMono),
      // What the deadline counts, so what stale is judged by.
      quietMs: Math.max(0, mono - heardMono),
      staleAfterMs: Math.floor(0.8 * row.timeoutMs),
    }));
    const targets = [...new Set([...requests.map((r) => r.targetId), ...evidence.keys()])].map((targetId) => {
      const rows = requests.filter((r) => r.targetId === targetId);
      const oldest = rows.reduce<typeof rows[number] | undefined>((a, b) => !a || b.ageMs > a.ageMs ? b : a, undefined);
      const timeout = evidence.get(targetId)?.timeout;
      return {
        targetId,
        provider: oldest?.provider ?? evidence.get(targetId)!.provider,
        inFlightCount: rows.length,
        oldestInFlightAgeMs: oldest?.ageMs ?? null,
        oldestStartedAt: oldest?.startedAt ?? null,
        requestTimeoutMs: oldest?.timeoutMs ?? timeout?.timeoutMs ?? null,
        staleAfterMs: oldest?.staleAfterMs ?? (timeout ? Math.floor(0.8 * timeout.timeoutMs) : null),
        status: rows.some((r) => r.quietMs >= r.staleAfterMs) || timeout ? 'fail' : rows.length ? 'ok' : 'idle',
        recentTimeout: timeout ? { requestId: timeout.requestId, at: timeout.at, timeoutMs: timeout.timeoutMs } : null,
      };
    });
    return {
      scope: 'process-local client-observed generations (not provider queue depth)',
      status: targets.some((t) => t.status === 'fail') ? 'fail' : requests.length ? 'ok' : 'idle',
      inFlightCount: requests.length,
      oldestInFlightAgeMs: requests.length ? Math.max(...requests.map((r) => r.ageMs)) : null,
      targets,
      requests,
    };
  }
  // Told when a generation starts or ends (core/on-air-priority.ts).
  const watchers = new Set<() => void>();
  function changed() {
    for (const watcher of [...watchers]) {
      try { watcher(); } catch { /* a watcher must never fail a generation */ }
    }
  }
  function watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  }
  function activeRows(): Array<Pick<ActiveGeneration, 'kind' | 'targetId'>> {
    return [...active.values()].map(({ kind, targetId }) => ({ kind, targetId }));
  }
  // One provider request: its row, its deadline and its cancellation.
  function open(metadata: GenerationMetadata, parent: AbortSignal | undefined) {
    const mono = now();
    const row: ActiveGeneration = { ...metadata, requestId: randomUUID(), startedAt: new Date(wallNow()).toISOString(), startedMono: mono, heardMono: mono };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let abandoned = false;
    active.set(row.requestId, row);
    let abandon: (error: Error) => void = () => {};
    const arm = () => {
      clearTimeout(timer);
      row.heardMono = now();
      timer = setTimeout(() => {
        if (abandoned) return;
        const error = new ProviderRequestTimeoutError(row.requestId, metadata);
        retain(row.targetId, { provider: row.provider, timeout: { requestId: row.requestId, at: new Date(wallNow()).toISOString(), mono: now(), timeoutMs: row.timeoutMs } });
        console.warn('[llm] provider-request-timeout', { requestId: row.requestId, ...metadata, remoteSlotReleaseGuaranteed: false });
        abandon(error);
      }, metadata.timeoutMs);
    };
    const stop = new Promise<never>((_, reject) => {
      abandon = (error: Error) => {
        if (abandoned) return;
        abandoned = true;
        // Publish the winning error before transports synchronously react.
        reject(error);
        controller.abort(error);
      };
      onAbort = () => abandon(cancellationError(parent!));
      parent?.addEventListener('abort', onAbort, { once: true });
      arm();
    });
    changed();
    return {
      signal: controller.signal,
      stop,
      arm,
      answered() {
        const lastTimeout = evidence.get(row.targetId)?.timeout;
        if (!lastTimeout || row.startedMono >= lastTimeout.mono) evidence.delete(row.targetId);
      },
      close() {
        clearTimeout(timer);
        if (onAbort) parent?.removeEventListener('abort', onAbort);
        if (active.delete(row.requestId)) changed();
      },
    };
  }
  function guard(model: LanguageModel, metadata: GenerationMetadata) {
    if (typeof model === 'string') throw new Error('Generation guard requires a resolved model');
    return wrapLanguageModel({
      model,
      middleware: {
        specificationVersion: 'v4',
        wrapGenerate: async ({ model: adapter, params }) => {
          const parent = params.abortSignal;
          throwIfCancelled(parent);
          const request = open(metadata, parent);
          try {
            // Race covers body consumption as well as headers. Late adapter
            // results/rejections are consumed, never returned to the SDK/tool loop.
            const result = await Promise.race([request.stop, Promise.resolve().then(() => {
              throwIfCancelled(parent);
              return adapter.doGenerate({ ...params, abortSignal: request.signal });
            })]);
            request.answered();
            return result;
          } catch (err) {
            throw withPermanentNotRetryable(err);
          } finally {
            request.close();
          }
        },
        wrapStream: async ({ model: adapter, params }) => {
          const parent = params.abortSignal;
          throwIfCancelled(parent);
          const request = open(metadata, parent);
          // Nothing awaits `stop` between two reads; the next read still sees it.
          request.stop.catch(() => {});
          try {
            const result = await Promise.race([request.stop, Promise.resolve().then(() => {
              throwIfCancelled(parent);
              return adapter.doStream({ ...params, abortSignal: request.signal });
            })]);
            const reader = result.stream.getReader();
            const stream: typeof result.stream = new ReadableStream({
              async pull(out) {
                try {
                  const { done, value } = await Promise.race([request.stop, reader.read()]);
                  if (done) {
                    request.answered();
                    request.close();
                    out.close();
                    return;
                  }
                  request.arm();
                  out.enqueue(value);
                } catch (err) {
                  request.close();
                  reader.cancel(err).catch(() => {});
                  out.error(withPermanentNotRetryable(err));
                }
              },
              cancel(reason) {
                request.close();
                return reader.cancel(reason);
              },
            });
            return { ...result, stream };
          } catch (err) {
            request.close();
            throw withPermanentNotRetryable(err);
          }
        },
      },
    });
  }
  return { guard, snapshot, watch, activeRows };
}
// The AI SDK retries any APICallError it marks retryable — by status, so a 429
// or 5xx — before withTransientRetry or withFailover ever see it. A retired
// model or a rejected key behind such a status (a proxy relaying it under a
// 429) then cost three SDK attempts and their backoff on every call, about
// 12s, before failover tried the backup. Clearing the flag here, where every
// failover leg's model is wrapped, lets the one classifier the controller
// already trusts decide; transient errors keep the SDK's retries unchanged.
// A refusal skips SDK retries only in an unpinned primary attempt with a
// usable backup, sharing withTransientRetry's scope. Other attempts retain
// their existing retries.
// A Retry-After longer than MAX_RETRY_AFTER_MS is cleared too: the SDK sleeps
// on any header up to 60 s (the DJ Brain sends 30 s on a 503 and the month
// reset on a cap), which withTransientRetry already refuses to wait for. The
// error then reaches withFailover and the cross-call hold (hold.ts) at once.
export function withPermanentNotRetryable(err: unknown): unknown {
  const e = err as { isRetryable?: unknown } | null;
  const longWait = (retryAfterMs(e as any) ?? 0) > MAX_RETRY_AFTER_MS;
  if (e && typeof e === 'object' && e.isRetryable === true && (longWait || isModelUnavailable(e as any) || isQuotaOrAuthError(e as any) || shouldFailoverRefusal(e as any))) {
    try { e.isRetryable = false; } catch { /* a frozen error keeps its retries */ }
  }
  return err;
}

const lifecycle = createGenerationLifecycle();
export const guardGenerationModel = lifecycle.guard;
export const generationHealthSnapshot = lifecycle.snapshot;
export const watchGenerations = lifecycle.watch;
export const activeGenerations = lifecycle.activeRows;
