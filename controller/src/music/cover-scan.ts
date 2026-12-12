// The music server's scan state, as /cover/:id needs it to judge a "no art"
// answer (music/cover-policy.ts `missingDuringScan` has the why).
//
// Cheap by construction: it is read only when a miss needs judging, never for
// real art, so a station whose covers all resolve makes no extra request; one
// read answers every miss for SCAN_READ_MAX_AGE_MS, and concurrent misses
// share the one read in flight. It does not take a cover-limiter slot: it is
// not a getCoverArt (the limiter exists because a burst of those makes
// Navidrome answer wrongly), it is at most one request per 5 s, and a cover
// request awaiting it holds no slot, so it can never wait on itself.
//
// A cover request waits at most SCAN_READ_WAIT_MS for it (the Subsonic call's
// own timeout is the server timeout, 30 s by default); past that the miss is
// judged on "unknown", which believes it, as before. The read still lands
// and serves the next miss.

import * as subsonic from './subsonic.js';
import { SCAN_READ_WAIT_MS, scanReadFresh, type CoverScanState } from './cover-policy.js';

let last: { at: number; state: CoverScanState } | null = null;
// Tests shorten the wait to reach a slow read without waiting 2 s.
let readWaitMs = SCAN_READ_WAIT_MS;

export function _setScanReadWaitForTests(ms: number | null): void {
  readWaitMs = ms ?? SCAN_READ_WAIT_MS;
}
let inflight: Promise<CoverScanState> | null = null;
let generation = 0;

function read(): Promise<CoverScanState> {
  const gen = generation;
  inflight ??= subsonic.getScanState()
    .catch(() => null)
    .then((state) => {
      if (gen === generation) {
        last = { at: Date.now(), state };
        inflight = null;
      }
      return state;
    });
  return inflight;
}

export async function coverScanState(): Promise<CoverScanState> {
  if (last && scanReadFresh(last.at, Date.now())) return last.state;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<CoverScanState>((resolve) => {
    timer = setTimeout(() => resolve(null), readWaitMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([read(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Tests only. */
export function _reset(): void {
  generation++;
  last = null;
  inflight = null;
}
