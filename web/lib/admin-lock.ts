// The controller's brute-force lock as the console reads it. requireAdmin answers
// it with a 429 that refuses the right password too (controller/src/middleware/
// auth.ts). Every other 429 on an admin route is that route's own business, so
// `code` is what identifies this one.
const LOCK_CODE = 'admin_locked';
// The controller's own window. Only for a lock whose end nothing states: a proxy
// that drops Retry-After, or the guess that locks (its 401 carries no time).
export const LOCK_WINDOW_MS = 15 * 60_000;
// On a refused guess, and only once three or fewer are left (ATTEMPTS_WARN_AT).
const ATTEMPTS_HEADER = 'X-Admin-Attempts-Remaining';

/** When the lock on this response lifts, or null if it isn't the lock. */
export async function adminLockedUntil(response: Response, now = Date.now()): Promise<number | null> {
  if (response.status !== 429) return null;
  const body = await response.clone().json().catch(() => null) as { code?: unknown } | null;
  if (body?.code !== LOCK_CODE) return null;
  const seconds = Number(response.headers.get('Retry-After'));
  return now + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : LOCK_WINDOW_MS);
}

/** Wrong guesses left before the lock, 0 when this one locked it, or null when
 *  the controller didn't say (more than three left, or no lock to warn of). */
export function attemptsLeft(response: Response): number | null {
  const raw = response.headers.get(ATTEMPTS_HEADER);
  return raw && /^\d+$/.test(raw) ? Number(raw) : null;
}

/** What a refused password reads as, with a warning once the lock is near. */
export function wrongPasswordCopy(left: number | null): string {
  if (left == null) return 'Wrong username or password.';
  return `Wrong username or password. ${left}\u00a0${left === 1 ? 'try' : 'tries'} left before a ${LOCK_WINDOW_MS / 60_000}-minute lockout.`;
}

/** Time left on the lock, rounded up: it never reads as over before it is. */
export function lockRemaining(lockedUntil: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.ceil((lockedUntil - now) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)} min`;
}
