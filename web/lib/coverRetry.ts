// A cover that came back as "no art" is asked for again while it is on screen,
// so a wrong miss heals within the track instead of showing a stand-in for its
// whole length.
//
// Why: the controller's `/cover/:id` answers missing art with the music
// server's placeholder (or the station logo) and `X-Cover-Missing: 1`, and a
// miss can be wrong: Navidrome answers "no art" for an album it is re-reading
// during a library scan, which its file watcher starts whenever files move.
// The controller no longer keeps such a miss (`no-store` during and just after
// a scan, 30 s otherwise), but an <img> never asks again for a URL it already
// shows, and it cannot read response headers. So one probe per cover URL reads
// the header with `fetch` (HEAD: no picture bytes, and the controller shares
// one fetch per id with the <img>'s own request), and on a miss asks again
// after COVER_RETRY_DELAYS_MS, never sooner than the miss's own max-age, with a
// `?r=n` cache-buster the controller ignores. Only once a retry returns art does
// the URL handed to the page change, so the picture swaps once, from stand-in
// to art, and never flickers through further misses.
//
// One store for every surface (now-playing art, Media Session artwork, the
// up-next sleeve, cover colours): they share a probe and its retries per URL,
// through `hooks/useCoverSrc.ts`. A URL nobody shows any more stops retrying.
// The native app reads the same header from the same route.

export const COVER_MISSING_HEADER = 'x-cover-missing';
/** Waits before each retry; a track is 3–7 minutes, so the third ends ~3 min in. */
export const COVER_RETRY_DELAYS_MS: readonly number[] = [15_000, 45_000, 120_000];

/** Whether an answer stood in for missing art, or failed outright (a 503 from
 *  the controller's queue deadline, a 502): both are worth asking again. */
export function coverNeedsRetry(res: { ok: boolean; headers: { get(name: string): string | null } }): boolean {
  return !res.ok || res.headers.get(COVER_MISSING_HEADER) === '1';
}

/** `max-age` of a Cache-Control value in ms; 0 when absent or `no-store`. */
export function maxAgeMs(cacheControl: string | null | undefined): number {
  const m = /(?:^|,)\s*max-age=(\d+)/i.exec(String(cacheControl ?? ''));
  return m ? Number(m[1]) * 1000 : 0;
}

/** The wait before retry number `attempt` (1-based), or null once they are spent.
 *  Never sooner than the miss may be cached, or the retry would get it back. */
export function retryDelayMs(attempt: number, cacheControl: string | null | undefined): number | null {
  const base = COVER_RETRY_DELAYS_MS[attempt - 1];
  if (base === undefined) return null;
  return Math.max(base, maxAgeMs(cacheControl));
}

/** The cover URL for retry `attempt`; attempt 0 is the URL itself. */
export function coverRetryUrl(url: string, attempt: number): string {
  if (attempt <= 0) return url;
  return `${url}${url.includes('?') ? '&' : '?'}r=${attempt}`;
}

interface Entry {
  src: string;
  attempt: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

export interface CoverRetryDeps {
  fetch: (url: string, init: { method: 'HEAD' }) => Promise<{ ok: boolean; headers: { get(name: string): string | null } }>;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (t: ReturnType<typeof setTimeout>) => void;
}

export interface CoverRetryStore {
  /** Start (or join) the probe for `url`; the returned function leaves it. */
  watch(url: string, onChange: () => void): () => void;
  /** The URL to show for `url`: itself, or the retry that found the art. */
  current(url: string): string;
}

export function createCoverRetryStore(deps: CoverRetryDeps): CoverRetryStore {
  const entries = new Map<string, Entry>();

  async function probe(url: string, e: Entry): Promise<void> {
    const asked = coverRetryUrl(url, e.attempt);
    let retry = true;
    let cacheControl: string | null = null;
    try {
      const res = await deps.fetch(asked, { method: 'HEAD' });
      retry = coverNeedsRetry(res);
      cacheControl = res.headers.get('cache-control');
    } catch {
      // Offline or refused: the same as a miss, within the same budget.
    }
    if (e.closed) return;
    if (!retry) {
      if (e.src !== asked) {
        e.src = asked;
        for (const l of e.listeners) l();
      }
      return;
    }
    const wait = retryDelayMs(e.attempt + 1, cacheControl);
    if (wait === null) return;
    e.timer = deps.setTimeout(() => {
      e.timer = null;
      e.attempt += 1;
      void probe(url, e);
    }, wait);
  }

  return {
    watch(url, onChange) {
      let e = entries.get(url);
      if (!e) {
        e = { src: url, attempt: 0, listeners: new Set(), timer: null, closed: false };
        entries.set(url, e);
        void probe(url, e);
      }
      const entry = e;
      entry.listeners.add(onChange);
      return () => {
        entry.listeners.delete(onChange);
        if (entry.listeners.size > 0) return;
        entry.closed = true;
        if (entry.timer) deps.clearTimeout(entry.timer);
        if (entries.get(url) === entry) entries.delete(url);
      };
    },
    current(url) {
      return entries.get(url)?.src ?? url;
    },
  };
}

/** The page's one store (browser only; the server render shows the plain URL). */
export const coverRetry: CoverRetryStore = createCoverRetryStore({
  fetch: (url, init) => fetch(url, init),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: t => clearTimeout(t),
});
