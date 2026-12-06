// The live mic between tracks (S20, getsubwave/desktop#20 section 3; the
// transport from the spike, getsubwave/desktop#25): a DJ's own voice on air
// while the music holds at a track change.
//
//   GET /dj/mic        the mic's state for any console (read)
//   WS  /dj/mic        the DJ's own: arm, close, and the audio (a token with
//                      the `mic` scope, never the admin password)
//
// The socket carries JSON text frames for control and binary frames for the
// audio, which is Ogg Opus. The flow:
//
//   console {type:'arm'}      → the station queues a mic hold at the next change
//                               (queue.armMicHold) and answers `armed`
//   the hold reaches air      → the mixer's on_meta marks it; polled here
//                               (`mic_status`), it answers `open` with `until`
//   console sends Ogg pages   → relayed into the mixer's harbor input (SOURCE),
//                               starting with the stream's own headers, so the
//                               console starts a fresh Ogg stream on `open`
//   console {type:'close'}    → the hold ends (`mic_hold_end`), the next track
//                               starts, and the answer is `closed`
//
// The station closes a mic by itself, and says why: its limit (the hold ran
// out), its audio stopped arriving for 300 ms (the spike's watchdog), no audio
// came within 5 s of opening, the socket dropped, or the mixer refused it. A
// detector here fires at once: it never waits to be sure (CLAUDE.md, Timing).
//
// One mic at a time. While a mic is armed or open no autonomous talk starts
// (mic-state.ts, voice-policy.ts) and the track after the break has no link.

import express from 'express';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { runAs } from '../access/actor.js';
import { scopesMeet } from '../access/scope-policy.js';
import { verifyToken } from '../access/tokens.js';
import { MIXER_HOST, sendCommand } from '../broadcast/liquidsoap-control.js';
import { micPublic, setMicState, type MicState } from '../broadcast/mic-state.js';
import { recordOperatorPress } from '../broadcast/operator-lines.js';
import { queue } from '../broadcast/queue.js';
import { ADMIN_AUTH_REQUIRED, requireAdmin } from '../middleware/auth.js';
import * as settings from '../settings.js';
import { micPassword } from '../settings/liquidsoap.js';

export const router = express.Router();

/** The mixer's harbor port for the mic (radio.liq MIC_PORT). */
const MIC_PORT = parseInt(process.env.LIQUIDSOAP_MIC_PORT || '7703', 10);
const POLL_MS = 250;
/** Audio that stops for this long closes the mic (the spike: 300 ms closed a
 *  stalled mic in 306 ms, and a Cloudflare round trip never came near it). */
const STALL_MS = 300;
/** An open mic that never sends audio closes after this. */
const FIRST_AUDIO_MS = 5_000;
/** A mic armed this long without its change coming is withdrawn. */
const ARMED_MAX_MS = 30 * 60_000;

export type MicCloseReason = 'closed' | 'limit' | 'audio-stopped' | 'no-audio' | 'disconnected' | 'mixer' | 'expired' | 'off';

interface Session {
  holdId: string;
  ws: WebSocket;
  by: { id: string | null; name: string | null };
  phase: Exclude<MicState, 'idle'>;
  limitSec: number;
  armedAt: number;
  openedAt: number | null;
  before: string | null;
  harbor: net.Socket | null;
  harborReady: boolean;
  pending: Buffer[];
  lastAudioAt: number;
  timer: NodeJS.Timeout;
  polling: boolean;
}

let session: Session | null = null;

/** The mic's state for a console: never the audio, only who and when. */
function micView() {
  const s = session;
  const mic = settings.get()?.mic;
  return {
    enabled: mic?.enabled === true,
    limitSec: mic?.maxSeconds ?? 180,
    ...micPublic(),
    ...(s ? { by: s.by.name, before: s.before, limitSecNow: s.limitSec } : {}),
    ...(s?.openedAt ? { until: new Date(s.openedAt + s.limitSec * 1000).toISOString() } : {}),
  };
}

router.get('/dj/mic', requireAdmin, (_req, res) => {
  res.json(micView());
});

function send(ws: WebSocket, message: Record<string, unknown>) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
}

function sendState(s: Session) {
  send(s.ws, { type: 'state', ...micView() });
}

async function mixerMic(): Promise<{ enabled: boolean; holdOnAir: boolean; holdId: string } | null> {
  try {
    const raw = await sendCommand('mic_status', 1000);
    const parsed = JSON.parse(raw.split('\n')[0]!.trim());
    return typeof parsed?.enabled === 'boolean' ? parsed : null;
  } catch {
    return null;
  }
}

async function arm(ws: WebSocket, by: Session['by']) {
  const mic = settings.get()?.mic;
  if (!mic?.enabled) return send(ws, { type: 'state', state: 'closed', reason: 'off' });
  if (session) {
    return send(ws, { type: 'state', state: session.ws === ws ? session.phase : 'busy', by: session.by.name });
  }
  const status = await mixerMic();
  // An older mixer answers no status, and one not restarted since the mic was
  // turned on has none built: refused, with the reason the console shows.
  if (!status?.enabled) return send(ws, { type: 'state', state: 'closed', reason: 'mixer' });
  const holdId = randomBytes(8).toString('hex');
  const s: Session = {
    holdId, ws, by, phase: 'armed', limitSec: mic.maxSeconds, armedAt: Date.now(), openedAt: null,
    before: null, harbor: null, harborReady: false, pending: [], lastAudioAt: 0,
    timer: setInterval(() => void tick(), POLL_MS), polling: false,
  };
  session = s;
  setMicState('armed');
  // An on-air press: the auto-return clock starts again (S19).
  queue.noteOperatorOnAir();
  const armed = await queue.armMicHold(holdId, mic.maxSeconds);
  if (session !== s) return;
  if (!armed.ok) return finish(s, 'mixer');
  s.before = armed.before?.track?.title ?? null;
  queue.log('scheduler', `live mic armed${by.name ? ` by "${by.name}"` : ''}: on air at the change${s.before ? ` into "${s.before}"` : ''}`);
  sendState(s);
}

function open(s: Session) {
  s.phase = 'open';
  s.openedAt = Date.now();
  s.lastAudioAt = s.openedAt;
  setMicState('open');
  sendState(s);
  queue.log('scheduler', `live mic open${s.by.name ? ` ("${s.by.name}")` : ''}, up to ${s.limitSec}s`);
  const press = () => recordOperatorPress({ action: 'mic' }, { airedAt: s.openedAt });
  if (s.by.id && s.by.name) runAs({ kind: 'token', id: s.by.id, name: s.by.name, scopes: ['mic'] }, press);
  else press();
}

async function tick() {
  const s = session;
  if (!s || s.polling) return;
  const now = Date.now();
  if (s.phase === 'open') {
    if (!s.harborReady && now - s.openedAt! > FIRST_AUDIO_MS) return finish(s, 'no-audio');
    if (s.harborReady && now - s.lastAudioAt > STALL_MS) return finish(s, 'audio-stopped');
  } else if (now - s.armedAt > ARMED_MAX_MS) {
    return finish(s, 'expired');
  }
  s.polling = true;
  const status = await mixerMic();
  s.polling = false;
  if (session !== s || !status) return;
  const ours = status.holdOnAir && status.holdId === s.holdId;
  if (s.phase === 'armed' && ours) open(s);
  // The hold left the air without a close from here: it ran to its limit.
  else if (s.phase === 'open' && !ours) finish(s, 'limit');
}

function onAudio(s: Session, data: Buffer) {
  if (s.phase !== 'open') return;
  s.lastAudioAt = Date.now();
  if (!s.harbor) connectHarbor(s);
  if (s.harborReady) s.harbor!.write(data);
  else s.pending.push(data);
}

function connectHarbor(s: Session) {
  const harbor = net.connect(MIC_PORT, MIXER_HOST);
  harbor.setNoDelay(true);
  s.harbor = harbor;
  harbor.once('connect', async () => {
    const password = await micPassword();
    harbor.write(`SOURCE /mic HTTP/1.0\r\nAuthorization: Basic ${Buffer.from(`source:${password}`).toString('base64')}\r\nContent-Type: audio/ogg\r\n\r\n`);
  });
  harbor.once('data', (answer) => {
    if (session !== s) return;
    if (!/^HTTP\/1\.[01] 200/.test(answer.toString())) return finish(s, 'mixer');
    s.harborReady = true;
    for (const page of s.pending.splice(0)) harbor.write(page);
  });
  harbor.on('error', () => session === s && finish(s, 'mixer'));
  harbor.on('close', () => session === s && s.phase === 'open' && finish(s, 'mixer'));
}

async function finish(s: Session, reason: MicCloseReason) {
  if (session !== s) return;
  session = null;
  clearInterval(s.timer);
  setMicState('idle');
  s.harbor?.end();
  s.harbor?.destroy();
  await queue.endMicHold(s.holdId);
  const spoke = s.openedAt ? Math.round((Date.now() - s.openedAt) / 1000) : null;
  queue.log('scheduler', `live mic closed (${reason})${spoke !== null ? ` after ${spoke}s on air` : ''}`);
  send(s.ws, { type: 'state', ...micView(), state: 'closed', reason });
}

// ------------------------------------------------------------------ socket

/** Who may open the socket: a token with the `mic` scope (S6). Never the
 *  password: a live voice on air is the presenter's own, under a name. With no
 *  admin gate (a dev station) anyone may. */
function authorize(req: IncomingMessage): { ok: true; by: Session['by'] } | { ok: false; status: number; error: string } {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    const token = verifyToken(header.slice(7).trim());
    if (!token) return { ok: false, status: 401, error: 'unknown or revoked token' };
    if (!scopesMeet(token.scopes, 'mic')) return { ok: false, status: 403, error: 'this device\'s token needs the mic scope' };
    return { ok: true, by: { id: token.id, name: token.name } };
  }
  if (!ADMIN_AUTH_REQUIRED) return { ok: true, by: { id: null, name: null } };
  return { ok: false, status: 401, error: 'the live mic needs a paired device, not the admin password' };
}

function refuse(socket: Duplex, status: number, error: string) {
  const body = JSON.stringify({ error });
  socket.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Unauthorized'}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
}

/** Takes WebSocket upgrades for /dj/mic on the controller's HTTP server. */
export function attachMicSocket(server: Server) {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/dj/mic') return;
    const auth = authorize(req);
    if (!auth.ok) return refuse(socket, auth.status, auth.error);
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, auth.by));
  });
}

function onConnection(ws: WebSocket, by: Session['by']) {
  send(ws, { type: 'state', ...micView() });
  ws.on('message', (data: RawData, binary: boolean) => {
    if (binary) {
      if (session?.ws === ws) onAudio(session, Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      return;
    }
    let message: { type?: string };
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (message.type === 'arm') void arm(ws, by);
    else if (message.type === 'close' && session?.ws === ws) void finish(session, 'closed');
  });
  ws.on('close', () => {
    if (session?.ws === ws) void finish(session, 'disconnected');
  });
}

/** Test seam: the session in hand. */
export function _micSessionForTests() {
  return session;
}
