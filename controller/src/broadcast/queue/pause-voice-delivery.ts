// Durable observation of a pause-and-talk voice handoff. The controller is
// allowed to restart; Liquidsoap keeps running and advances the same stable
// delivery id from say.txt -> accepted -> started. Recovery acts on the
// strongest phase it can prove and never republishes an accepted voice.

import { readFileSync } from 'node:fs';
import { config } from '../../config.js';
import { parseVoiceMarker } from './voice-marker.js';
import { sleep } from './pure.js';

export type PauseVoiceDeliveryState =
  | { phase: 'unpublished' }
  | { phase: 'published' }
  | { phase: 'accepted'; acceptedAt: number }
  | { phase: 'started'; startedAt: number };

interface DeliveryMarker {
  deliveryId: string;
  at: number;
}

function parseDeliveryMarker(raw: string, clock: 'acceptedAt' | 'startedAt'): DeliveryMarker | null {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const deliveryId = typeof value.deliveryId === 'string' ? value.deliveryId : '';
  const seconds = Number(value[clock]);
  if (!deliveryId || !Number.isFinite(seconds) || seconds <= 0) return null;
  return { deliveryId, at: Math.round(seconds * 1000) };
}

export function parsePauseVoiceAccepted(raw: string): { deliveryId: string; acceptedAt: number } | null {
  const marker = parseDeliveryMarker(raw, 'acceptedAt');
  return marker ? { deliveryId: marker.deliveryId, acceptedAt: marker.at } : null;
}

export function parsePauseVoiceStarted(raw: string): { deliveryId: string; startedAt: number } | null {
  const marker = parseDeliveryMarker(raw, 'startedAt');
  return marker ? { deliveryId: marker.deliveryId, startedAt: marker.at } : null;
}

function readMarker<T>(path: string, parse: (raw: string) => T | null): T | null {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function handoffCarries(path: string, deliveryId: string): boolean {
  try {
    return readFileSync(path, 'utf8').includes(`subwave_pause_delivery="${deliveryId}"`);
  } catch {
    return false;
  }
}

export function inspectPauseVoiceDelivery(deliveryId: string): PauseVoiceDeliveryState {
  const started = readMarker(config.liquidsoap.pauseVoiceStartedFile, parsePauseVoiceStarted);
  if (started?.deliveryId === deliveryId) return { phase: 'started', startedAt: started.startedAt };

  // Compatibility with the first pause-and-talk mixer, which writes the
  // generic voice marker but predates the dedicated acceptance/start files.
  const generic = readMarker(config.liquidsoap.voicePlayingFile, parseVoiceMarker);
  if (generic?.voiceId === deliveryId) return { phase: 'started', startedAt: generic.airedAt };

  const accepted = readMarker(config.liquidsoap.pauseVoiceAcceptedFile, parsePauseVoiceAccepted);
  if (accepted?.deliveryId === deliveryId) return { phase: 'accepted', acceptedAt: accepted.acceptedAt };
  if (handoffCarries(config.liquidsoap.sayFile, deliveryId)) return { phase: 'published' };
  return { phase: 'unpublished' };
}

// Closes the tiny read/delete/push/ack interval in poll_voice. A controller
// restart can observe no say.txt after Liquidsoap removed it but before the
// accepted marker's atomic rename. The mixer is still alive, so a short wait
// turns that transient ambiguity into a durable answer.
export async function waitForPauseVoiceClaim(
  deliveryId: string,
  timeoutMs: number,
  pollMs = 50,
): Promise<PauseVoiceDeliveryState> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let state = inspectPauseVoiceDelivery(deliveryId);
  while (state.phase === 'unpublished' && Date.now() < deadline) {
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    state = inspectPauseVoiceDelivery(deliveryId);
  }
  return state;
}

interface PauseStartWait {
  pollMs?: number;
  /** The clip will never start (the operator stopped it, #2759), so stop
   *  looking instead of polling out a deadline as long as the break. */
  givenUp?: () => boolean;
}

export async function waitForPauseVoiceStarted(
  deliveryId: string,
  timeoutMs: number,
  { pollMs = 100, givenUp = () => false }: PauseStartWait = {},
): Promise<number | null> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() <= deadline) {
    const state = inspectPauseVoiceDelivery(deliveryId);
    if (state.phase === 'started') return state.startedAt;
    if (Date.now() >= deadline || givenUp()) break;
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
  }
  return null;
}

// A pause-and-talk EXCHANGE (a co-hosted skill, #2435) publishes one voice per
// line, and each line needs its own stable id: the protocol above proves a
// phase for one id at a time. Line 0 keeps the bare pause id, so a one-line
// break, and a commit an older controller wrote, publish exactly what they
// always did. radio.liq reads the id with `[^"]+`, so the suffix needs no
// mixer change.
function pauseLineDeliveryId(pauseId: string, index: number): string {
  return index === 0 ? pauseId : `${pauseId}-${index}`;
}

export function pauseLineDeliveryIds(pauseId: string, count: number): string[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) => pauseLineDeliveryId(pauseId, index));
}

// The marker files hold only the LATEST id each, so one line's phase cannot be
// read alone once a later line overwrote it. Order makes it readable: the
// lines are written to say.txt one at a time, each only after the mixer took
// the one before, and voice_queue plays them in that order. So any trace of
// line k (still in say.txt, accepted, or started) proves the mixer owns every
// line up to k. Returns that furthest k, or -1 when the mixer owns none.
export function pauseExchangeOwnedThrough(ids: readonly string[]): number {
  for (let index = ids.length - 1; index >= 0; index--) {
    if (inspectPauseVoiceDelivery(ids[index]).phase !== 'unpublished') return index;
  }
  return -1;
}

// waitForPauseVoiceClaim for an exchange, on recovery. The ambiguous interval
// (poll_voice removed say.txt, its acceptance marker not yet renamed in) can
// only hide the line AFTER the furthest one already proven, so this waits for
// that reading to move, and stops early once every line is owned.
export async function waitForPauseExchangeClaim(
  ids: readonly string[],
  timeoutMs: number,
  pollMs = 50,
): Promise<number> {
  const first = pauseExchangeOwnedThrough(ids);
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let owned = first;
  while (owned === first && owned < ids.length - 1 && Date.now() < deadline) {
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    owned = Math.max(owned, pauseExchangeOwnedThrough(ids));
  }
  return owned;
}

// When line `index` started, or null while it is not proven. A later line's
// start proves this one started too (they play in order) even after its own
// marker was overwritten; that later stamp is then the closest bound on air
// time left, never earlier than the truth.
export function pauseLineStartedAt(ids: readonly string[], index: number): number | null {
  for (let later = index; later < ids.length; later++) {
    const state = inspectPauseVoiceDelivery(ids[later]);
    if (state.phase === 'started') return state.startedAt;
  }
  return null;
}

export async function waitForPauseLineStarted(
  ids: readonly string[],
  index: number,
  timeoutMs: number,
  { pollMs = 100, givenUp = () => false }: PauseStartWait = {},
): Promise<number | null> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() <= deadline) {
    const startedAt = pauseLineStartedAt(ids, index);
    if (startedAt != null) return startedAt;
    if (Date.now() >= deadline || givenUp()) break;
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
  }
  return null;
}

// Whether say.txt still holds one of these lines, unconsumed. The release
// refuses to write the next line over it: writeHandoff replaces a file the
// mixer has not taken within its wait, and that would lose a line the
// recovery above already counts as owned.
export function pauseHandoffPending(ids: readonly string[]): boolean {
  return ids.some(id => handoffCarries(config.liquidsoap.sayFile, id));
}
