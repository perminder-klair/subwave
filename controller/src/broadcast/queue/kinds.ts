// Recap fixed voice kinds plus skills registered at load. Include handoffs so the next segment
// does not repeat its greeting.
export const VOICE_KINDS = new Set(['dj-speak', 'link', 'station-id', 'hourly-check', 'handoff', 'banter']);
// The intro channels tied to a track start rather than the wall clock — the
// standalone-talk-break clock (getLastTalkBreakAt) skips them.
export const TRACK_TIED_KINDS = new Set(['dj-speak', 'link']);
// How long a boundary-deferred segment may wait for a track start before it's
// dropped as stale (its prompt context baked in the clock at generation time).
// Comfortably past a long album cut, well short of the next ident sounding odd.
export const PENDING_VOICE_MAX_AGE_MS = 20 * 60_000;
// The minimal description of a segment already rendered and waiting for the
// next track boundary: what it is, and when it was queued. Declared beside the
// age limit rather than at either end, because Queue produces it and
// broadcast/talk-scheduler.ts consumes it, and a second spelling of the shape
// would drift from the constant that gives `queuedAt` its meaning.
// `generating` marks a boundary CLAIMED by a cron fire that has not rendered
// yet (scheduler.skillCronTalkClaim): it holds rows like a waiting clip, from
// the moment of the claim, and is only worded differently.
export type PendingTalk = { kind: string; queuedAt: number; generating?: boolean };
// Queue expiry is strictly past the limit; scheduler holds use the remaining lifetime. Keep
// these boundaries distinct. #1539.
export function pendingVoiceStale(queuedAt: number, nowMs: number): boolean {
  return nowMs - queuedAt > PENDING_VOICE_MAX_AGE_MS;
}
// Clamped at both ends: a clock adjustment that stamps a clip in the future
// must not buy it more than the one lifetime the constant allows.
export function pendingVoiceValidForMs(queuedAt: number, nowMs: number): number {
  return Math.max(0, PENDING_VOICE_MAX_AGE_MS - Math.max(0, nowMs - queuedAt));
}
// With djTalkOnlyBetweenTracks on, one rendered segment owns the boundary and
// the slot planner holds every row while it waits. A cron fire has no row, so
// it arrives without that hold. This is what stops it dropping a clip already
// paid for in tokens and TTS: only a handoff takes the boundary from a waiting
// segment (it names the show, and a sign-off or greeting in front of an ident
// is the exchange the mic-pass exists for), and a clip past its age limit is
// dead anyway. One more exception keeps the show's arc intact: a programme
// beat (programme-intro/feature/outro) is a one-shot row with no second
// chance, while the ident it displaces is generic and re-fires at its next
// slot — so the beat takes the one pending slot from a waiting ident. The
// displaced clip is logged where the slot changes hands (holdForNextTrack).
export function mayReplacePendingTalk(incomingKind: string, pending: PendingTalk, nowMs: number): boolean {
  if (incomingKind === 'handoff') return true;
  if (pendingVoiceStale(pending.queuedAt, nowMs)) return true;
  return incomingKind.startsWith('programme-') && pending.kind === 'station-id';
}
// Kinds whose recap entries are de-duped. Skills are added at load time too.
// 'handoff' is deliberately NOT deduped — its two lines (sign-off + greeting)
// are distinct utterances by different voices.
export const DEDUPE_KINDS = new Set(['station-id', 'hourly-check']);
export const KIND_LABEL: Record<string, string> = {
  'dj-speak': 'intro',
  'link': 'link',
  'station-id': 'ident',
  'hourly-check': 'hourly',
  'handoff': 'handoff',
  'banter': 'banter',
};

// Register the loaded skill kinds (built-in + custom) as recap voice/dedupe
// kinds. Called by skills/loader.js after each (re)load; idempotent (Sets).
export function registerSkillKinds(kinds: string[]): void {
  for (const k of kinds) {
    if (!k) continue;
    VOICE_KINDS.add(k);
    DEDUPE_KINDS.add(k);
  }
}


