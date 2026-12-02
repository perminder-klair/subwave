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
// short pause, before it is believed; and even then it is cached for minutes,
// never for a day, since it may still be wrong. Real art is stable and keeps
// its long, immutable cache.

export type CoverAnswer = 'image' | 'placeholder' | 'error-document';

/** How long a browser and the in-process cache may keep a missing answer. */
export const MISSING_TTL_MS = 300_000;
/** The pause before asking again about an answer that says "no art". */
export const ASK_AGAIN_DELAY_MS = 250;

export const IMAGE_CACHE_CONTROL = 'public, max-age=86400, immutable';
export const MISSING_CACHE_CONTROL = `public, max-age=${MISSING_TTL_MS / 1000}`;

export function isImageType(contentType: string | null | undefined): boolean {
  return /^image\//i.test(String(contentType ?? ''));
}

/** A Subsonic error answer (JSON or XML, still HTTP 200), not a picture. */
export function isErrorDocument(contentType: string | null | undefined): boolean {
  return /^(application\/(json|xml)|text\/)/i.test(String(contentType ?? ''));
}

/**
 * `matchesPlaceholder`: the bytes equal the server's known no-art placeholder
 * (music/cover-placeholder.ts). Anything else that is not an error document is
 * served as the server sent it, as before.
 */
export function classifyCoverAnswer(contentType: string | null | undefined, matchesPlaceholder: boolean): CoverAnswer {
  if (isErrorDocument(contentType)) return 'error-document';
  return matchesPlaceholder ? 'placeholder' : 'image';
}

export function isMissing(answer: CoverAnswer): boolean {
  return answer !== 'image';
}

/** Ask once more, and only once, when the first answer says "no art". */
export function shouldAskAgain(answer: CoverAnswer, attempt: number): boolean {
  return isMissing(answer) && attempt < 2;
}

export function coverCacheControl(missing: boolean): string {
  return missing ? MISSING_CACHE_CONTROL : IMAGE_CACHE_CONTROL;
}

/** Whether an in-process cache entry may still answer: art always, a miss for MISSING_TTL_MS. */
export function cachedCoverUsable(entry: { missing: boolean; at: number }, now: number): boolean {
  return !entry.missing || now - entry.at < MISSING_TTL_MS;
}
