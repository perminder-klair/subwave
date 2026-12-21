// The live mic's state (S20) as the rest of the controller reads it: whether a
// DJ's mic is armed for the next change or open on air, and since when. The
// session itself is routes/mic.ts; this module holds no imports so the voice
// gate (voice-policy.ts) and the public /state can read it without a cycle.

export type MicState = 'idle' | 'armed' | 'open';

let state: MicState = 'idle';
let since: string | null = null;

export function setMicState(next: MicState) {
  if (next === state) return;
  state = next;
  since = next === 'idle' ? null : new Date().toISOString();
}

export function micState(): MicState {
  return state;
}

/** A mic is armed or open: no autonomous talk may start (voice-policy.ts). */
export function micBusy(): boolean {
  return state !== 'idle';
}

/** A DJ is on air through the mic now: nothing automatic may be handed to the
 *  mixer (voice-policy.ts micYields). An armed mic is not here: the track
 *  before its break still carries what was already written for it. */
export function micOpen(): boolean {
  return state === 'open';
}

/** What /state publishes: whether a mic is live and since when, never whose. */
export function micPublic(): { state: MicState; since?: string } {
  return since ? { state, since } : { state };
}
