// Source health, three-state, derived from existing machinery rather than a
// separate probe protocol: a source that cannot be built is `not-configured`
// (missing settings) or `error` (plugin fault); one whose stats() — or, for a
// plugin without stats, genres() — throws is `unreachable` with the real
// error; otherwise `healthy` with live counts.
//
// One answer is neither: a source still reading its library for the first
// time (a plugin indexing a large playlist, a server mid-scan) can take longer
// than the probe waits. When the probe times out and the source's own
// scanStatus() says it is scanning, the result is still `unreachable`, so
// nothing goes live on it, but it carries `reading: true` and the count so
// far, and the admin form waits and asks again instead of reporting a dead
// server.

import type { Stats } from '../sdk/types.js';
import type { HostSource } from './types.js';

export type HealthState = 'healthy' | 'unreachable' | 'not-configured' | 'error';

export interface Health {
  state: HealthState;
  error?: string;
  stats?: Stats;
  ms?: number;
  /** The probe timed out while the source reports a scan: ask again shortly. */
  reading?: boolean;
  /** Tracks the source has read so far, when it says. */
  readCount?: number;
}

const PROBE_TIMEOUT_MS = 10_000;
const SCAN_ASK_TIMEOUT_MS = 2_000;

class ProbeTimeout extends Error {}

export async function probe(source: HostSource, timeoutMs = PROBE_TIMEOUT_MS): Promise<Health> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async (): Promise<Stats | undefined> => {
    if (source.capabilities.stats) return source.stats();
    await source.genres();
    return undefined;
  })();
  try {
    const stats = await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProbeTimeout(`no answer within ${timeoutMs / 1000}s`)), timeoutMs);
      }),
    ]);
    return { state: 'healthy', ...(stats ? { stats } : {}), ms: Date.now() - started };
  } catch (err) {
    // The abandoned work may still reject later; it has been answered for.
    work.catch(() => {});
    const reading = err instanceof ProbeTimeout ? await readingNow(source) : null;
    if (reading) {
      const soFar = reading.count !== undefined ? ` (${reading.count} tracks so far)` : '';
      return {
        state: 'unreachable',
        error: `still reading its library${soFar}`,
        ms: Date.now() - started,
        reading: true,
        ...(reading.count !== undefined ? { readCount: reading.count } : {}),
      };
    }
    return { state: 'unreachable', error: describe(err), ms: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The source's own word that it is scanning, or null: no such op, not scanning, or no quick answer. */
async function readingNow(source: HostSource): Promise<{ count?: number } | null> {
  if (!source.capabilities.scanStatus) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const status = await Promise.race([
      source.scanStatus(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SCAN_ASK_TIMEOUT_MS);
      }),
    ]);
    if (!status?.scanning) return null;
    return typeof status.count === 'number' && status.count >= 0 ? { count: status.count } : {};
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// fetch() failures hide the useful part (ECONNREFUSED, ENOTFOUND) in `cause`.
export function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as Error & { cause?: unknown }).cause;
  const code = cause && typeof cause === 'object' && 'code' in cause ? String((cause as { code: unknown }).code) : '';
  const causeMsg = cause instanceof Error ? cause.message : '';
  if (err.message === 'fetch failed' && (code || causeMsg)) return `could not connect (${code || causeMsg})`;
  return err.message;
}
