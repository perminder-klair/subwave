// An admin cover thumbnail that heals itself: the URL its <img> shows (null
// for the letter tile) and the handlers that report a failed or empty load.
// lib/thumbRetry.ts has the why and the bounds. Every admin surface that shows
// a track cover renders it through this hook, so they share one retry budget
// per cover and one page-wide limit on retry loads.

import { useCallback, useSyncExternalStore } from 'react';
import type { SyntheticEvent } from 'react';
import { thumbLoadOk, thumbRetry } from '@/lib/thumbRetry';

const noop = () => {};

export interface CoverThumb {
  /** Show an <img> with this src (key it by src), or the letter tile when null. */
  src: string | null;
  onLoad: (e: SyntheticEvent<HTMLImageElement>) => void;
  onError: () => void;
}

/** `url` is the plain cover URL (`…/cover/<id>`), or null when there is none. */
export function useCoverThumb(url: string | null): CoverThumb {
  const subscribe = useCallback(
    (onChange: () => void) => (url ? thumbRetry.watch(url, onChange) : noop),
    [url],
  );
  const src = useSyncExternalStore(
    subscribe,
    () => (url ? thumbRetry.current(url) : null),
    () => url,
  );
  const onLoad = useCallback((e: SyntheticEvent<HTMLImageElement>) => {
    if (url && src) thumbRetry.report(url, src, thumbLoadOk(e.currentTarget));
  }, [url, src]);
  const onError = useCallback(() => {
    if (url && src) thumbRetry.report(url, src, false);
  }, [url, src]);
  return { src, onLoad, onError };
}
