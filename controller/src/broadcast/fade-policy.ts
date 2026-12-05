// Fade out now (S7, perminder-klair/subwave-pro#54): the operator ends the track
// on air with a fade instead of skip's hard cut. Every decision is here; the
// route asks, the queue keeps the fade's state, radio.liq runs it (`fade_out`,
// the FADE OUT NOW block).
//
// How long. The station's own crossfade, the length it already uses to end a
// track into the next one, so a fade by hand sounds like the station's own
// seams. Clamped to 3–15 s: a station with a 0 or 1 s crossfade would cut,
// which is what skip is for, and its 30 s ceiling is longer than anyone
// pressing "fade" means to wait. No setting of its own: one more dial for a
// length the station already chose.
//
// What follows. The mixer ramps the music to silence, then skips the track, so
// the next queued track (else the fallback) starts as the fade ends. Not a
// cross-in: the next track's own seam stamps were sized for the end of this
// track, which no longer happens where they were measured.
//
// Too late. A fade must end before the track's own crossfade into the next one
// starts, or the next track's start (on_meta) cancels the ramp half-way and
// the tail jumps back up. So a track with less left than the fade plus its
// crossfade plus a second is refused as `ending`: it is about to end anyway.
// The remaining time is the queue's own estimate; unknown means no refusal.

export const FADE_MIN_SEC = 3;
export const FADE_MAX_SEC = 15;
const FADE_MARGIN_SEC = 1;

/** The fade's length for a station crossfade, in whole tenths of a second. */
export function fadeSecFor(crossfadeSec: unknown): number {
  const c = Number(crossfadeSec);
  const raw = Number.isFinite(c) ? c : FADE_MIN_SEC;
  return Math.round(Math.min(FADE_MAX_SEC, Math.max(FADE_MIN_SEC, raw)) * 10) / 10;
}

/** Is it too late to fade this track? `remainingSec` null (unknown) is never
 *  too late; `crossSec` is the track's own end-of-track crossfade. */
export function fadeTooLate(input: { remainingSec: number | null; fadeSec: number; crossSec: number }): boolean {
  if (input.remainingSec == null || !Number.isFinite(input.remainingSec)) return false;
  const cross = Number.isFinite(input.crossSec) && input.crossSec > 0 ? input.crossSec : 0;
  return input.remainingSec <= input.fadeSec + cross + FADE_MARGIN_SEC;
}

/** While a fade runs, what the queue remembers of it. */
export interface FadeState {
  trackId: string | null;
  title: string | null;
  artist: string | null;
  /** Epoch ms the mixer started the ramp (the controller's clock at the
   *  answer; the mixer is at the live edge). */
  startedAt: number;
  durationSec: number;
}

/** Is a fade still running at `nowMs`? A little slack past its end covers the
 *  mixer's skip and the watcher's 1.5 s tick that sees the next track. */
export function fadeRunning(fade: FadeState | null, nowMs: number): boolean {
  return !!fade && nowMs < fade.startedAt + (fade.durationSec + 5) * 1000;
}
