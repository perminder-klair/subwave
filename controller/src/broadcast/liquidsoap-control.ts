// Liquidsoap telnet client. radio.liq registers a "restart" command that calls
// shutdown(); the container restart-policy brings the mixer back with whatever
// settings files the controller just wrote.

import net from 'node:net';
import { envInt } from '../util/env.js';
import { cachedAsync } from '../util/ttl-cache.js';
import { parseDjQueueStatus, type DjQueueStatus } from './skip-policy.js';
import {
  parseResolveProbeOutcome,
  type ResolveProbeOutcome,
} from './resolve-probe.js';

// Liquidsoap shares the `broadcast` container with icecast2; the legacy
// `liquidsoap` hostname still works as a pinned .env override.
const HOST = process.env.LIQUIDSOAP_HOST || 'broadcast';
/** The mixer's host, for its other ports (the live mic's harbor, S20). */
export const MIXER_HOST = HOST;
const PORT = envInt('LIQUIDSOAP_PORT', 1234, { max: 65_535 });

export async function flowPlaybackStatus(): Promise<{ version: number; pending: string; playing: string }> {
  try {
    const status = JSON.parse(await sendCommand('subflow.status'));
    if (![1, 2].includes(status.version) || typeof status.pending !== 'string' || typeof status.playing !== 'string') throw new Error();
    return status;
  } catch { throw new Error('Protected Flow playback is unavailable. Rebuild the broadcast service before queueing a Flow.'); }
}

export function sendCommand(cmd: string, timeoutMs = 3000, { requireComplete = false }: { requireComplete?: boolean } = {}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const sock = net.createConnection({ host: HOST, port: PORT });
    let buf = '';
    let done = false;

    const finish = (err: Error | null, value?: string) => {
      if (done) return;
      done = true;
      try { sock.end('quit\n'); } catch {}
      try { sock.destroy(); } catch {}
      if (err) reject(err); else resolve(value as string);
    };

    sock.setTimeout(timeoutMs);
    sock.on('timeout', () => finish(new Error('liquidsoap telnet timeout')));
    sock.on('error', err => {
      // ENOTFOUND usually means the controller is outside the compose network;
      // give the hint rather than the raw DNS error (#62).
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        finish(new Error(
          `liquidsoap host "${HOST}:${PORT}" did not resolve — set LIQUIDSOAP_HOST=localhost in controller/.env if the controller is running outside docker-compose (and ensure liquidsoap's port 1234 is exposed on the host)`
        ));
        return;
      }
      finish(err);
    });
    sock.on('connect', () => sock.write(`${cmd}\n`));
    sock.on('data', (chunk: Buffer) => {
      buf += chunk.toString();
      // Liquidsoap terminates responses with END\r\n
      const end = /(?:^|\r?\n)END\r?\n/.exec(buf);
      if (end) finish(null, buf.slice(0, end.index).trim());
    });
    sock.on('close', () => finish(requireComplete ? new Error('incomplete liquidsoap telnet response') : null, buf.trim()));
  });
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Test hook: replaces the liveness probe below, so a fake mixer can go down
// without closing its port. Closing and binding the number again is what a
// parallel test run can't do: another process may take the port in between
// (scripts/run-tests.ts, #2576).
let reachableProbe: (() => boolean | Promise<boolean>) | null = null;

/** Test hook: how restartLiquidsoap sees the mixer's port; null restores the real probe. */
export function _setMixerReachableForTests(probe: (() => boolean | Promise<boolean>) | null): void {
  reachableProbe = probe;
}

// TCP liveness probe. A port that stops accepting is proof the shutdown landed;
// any connect error counts as down. Exported for liquidsoap-reachable.test.ts,
// which drives the real probe the hook above replaces elsewhere.
export async function isLiquidsoapReachable(timeoutMs = 800): Promise<boolean> {
  if (reachableProbe) return reachableProbe();
  return new Promise(resolve => {
    const sock = net.createConnection({ host: HOST, port: PORT });
    let settled = false;
    const done = (up: boolean) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      resolve(up);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

const mixerRestartListeners = new Set<(landed: boolean) => void>();

// Told as a restart starts and again once it has landed: whatever was known
// about the running mixer says nothing about the one that comes back. `landed`
// is false for the first call: that restart can still fail.
export function onMixerRestart(listener: (landed: boolean) => void): void {
  mixerRestartListeners.add(listener);
}

function mixerRestarting(landed: boolean): void {
  for (const listener of mixerRestartListeners) listener(landed);
}

export async function restartLiquidsoap() {
  // sendCommand resolving is NOT proof the restart landed — the telnet socket
  // can close cleanly with an empty buffer. Confirm by watching the port go
  // down, and resend if it doesn't.
  invalidateStreamStatus();
  mixerRestarting(false);
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await sendCommand('restart', 2000);
    } catch (err) {
      // A reset/timeout is expected as Liquidsoap tears the socket down;
      // anything else is a real failure.
      if (!/ECONNRESET|EPIPE|timeout/i.test(err.message)) throw err;
      lastErr = err as Error;
    }
    // shutdown() is async; a genuine restart drops within a couple of seconds,
    // so a port still accepting after the window means the command was dropped.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (!(await isLiquidsoapReachable())) { // confirmed down → restart took
        mixerRestarting(true);
        return;
      }
      await sleep(250);
    }
  }
  throw new Error(
    `liquidsoap restart did not take effect after 3 attempts — telnet port stayed up${lastErr ? ` (last error: ${lastErr.message})` : ''}`,
  );
}

// Unlike restart, this returns a normal "OK" — Liquidsoap stays up. 'paused'
// while the programme is frozen (idle or off air), when nothing was skipped; a
// mixer older than that answer says OK there too, and reads as 'ok'.
export async function skipTrack(): Promise<'ok' | 'paused'> {
  return (await sendCommand('skip', 2000)).trim() === 'PAUSED' ? 'paused' : 'ok';
}

// Fade out now (S7, radio.liq `fade_out`): ramp the music to silence over
// `seconds`, then the mixer skips the track itself. 'busy' while a fade runs;
// 'paused' while the programme is frozen, as skipTrack;
// 'unsupported' from a mixer older than the command, which answers
// "ERROR: unknown command"; 'error' for anything else it says.
export async function fadeOutTrack(seconds: number): Promise<'ok' | 'busy' | 'paused' | 'unsupported' | 'error'> {
  const reply = (await sendCommand(`fade_out ${seconds}`, 2000)).trim();
  if (reply === 'OK') return 'ok';
  if (reply === 'BUSY') return 'busy';
  if (reply === 'PAUSED') return 'paused';
  if (/^ERROR: unknown command/i.test(reply)) return 'unsupported';
  return 'error';
}

// Stop speech (#2759, radio.liq `speech_stop`): fade out the clip on air and
// drop the rest of its segment. 'idle' when the mixer is saying nothing, 'busy'
// when an earlier press is already stopping it; the rest as fadeOutTrack.
export async function stopSpeechOnAir(): Promise<'ok' | 'busy' | 'idle' | 'paused' | 'unsupported' | 'error'> {
  const reply = (await sendCommand('speech_stop', 2000)).trim();
  if (reply === 'OK') return 'ok';
  if (reply === 'BUSY') return 'busy';
  if (reply === 'IDLE') return 'idle';
  if (reply === 'PAUSED') return 'paused';
  if (/^ERROR: unknown command/i.test(reply)) return 'unsupported';
  return 'error';
}

// What a skip would air next from dj_queue. 'unknown' covers a telnet failure
// and an older radio.liq without the command, so the commit-then-skip wait
// degrades to its grace path rather than throwing mid-skip.
export async function djQueueStatus(): Promise<DjQueueStatus> {
  try {
    return parseDjQueueStatus(await sendCommand('dj_queue_status', 2000));
  } catch {
    return 'unknown';
  }
}

// Explicit completion state recorded by proto_subhttp for one controller
// handoff. This does not inspect dj_queue.queue(): that list includes idle /
// resolving requests and temporarily omits healthy boundary-prefetch work.
export async function subhttpProbeOutcome(probeId: string): Promise<ResolveProbeOutcome> {
  try {
    return parseResolveProbeOutcome(
      await sendCommand(`subhttp_probe_status ${probeId}`, 2000),
    );
  } catch {
    return 'unknown';
  }
}

// Whether the broadcast container can read this file (radio.liq `path_readable`),
// a different question from whether the controller can: Liquidsoap opens it. Only
// a complete, exact answer counts. 'unknown' is a telnet failure, a timeout, or a
// mixer older than the command, whose reply is an "ERROR: unknown command" line.
export type PathReadable = 'yes' | 'no' | 'unknown';

export async function pathReadable(path: string, timeoutMs = 2000): Promise<PathReadable> {
  // One telnet line: a path that can't be sent on it can't be asked about.
  if (!path || /[\r\n\0]/.test(path)) return 'unknown';
  try {
    const reply = await sendCommand(`path_readable ${path}`, timeoutMs, { requireComplete: true });
    return reply === 'yes' || reply === 'no' ? reply : 'unknown';
  } catch {
    return 'unknown';
  }
}

// `<id>.reload`, confirmed only by a complete OK. Best-effort: errors are
// swallowed so a playlist write never fails on its reload.
async function reloadPlaylist(id: 'auto' | 'jingles'): Promise<boolean> {
  try {
    return await sendCommand(`${id}.reload`, 2000, { requireComplete: true }) === 'OK';
  } catch {
    return false;
  }
}

// Re-read auto.m3u. radio.liq's file watch is only the backup for a write this
// never followed, and its reload only empties the queue: off air, this command
// makes radio.liq replace the playlist, dropping a track the old one had already
// prepared, so OK means the old fallback is gone.
export async function reloadAutoPlaylist(): Promise<boolean> {
  return reloadPlaylist('auto');
}

// Re-read jingles.m3u, the mixer's own rotate (radio.liq `jingles.reload`). A
// file watch alone cannot be trusted with it (on Liquidsoap 2.4.5 it followed
// the inode the first atomic rewrite replaced, #2008), so every write sends
// this; radio.liq's own watch is only the backup. Between stingers the mixer
// replaces its playlist, dropping the clip the old list had prepared, so the
// on-air show's new list airs at the next stinger (#2367); during one it reloads
// in place. A mixer without the rotate (jingleRatio 0, or the controller drawing
// jingles) answers "unknown command": false, with nothing to reload.
export async function reloadJinglesPlaylist(): Promise<boolean> {
  return reloadPlaylist('jingles');
}

// Whether the running mixer replaces its jingle playlist between stingers
// (radio.liq `jingle_list_swap`, #2367). radio.liq registers the command whatever
// the rotate, so a complete "unknown command" is a mixer older than the swap,
// which applies a show's jingle list one stinger late: 'no'. 'unknown' is a
// telnet failure, a timeout or any other reply, and says nothing either way.
export type JingleListSwap = 'yes' | 'no' | 'unknown';

export async function jingleListSwap(timeoutMs = 2000): Promise<JingleListSwap> {
  try {
    const reply = await sendCommand('jingle_list_swap', timeoutMs, { requireComplete: true });
    if (reply === 'yes') return 'yes';
    return /^ERROR: unknown command/i.test(reply) ? 'no' : 'unknown';
  } catch {
    return 'unknown';
  }
}

// Whether the fallback has a track ready to air: after auto.reload the mixer's
// fresh playlist fetches its first track first (radio.liq `auto.ready`). A mixer
// older than that command has no ready signal to wait for: carry on at once.
export async function autoPlaylistReady(): Promise<boolean> {
  const reply = await sendCommand('auto.ready', 2000);
  return reply === 'ready' || /unknown command/i.test(String(reply));
}

// stream_off disconnects the Icecast mounts (station off air); stream_on
// recreates them. The mixer process keeps running throughout.
export async function startStream() {
  return switchStream('stream_on', 'on');
}

export async function stopStream() {
  return switchStream('stream_off', 'off');
}

// A lost answer is not a lost command: the mixer may have switched and only the
// reply timed out. Ask it before failing, or the controller goes on writing
// speech for a station that is off air. Still a failure when it does not say so.
async function switchStream(command: 'stream_on' | 'stream_off', wanted: StreamState) {
  try {
    return await sendCommand(command, 2000);
  } catch (err) {
    if (await streamState().catch(() => null) !== wanted) throw err;
    return 'OK';
  } finally {
    invalidateStreamStatus();
  }
}

type StreamState = 'on' | 'off';

// What the mixer itself says, uncached, or null for any other answer. A booting
// mixer can close telnet unanswered, which streamStatus() reads as off air.
export async function streamState(): Promise<StreamState | null> {
  const reply = (await sendCommand('stream_status', 2000, { requireComplete: true })).trim();
  return reply === 'on' || reply === 'off' ? reply : null;
}

// How long an on-air reading is reused. Each telnet take logs a client
// connect/disconnect pair in the mixer log, and /settings is polled every 3s
// per admin tab (#1300 bug 16b). A mixer that goes off air outside the
// controller invalidates nothing, so the badge can lag by up to the TTL;
// callers needing the live answer use streamStatusFresh().
const STREAM_STATUS_TTL_MS = 10_000;

const streamStatusCache = cachedAsync(
  async () => /\bon\b/i.test(await sendCommand('stream_status', 2000)),
  { ttlMs: STREAM_STATUS_TTL_MS },
);

// True when on air. Cached; a telnet failure still rejects (never cached, never
// served stale) so callers decide what an unreachable mixer means.
export async function streamStatus() {
  return streamStatusCache.get();
}

// DJ Hot Mix capabilities of the running mixer (radio.liq HOT MIX SEAMS,
// HOT MIX BASS MOVE, DESK BASS POT, HOT MIX SAFE OUT). Each one fails closed:
// an older mixer answers "unknown command" and an unreachable one throws, and
// both mean the seam keeps the plain crossfade it would have had. Cached for a
// minute and dropped on every restart, the only time an answer changes (the
// stretch is built or not from liquidsoap_hotmix.txt, read once at startup).
function hotMixCapability(command: string) {
  const cache = cachedAsync(
    async () => (await sendCommand(command, 2000)).trim().split(/\s+/)[0] === 'true',
    { ttlMs: 60_000 },
  );
  onMixerRestart(() => cache.invalidate());
  return async (): Promise<boolean> => {
    try {
      return await cache.get();
    } catch {
      return false;
    }
  };
}

// The tempo stretch: true only while liquidsoap_hotmix.txt said "true" at
// startup. Without it a planned seam would overlap at two tempos.
export const hotMixStretchBuilt = hotMixCapability('hotmix_status');
// The bass move at a beat-mixed seam (built with the stretch).
export const hotMixBassBuilt = hotMixCapability('hotmix_bass');
// The per-track bass pots, which let every beat-mixed seam tame the outgoing
// bass (built with the stretch).
export const hotMixPotsBuilt = hotMixCapability('hotmix_pots');
// The safe transition for a seam that cannot be beat-matched (built with the
// stretch).
export const hotMixSafeBuilt = hotMixCapability('hotmix_safe');

// Guaranteed real telnet round-trip: invalidating first drops any in-flight
// take too. Operator-triggered surfaces only (Doctor) — putting this on a poll
// reinstates the per-request connection the cache exists to remove.
export async function streamStatusFresh(): Promise<boolean> {
  streamStatusCache.invalidate();
  return streamStatusCache.get();
}

// Called by anything that changes what stream_status would report, so an
// operator toggle shows up immediately rather than after the TTL.
function invalidateStreamStatus(): void {
  streamStatusCache.invalidate();
}

// Idle gate (radio.liq `idle_gate`). Unlike stream_off the Icecast mounts stay
// up serving silence, so new listeners still connect and can wake the
// programme. Idempotent, so the monitor can re-assert state after a restart.
export async function idleOn() {
  return sendCommand('idle_on', 2000);
}

export async function idleOff() {
  return sendCommand('idle_off', 2000);
}

// Returns true when the idle gate is active. `idle_status` replies "on"/"off".
export async function idleStatus() {
  const res = await sendCommand('idle_status', 2000);
  return /\bon\b/i.test(res);
}

interface DjQueueSnapshot {
  ids: Set<string>;
  // subsonic_id → Liquidsoap request id; first occurrence wins.
  ridBySubsonicId: Map<string, string>;
  // subsonic_id → every Liquidsoap request id carrying it, oldest first. A
  // block can queue one track twice, and a cancel or a queue edit must reach
  // the copy it means, not the first one.
  ridsBySubsonicId: Map<string, string[]>;
  // Pre-rendered transition clips carry the INCOMING track's subsonic_id and
  // sit earlier in dj_queue, so first-occurrence would bind that id to the
  // clip's rid and a cancel would remove the clip, not the track. Kept here
  // instead and excluded from ids/ridBySubsonicId.
  clipRidBySubsonicId: Map<string, string>;
  stemLeadRidByIncomingId: Map<string, string>;
  // Request ids in FIFO push order, so the entry immediately ahead of a track
  // (where a bed rides) can be found. dj_queue.queue lists oldest-first.
  orderedRids: string[];
  // Request ids whose annotate URI carries subwave_kind="bed" — beds have no
  // subsonic_id, so this is the only way to recognise them in the queue.
  bedRids: Set<string>;
}
interface DjQueueCache extends DjQueueSnapshot {
  timestamp: number;
}
let _djQueueCache: DjQueueCache | null = null;
let _djQueueInflight: Promise<Set<string>> | null = null;

// Two telnet hops: dj_queue.queue for the rids, request.metadata per rid.
async function fetchDjQueue(): Promise<DjQueueSnapshot> {
  const res = await sendCommand('dj_queue.queue', 2000);
  const rids = res.trim().split(/\s+/).filter(Boolean);
  const ids = new Set<string>();
  const ridBySubsonicId = new Map<string, string>();
  const ridsBySubsonicId = new Map<string, string[]>();
  const clipRidBySubsonicId = new Map<string, string>();
  const stemLeadRidByIncomingId = new Map<string, string>();
  const bedRids = new Set<string>();

  for (const rid of rids) {
    try {
      const meta = await sendCommand(`request.metadata ${rid}`, 2000);
      // An unprepared request is status=idle with no top-level metadata, but
      // its annotate URI survives inside initial_uri with escaped quotes — so
      // match the id anywhere in the blob, not on an anchored top-level line.
      const match = /subsonic_id=\\?"([^"\\]+)/.exec(meta);
      if (match && match[1]) {
        // Clips masquerade as their incoming track; route to the clip map.
        if (/subwave_clip=\\?"1/.test(meta)) {
          const lead = /subwave_stem_lead_into=\\?"([^"\\]+)/.exec(meta)?.[1];
          if (lead) stemLeadRidByIncomingId.set(lead, rid);
          else if (!clipRidBySubsonicId.has(match[1])) clipRidBySubsonicId.set(match[1], rid);
        } else {
          ids.add(match[1]);
          if (!ridBySubsonicId.has(match[1])) ridBySubsonicId.set(match[1], rid);
          const copies = ridsBySubsonicId.get(match[1]);
          if (copies) copies.push(rid);
          else ridsBySubsonicId.set(match[1], [rid]);
        }
      }
      if (/subwave_kind=\\?"bed/.test(meta)) bedRids.add(rid);
    } catch (ridErr: any) {
      console.warn(`[liquidsoap] request.metadata ${rid} failed: ${ridErr.message}`);
    }
  }

  return { ids, ridBySubsonicId, ridsBySubsonicId, clipRidBySubsonicId, stemLeadRidByIncomingId, orderedRids: rids, bedRids };
}

// Returns a Set of subsonic_ids currently in the queue (cached ~4s).
export async function getDjQueueIds(): Promise<Set<string>> {
  if (_djQueueCache && Date.now() - _djQueueCache.timestamp < 4000) {
    return _djQueueCache.ids;
  }
  if (_djQueueInflight) {
    return _djQueueInflight;
  }

  _djQueueInflight = (async () => {
    try {
      const snap = await fetchDjQueue();
      _djQueueCache = { timestamp: Date.now(), ...snap };
      return snap.ids;
    } finally {
      _djQueueInflight = null;
    }
  })();

  return _djQueueInflight;
}

// The rid for a queued track plus the bed queued immediately ahead of it.
// Always a fresh read — cancel decisions can't ride the 4s cache. A bed has no
// subsonic_id, so this is the only way an id-keyed cancel can find it.
//
// `fromEnd` names which copy of a track queued more than once: 0 the last, 1
// the one before it. Counted from the end because the queue is FIFO: every
// copy behind the one meant is still in dj_queue whenever that one is, while
// a copy ahead of it may already have left for air. Null when there is no
// such copy, which is the answer for a row that has left dj_queue.
export async function resolveDjQueueRidWithBed(
  subsonicId: string,
  fromEnd = 0,
): Promise<{ rid: string | null; bedRid: string | null }> {
  const snap = await fetchDjQueue();
  _djQueueCache = { timestamp: Date.now(), ...snap };
  const copies = snap.ridsBySubsonicId.get(subsonicId) ?? [];
  const rid = copies[copies.length - 1 - fromEnd] ?? null;
  if (!rid) return { rid: null, bedRid: null };
  const prev = snap.orderedRids[snap.orderedRids.indexOf(rid) - 1];
  return { rid, bedRid: prev && snap.bedRids.has(prev) ? prev : null };
}

export async function hasPendingStemPart(file: string): Promise<boolean> {
  const ids = (await sendCommand('dj_queue.queue', 2000)).trim().split(/\s+/).filter(Boolean);
  for (const id of ids) {
    const metadata = await sendCommand(`request.metadata ${id}`, 2000);
    if (metadata.includes(file)) return true;
  }
  return false;
}

// Whether the rendered clip into this track is still in dj_queue. False once the
// mixer has taken it for air, when only the track itself may follow it.
export async function hasPendingStemClip(incomingId: string): Promise<boolean> {
  return (await fetchDjQueue()).clipRidBySubsonicId.has(incomingId);
}

export async function removePendingStemClip(incomingId: string): Promise<boolean> {
  const pending = await fetchDjQueue();
  const entry = pending.clipRidBySubsonicId.get(incomingId);
  if (!entry || !await removeFromDjQueue(entry)) return false;
  const lead = pending.stemLeadRidByIncomingId.get(incomingId);
  if (lead) await removeFromDjQueue(lead);
  return true;
}

// False when Liquidsoap replies NOT_FOUND: the request already left the queue
// (playing, played, or popped for prefetch), so there is nothing to cancel.
export async function removeFromDjQueue(rid: string): Promise<boolean> {
  const res = await sendCommand(`dj_queue_remove ${rid}`, 2000);
  _djQueueCache = null; // the queue just changed under the cache
  return res.trim() === 'OK';
}
