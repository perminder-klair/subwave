// Fetch one cover from the music server and say whether it is real art,
// asking once more when the first answer says "no art" (music/cover-policy.ts
// has the why; an empty or non-image body is a miss too, never art). Every
// request waits its turn in music/cover-limiter.ts; the judging (which may
// learn the placeholder fingerprint, itself a limited request) happens after
// the slot is released, so it can never wait on itself. When the second ask
// fails (a timeout, a non-2xx, no slot in time), the first answer stands: it
// was a miss, and it is served as one rather than a 502. A miss that survives
// the second ask is then checked against the server's scan state
// (music/cover-scan.ts): one answered during or just after a scan is
// `doubtful`, served but never kept.

import * as subsonic from './subsonic.js';
import { fetchWithTimeout } from '../util/fetch-timeout.js';
import { recordHttpAttempt } from './subsonic-log.js';
import { coverLimiter } from './cover-limiter.js';
import { isPlaceholder } from './cover-placeholder.js';
import { coverScanState } from './cover-scan.js';
import {
  ASK_AGAIN_DELAY_MS, classifyCoverAnswer, isImageType, isMissing, missingDuringScan, shouldAskAgain,
  type CoverAnswer,
} from './cover-policy.js';

/** The music server answered with a non-2xx status. */
export class CoverHttpError extends Error {
  constructor(readonly status: number) {
    super(`getCoverArt answered HTTP ${status}`);
    this.name = 'CoverHttpError';
  }
}

export interface FetchedCover {
  buf: Buffer;
  contentType: string;
  answer: CoverAnswer;
  missing: boolean;
  /** A miss answered during or just after a library scan: not to be kept. */
  doubtful: boolean;
}

function askOnce(id: string, size: number): Promise<{ buf: Buffer; contentType: string }> {
  return coverLimiter.run(async () => {
    recordHttpAttempt('getCoverArt', 'cover');
    // Over the body too: this holds one of the limiter's few slots, and four
    // replies stalled after their headers would stop every other cover.
    const r = await fetchWithTimeout(subsonic.getCoverArtUrl(id, size), { timeoutMs: 5000, bodyDeadline: true });
    if (!r.ok) throw new CoverHttpError(r.status);
    return {
      buf: Buffer.from(await r.arrayBuffer()),
      contentType: r.headers.get('content-type') || 'image/jpeg',
    };
  });
}

/**
 * Throws `QueueTimeoutError` (util/fifo-limiter.ts) when no slot freed up in
 * time, `CoverHttpError` on a non-2xx answer, or the fetch's own error: all
 * of them only for the first ask. A failed second ask returns the first miss.
 */
export async function fetchCover(id: string, size: number): Promise<FetchedCover> {
  let first: { buf: Buffer; contentType: string; answer: CoverAnswer } | null = null;
  for (let attempt = 1; ; attempt++) {
    let got: { buf: Buffer; contentType: string };
    try {
      got = await askOnce(id, size);
    } catch (err) {
      // Only the first ask's failure is the request's: a failed second ask
      // leaves the first answer, a miss, to decide.
      if (!first) throw err;
      return settle(first);
    }
    const placeholder = isImageType(got.contentType) && await isPlaceholder(got.buf, size);
    const answer = classifyCoverAnswer(got.contentType, got.buf, placeholder);
    if (!shouldAskAgain(answer, attempt)) return settle({ ...got, answer });
    first = { ...got, answer };
    await new Promise(resolve => setTimeout(resolve, ASK_AGAIN_DELAY_MS));
  }
}

async function settle(
  got: { buf: Buffer; contentType: string; answer: CoverAnswer },
): Promise<FetchedCover> {
  const missing = isMissing(got.answer);
  const doubtful = missing && missingDuringScan(await coverScanState(), Date.now());
  return { ...got, missing, doubtful };
}
