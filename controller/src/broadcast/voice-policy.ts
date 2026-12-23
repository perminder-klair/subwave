// Check the live voice switch before generation. Picks, requests, and jingles continue; manual
// segments bypass the switch. The station mode (broadcast/station-mode.ts) sits above it: in
// Manual, and in Assist until it exists, no autonomous talk starts whatever the switch says.

import * as settings from '../settings.js';
import { aiOnAir } from './station-mode.js';
import { micBusy, micOpen } from './mic-state.js';

// Absent/non-boolean reads as ON, so an upgrade changes nothing.
export function voiceEnabled(): boolean {
  return settings.get()?.tts?.enabled !== false;
}

// May an AUTONOMOUS talk moment start? Manual runners must NOT call this.
// Both the station mode and the voice switch must allow it, and no DJ's live
// mic may be armed or open (S20): the host never talks over, or right into,
// a person on the mic.
export function autoVoiceAllowed(): boolean {
  return aiOnAir() && voiceEnabled() && !micBusy();
}

// May a track's own line (its link or request intro) air? The station switch
// decides, except for a line the operator asked for by hand (a steer's
// "Introduce on air", QueueItem.introByOperator): a manual trigger is exempt.
// The one reading for every queue backstop that renders, holds for or airs it.
export function trackLineVoiceAllowed(item: { introByOperator?: boolean } | null | undefined): boolean {
  return autoVoiceAllowed() || !!item?.introByOperator;
}

// Must a line already written give way to a DJ's open mic? autoVoiceAllowed()
// is asked before generation, and a talk-over opens at once (#2684), so a line
// can be mid-render or waiting for its boundary as the mic opens. Asked again
// at every handoff to the mixer. A line the operator asked for is exempt, as
// from every automatic gate.
export function micYields(operatorAsked: boolean): boolean {
  return micOpen() && !operatorAsked;
}

export function voiceStatus() {
  return { enabled: voiceEnabled() };
}
