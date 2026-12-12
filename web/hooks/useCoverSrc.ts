// The cover URL to show for a track: `client.coverUrl(id)`, or, once a
// missing cover has been asked for again and found, the retry URL that holds
// the art (lib/coverRetry.ts has the why). Every player surface that shows a
// cover takes its URL from here, so they share one probe per cover.

import { useCallback, useSyncExternalStore } from 'react';
import { useStationClient } from '@/lib/stationClient';
import { coverRetry } from '@/lib/coverRetry';

const noop = () => {};

/** null when there is no id (jingles, idents, off air). */
export function useCoverSrc(subsonicId: string | null | undefined): string | null {
  const client = useStationClient();
  const url = subsonicId ? client.coverUrl(subsonicId) : null;
  const subscribe = useCallback(
    (onChange: () => void) => (url ? coverRetry.watch(url, onChange) : noop),
    [url],
  );
  return useSyncExternalStore(
    subscribe,
    () => (url ? coverRetry.current(url) : null),
    () => url,
  );
}
