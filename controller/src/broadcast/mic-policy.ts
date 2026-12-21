// The live mic's rules (S20), apart from the socket and the mixer that carry
// them (routes/mic.ts, queue.ts armMicHold/endMicHold): when the station
// closes a DJ's mic by itself, and what the mixer's answers to undoing a hold
// mean. Pure, so scripts/mic-policy.test.ts drives each rule directly.
//
// A detector here fires at once, it never waits to be sure (CLAUDE.md,
// Timing): a stalled mic is dead air under a held programme.

export type MicCloseReason = 'closed' | 'limit' | 'audio-stopped' | 'no-audio' | 'disconnected' | 'mixer' | 'expired' | 'off';

export interface MicTiming {
  /** How often an armed or open mic is checked, and the mixer polled. */
  pollMs: number;
  /** Audio that stops for this long closes the mic. The spike (getsubwave/
   *  desktop#25) closed a stalled mic in 306 ms at 300, and a Cloudflare round
   *  trip never came near it. So the console must send each Ogg page as it is
   *  made, a page or two of 20 ms Opus packets, never a second's worth. */
  stallMs: number;
  /** An open mic that never sends audio closes after this. */
  firstAudioMs: number;
  /** A mic armed this long without its change coming is withdrawn. */
  armedMaxMs: number;
  /** The socket is pinged this often while a mic is armed or open. */
  pingMs: number;
  /** A console that answers no ping for this long is gone: its network died
   *  without a close, which would otherwise leave a mic armed, and the host
   *  silent, until `armedMaxMs`. */
  pongDeadlineMs: number;
}

export const MIC_TIMING: Readonly<MicTiming> = {
  pollMs: 250,
  stallMs: 300,
  firstAudioMs: 5_000,
  armedMaxMs: 30 * 60_000,
  pingMs: 5_000,
  pongDeadlineMs: 15_000,
};

export interface MicWatch {
  phase: 'armed' | 'open';
  armedAt: number;
  openedAt: number | null;
  /** The relay into the mixer's harbor has been accepted. */
  harborReady: boolean;
  lastAudioAt: number;
  lastPongAt: number;
  /** A talk-over's limit, in ms from opening. A break between tracks has
   *  none here: its hold is as long as its limit, so the mixer ends it. */
  overLimitMs?: number;
}

/** Whether the station closes this mic now, before it asks the mixer anything. */
export function micCloseDue(w: MicWatch, now: number, t: MicTiming = MIC_TIMING): MicCloseReason | null {
  if (now - w.lastPongAt > t.pongDeadlineMs) return 'disconnected';
  if (w.phase === 'open') {
    if (w.overLimitMs !== undefined && w.openedAt !== null && now - w.openedAt >= w.overLimitMs) return 'limit';
    if (!w.harborReady && now - (w.openedAt ?? now) > t.firstAudioMs) return 'no-audio';
    if (w.harborReady && now - w.lastAudioAt > t.stallMs) return 'audio-stopped';
    return null;
  }
  return now - w.armedAt > t.armedMaxMs ? 'expired' : null;
}

/** What the mixer's `mic_status` means for this hold: it reached air (open
 *  the mic), or it left the air with no close from here (it ran to its
 *  limit), or nothing changed. */
export function micHoldTurn(
  phase: 'armed' | 'open',
  status: { holdOnAir: boolean; holdId: string },
  holdId: string,
): 'open' | 'limit' | null {
  const ours = status.holdOnAir && status.holdId === holdId;
  if (phase === 'armed' && ours) return 'open';
  if (phase === 'open' && !ours) return 'limit';
  return null;
}

/** radio.liq's answer to `mic_hold_cancel <id>`:
 *   OK        taken out of dj_queue;
 *   DEFERRED  not in dj_queue's visible list: its next.txt write not yet
 *             polled (the handoff returns before the mixer takes it), or
 *             already the next source. It is skipped as it reaches air (a
 *             short gap, never a limit of silence);
 *   ON_AIR    it is on air, so `mic_hold_end` ends it;
 *   anything else (NOT_FOUND, no answer, a mixer without the command): it may
 *   still be on air, so `mic_hold_end` is asked too, which touches only it. */
export function afterHoldCancel(answer: string): 'cancelled' | 'deferred' | 'end' {
  if (answer === 'OK') return 'cancelled';
  if (answer === 'DEFERRED') return 'deferred';
  return 'end';
}

/** A hold file the controller wrote (`mic-hold/<16 hex>.wav`): the only names
 *  a sweep of that folder may delete. */
export const MIC_HOLD_FILE = /^([0-9a-f]{16})\.wav$/;

/** A hold file this old is past any change it could wait for: a deferred
 *  cancel keeps its file for the mixer, and this sweeps it after. */
export const MIC_HOLD_FILE_MAX_AGE_MS = 60 * 60_000;

// ------------------------------------------------------------- talk-over
//
// The mic over a playing track (S20 stage two, #2684; the desktop's Shift V,
// getsubwave/apps#150): no hold, the music ducked under the voice to a depth
// the DJ picks from three. Normal is the station's own voice duck
// (`ducking.voice`), Light its link duck (`ducking.intro`, the depth a link
// over a playing song takes), and Deep half of Normal. Never a free value: a
// console names a step, and the station says what it means.

export const MIC_DEPTHS = ['light', 'normal', 'deep'] as const;
export type MicDepth = typeof MIC_DEPTHS[number];

export interface MicArm {
  over: boolean;
  depth: MicDepth;
}

/** What an `arm` message asks for. Anything but `over: true` is a break
 *  between tracks, as every console before talk-over sends; an unknown depth
 *  is Normal. */
export function micArmRequest(message: { over?: unknown; depth?: unknown }): MicArm {
  const depth = (MIC_DEPTHS as readonly unknown[]).includes(message.depth) ? message.depth as MicDepth : 'normal';
  return { over: message.over === true, depth };
}

/** The fraction of the music left up under a talk-over at `depth`, from the
 *  station's two duck settings (smaller is deeper, as `p` everywhere). Light
 *  never ducks deeper than Normal, whichever way an operator set the two. */
export function micOverDuck(depth: MicDepth, ducking: { voice: number; intro: number }): number {
  const normal = ducking.voice;
  const p = depth === 'light' ? Math.max(ducking.intro, normal) : depth === 'deep' ? normal / 2 : normal;
  return Math.round(Math.min(1, Math.max(0, p)) * 1000) / 1000;
}

/** Whether a talk-over opening now takes the next change's link: the change
 *  may come before the mic's limit, so the host would link over the DJ. An
 *  unknown end is taken as soon. A mic closed long before the change has
 *  still cost that link, as an armed break does (the host's links are
 *  written at the pick, never at the change). */
export function micOverTakesChange(remainingSec: number | null, limitSec: number): boolean {
  return remainingSec === null || remainingSec <= limitSec;
}
