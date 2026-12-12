// A cover thumbnail in the admin that failed to show (the <img> errored, or it
// loaded a picture with no pixels) asks for its cover again, a bounded number
// of times, and only then settles on the letter tile.
//
// Why: an <img> that errors is never asked again for the same URL, and the
// Library kept the letter tile for good. Worse, a cover the controller once
// answered with an empty body sat in the browser's cache `immutable` for a
// day, so even a remount got the same broken copy, while the controller was
// already answering that id with its art. A reload is no fix either: rows the
// Tracks tab's "Load more" added are gone after one. So each thumbnail heals
// itself, wherever it is rendered: on a failure it shows the letter, waits
// THUMB_RETRY_DELAYS_MS, and asks for `?r=n` (lib/coverRetry.ts's cache-buster,
// which the controller ignores), a URL the browser has never cached. The
// second wait is longer than the 30 s the controller keeps a "no art" answer
// (music/cover-policy.ts), so that retry reaches the music server again.
//
// Bounded, because a Library page shows 50 or more thumbnails and the
// controller asks the music server for 4 covers at a time (cover-limiter.ts):
// at most THUMB_RETRY_DELAYS_MS.length retries per cover, and at most
// THUMB_RETRY_CONCURRENCY retry loads at once across the page, in the order
// they fell due. A retry the browser never loads (a lazy <img> scrolled out of
// view) gives its slot back after THUMB_RETRY_SLOT_MS.
//
// Nothing here is a request of its own (no HEAD probe per thumbnail): only
// thumbnails that failed load again. A cover answered with the music server's
// placeholder shows that placeholder, as before. A retry that found the art is
// remembered for the page's life, so a remount (paging back, another tab)
// shows it at once instead of failing on the broken cached copy first.
//
// The state lives here and in each thumbnail's hook (hooks/useCoverThumb.ts),
// keyed by cover URL, never in the TanStack Query row caches: the track lists
// hold no cover state, and a heal re-renders only that thumbnail.

import { coverRetryUrl } from './coverRetry';

/** Waits before each retry: one soon for a stuck cached copy, one past the
 *  controller's 30 s miss memory. Their count is the retry budget. */
export const THUMB_RETRY_DELAYS_MS: readonly number[] = [4_000, 45_000];
/** Retry loads at once, page-wide. */
export const THUMB_RETRY_CONCURRENCY = 2;
/** A retry slot held this long without a load or error is given back. */
export const THUMB_RETRY_SLOT_MS = 15_000;
/** Heals remembered for remounts (oldest dropped first). */
const HEALED_MAX = 2000;

/** Whether a loaded <img> holds a real picture. A 0×0 decode is no art. */
export function thumbLoadOk(img: { naturalWidth: number; naturalHeight: number }): boolean {
  return img.naturalWidth > 0 && img.naturalHeight > 0;
}

type Phase = 'shown' | 'waiting' | 'queued' | 'retrying' | 'gave-up';

interface Entry {
  url: string;
  phase: Phase;
  /** The URL the <img> shows; null shows the letter tile. */
  src: string | null;
  /** Retries made so far. */
  retries: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  slotTimer: ReturnType<typeof setTimeout> | null;
  holdsSlot: boolean;
}

export interface ThumbRetryDeps {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (t: ReturnType<typeof setTimeout>) => void;
}

export interface ThumbRetryStore {
  /** Join the thumbnail state for `url`; the returned function leaves it. */
  watch(url: string, onChange: () => void): () => void;
  /** The URL to show for `url`, or null for the letter tile. */
  current(url: string): string | null;
  /** The <img> showing `src` for `url` loaded (`ok`) or failed. Reports for a
   *  src no longer shown are ignored. */
  report(url: string, src: string, ok: boolean): void;
}

export function createThumbRetryStore(deps: ThumbRetryDeps): ThumbRetryStore {
  const entries = new Map<string, Entry>();
  /** url → the retry URL that showed its art. */
  const healed = new Map<string, string>();
  /** url → the last `r` used, so every retry URL is one the browser never cached. */
  const lastR = new Map<string, number>();
  const queue: Entry[] = [];
  let active = 0;

  const notify = (e: Entry) => { for (const l of [...e.listeners]) l(); };

  function remember<V>(map: Map<string, V>, key: string, value: V) {
    map.delete(key);
    map.set(key, value);
    if (map.size > HEALED_MAX) map.delete(map.keys().next().value!);
  }

  function releaseSlot(e: Entry) {
    if (e.slotTimer) deps.clearTimeout(e.slotTimer);
    e.slotTimer = null;
    if (!e.holdsSlot) return;
    e.holdsSlot = false;
    active -= 1;
    pump();
  }

  function pump() {
    while (active < THUMB_RETRY_CONCURRENCY && queue.length > 0) {
      const e = queue.shift()!;
      if (e.phase !== 'queued') continue;
      const r = (lastR.get(e.url) ?? 0) + 1;
      remember(lastR, e.url, r);
      e.retries += 1;
      e.phase = 'retrying';
      e.src = coverRetryUrl(e.url, r);
      e.holdsSlot = true;
      active += 1;
      e.slotTimer = deps.setTimeout(() => { e.slotTimer = null; releaseSlot(e); }, THUMB_RETRY_SLOT_MS);
      notify(e);
    }
  }

  function failed(e: Entry) {
    releaseSlot(e);
    if (healed.get(e.url) === e.src) healed.delete(e.url);
    const wait = THUMB_RETRY_DELAYS_MS[e.retries];
    e.src = null;
    if (wait === undefined) {
      e.phase = 'gave-up';
      notify(e);
      return;
    }
    e.phase = 'waiting';
    e.timer = deps.setTimeout(() => {
      e.timer = null;
      e.phase = 'queued';
      queue.push(e);
      pump();
    }, wait);
    notify(e);
  }

  return {
    watch(url, onChange) {
      let e = entries.get(url);
      if (!e) {
        e = {
          url, phase: 'shown', src: healed.get(url) ?? url, retries: 0,
          listeners: new Set(), timer: null, slotTimer: null, holdsSlot: false,
        };
        entries.set(url, e);
      }
      const entry = e;
      entry.listeners.add(onChange);
      return () => {
        entry.listeners.delete(onChange);
        if (entry.listeners.size > 0) return;
        if (entry.timer) deps.clearTimeout(entry.timer);
        entry.timer = null;
        entry.phase = 'gave-up';
        releaseSlot(entry);
        if (entries.get(url) === entry) entries.delete(url);
      };
    },
    current(url) {
      const e = entries.get(url);
      return e ? e.src : (healed.get(url) ?? url);
    },
    report(url, src, ok) {
      const e = entries.get(url);
      if (!e || e.src !== src || (e.phase !== 'shown' && e.phase !== 'retrying')) return;
      if (!ok) return failed(e);
      if (e.phase === 'retrying') {
        releaseSlot(e);
        e.phase = 'shown';
        remember(healed, url, src);
      }
    },
  };
}

/** The page's one store. */
export const thumbRetry: ThumbRetryStore = createThumbRetryStore({
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: t => clearTimeout(t),
});
