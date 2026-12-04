// What a cover-art answer from the music server means, whether to ask again,
// and how long anyone may keep it. Pure: the route (routes/public.ts
// `/cover/:id`) and the fetcher (music/cover-art.ts) both decide through here.
//
// Why a "missing" verdict is never taken on one answer: under a burst of
// concurrent getCoverArt requests (the admin Library page asks for a whole
// page of thumbnails at once), Navidrome answers some ids that DO have art
// with its no-artwork placeholder, and now and then with a Subsonic error
// document, both as HTTP 200. Measured: 120 concurrent requests gave 33
// non-image answers, 11 of which were a real image when asked again one at a
// time. So a placeholder or an error document is asked once more, after a
// short pause, before it is believed; and even then it is cached for 30
// seconds, never for a day, since it may still be wrong. Real art is stable and
// keeps its long, immutable cache.
//
// A library scan makes "no art" untrustworthy too. While Navidrome scans (its
// file watcher starts a quick scan whenever files move) and for a short while
// after, it answers ids whose album it is re-reading with the placeholder,
// and asking again 250 ms later gets the same. Seen on air: the track playing
// through a 13 s quick scan got the placeholder, and kept the station logo
// for the 5 minutes a miss was then remembered, while Navidrome itself
// already answered the real 23 KB JPEG. So a miss answered during a scan or
// within SCAN_SETTLE_MS of its end is served `no-store` and never kept in the
// in-process cache: the next ask goes to the server again. When the scan state
// is unknown (the call failed, or the server does not report it) the miss is
// believed, as before.
//
// An answer is art only when it looks like a picture: at least MIN_ART_BYTES
// long, and either starting with a known image signature (JPEG, PNG, GIF,
// WebP) or typed image/* in a format we cannot check (AVIF, SVG...). Seen on
// air while covers were being re-embedded and Navidrome quick-scanned the
// files: it answered getCoverArt with an EMPTY body typed
// application/octet-stream, HTTP 200, and since only JSON/XML/text counted as
// an error document, that nothing was served as art for a day, immutable,
// leaving the browser a broken thumbnail until its cache was cleared. Such an
// answer is now a miss like any other: asked once more, then kept 30 s, or
// not at all during a scan. A body with an image signature counts as art
// whatever its type, as it did before.
//
// Why 30 s for a believed miss: long enough that a page of thumbnails, or
// every listener's player at a track change, costs the server one ask per id,
// short enough that a wrong verdict heals within the track. Players that
// see `X-Cover-Missing` ask again after the miss's max-age (web
// lib/coverRetry.ts), so that is also the soonest a healed cover can show.

export type CoverAnswer = 'image' | 'placeholder' | 'error-document' | 'not-image';

/** No real cover is this small: an answer shorter than this is never art. */
export const MIN_ART_BYTES = 64;

/** How long a browser and the in-process cache may keep a missing answer. */
export const MISSING_TTL_MS = 30_000;
/** The pause before asking again about an answer that says "no art". */
export const ASK_AGAIN_DELAY_MS = 250;

export const IMAGE_CACHE_CONTROL = 'public, max-age=86400, immutable';
export const MISSING_CACHE_CONTROL = `public, max-age=${MISSING_TTL_MS / 1000}`;
/** A miss answered during or just after a library scan: nobody keeps it. */
export const DOUBTFUL_MISSING_CACHE_CONTROL = 'no-store';
/** Set to `1` on every "no art" answer, whatever picture is served for it. */
export const COVER_MISSING_HEADER = 'X-Cover-Missing';

/** A "no art" answer this soon after a scan ended is not believed. */
export const SCAN_SETTLE_MS = 60_000;
/** One scan-state read answers every miss judged within this long. */
export const SCAN_READ_MAX_AGE_MS = 5_000;
/** How long a cover request waits for a scan-state read before believing the miss. */
export const SCAN_READ_WAIT_MS = 2_000;

/**
 * The music server's scan state (subsonic.getScanState): `lastScan` is when
 * its last scan ended, null when it does not say (Gonic, plain Subsonic, the
 * router's sources). null as a whole = unknown.
 */
export type CoverScanState = { scanning: boolean; lastScan: string | null } | null;

export function isImageType(contentType: string | null | undefined): boolean {
  return /^image\//i.test(String(contentType ?? ''));
}

/** A Subsonic error answer (JSON or XML, still HTTP 200), not a picture. */
export function isErrorDocument(contentType: string | null | undefined): boolean {
  return /^(application\/(json|xml)|text\/)/i.test(String(contentType ?? ''));
}

/** The image format `body` starts with, from its signature, or null. */
export function sniffImage(body: Uint8Array): 'jpeg' | 'png' | 'gif' | 'webp' | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => body[i + k] === b);
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'gif'; // GIF8
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp'; // RIFF....WEBP
  return null;
}

/** image/* formats sniffImage can check: one of these without its signature is not a picture. */
const CHECKABLE_IMAGE_TYPE = /^image\/(jpe?g|pjpeg|png|gif|webp)\s*(;|$)/i;

/**
 * Whether an answer's bytes are a picture: MIN_ART_BYTES or more, and a known
 * image signature, or else an image/* type whose format has no signature
 * here to check. Empty, tiny, and non-image bodies are not.
 */
export function looksLikeArt(contentType: string | null | undefined, body: Uint8Array): boolean {
  if (body.length < MIN_ART_BYTES) return false;
  if (sniffImage(body)) return true;
  const type = String(contentType ?? '');
  return isImageType(type) && !CHECKABLE_IMAGE_TYPE.test(type);
}

/**
 * `matchesPlaceholder`: the bytes equal the server's known no-art placeholder
 * (music/cover-placeholder.ts). An answer that is neither an error document
 * nor the placeholder is art only when its bytes look like a picture
 * (`looksLikeArt`); otherwise it is `not-image`, a miss.
 */
export function classifyCoverAnswer(
  contentType: string | null | undefined, body: Uint8Array, matchesPlaceholder: boolean,
): CoverAnswer {
  if (isErrorDocument(contentType)) return 'error-document';
  if (matchesPlaceholder) return 'placeholder';
  return looksLikeArt(contentType, body) ? 'image' : 'not-image';
}

export function isMissing(answer: CoverAnswer): boolean {
  return answer !== 'image';
}

/** Ask once more, and only once, when the first answer says "no art". */
export function shouldAskAgain(answer: CoverAnswer, attempt: number): boolean {
  return isMissing(answer) && attempt < 2;
}

/**
 * Whether a "no art" answer may be wrong because of a library scan: the server
 * is scanning, or its last scan ended (by its clock, so either side of ours)
 * less than SCAN_SETTLE_MS ago. Unknown state fails open: the miss is believed.
 */
export function missingDuringScan(scan: CoverScanState, now: number): boolean {
  if (!scan) return false;
  if (scan.scanning) return true;
  const ended = scan.lastScan ? Date.parse(scan.lastScan) : NaN;
  return Number.isFinite(ended) && Math.abs(now - ended) < SCAN_SETTLE_MS;
}

/** Whether a scan-state read taken at `readAt` may still answer at `now`. */
export function scanReadFresh(readAt: number, now: number): boolean {
  return now - readAt >= 0 && now - readAt < SCAN_READ_MAX_AGE_MS;
}

export function coverCacheControl(missing: boolean, doubtful = false): string {
  if (!missing) return IMAGE_CACHE_CONTROL;
  return doubtful ? DOUBTFUL_MISSING_CACHE_CONTROL : MISSING_CACHE_CONTROL;
}

/** Whether the in-process cache may keep an answer at all: never a doubted miss. */
export function coverCacheable(entry: { missing: boolean; doubtful: boolean }): boolean {
  return !(entry.missing && entry.doubtful);
}

/** Whether an in-process cache entry may still answer: art always, a miss for MISSING_TTL_MS. */
export function cachedCoverUsable(entry: { missing: boolean; at: number }, now: number): boolean {
  return !entry.missing || now - entry.at < MISSING_TTL_MS;
}
