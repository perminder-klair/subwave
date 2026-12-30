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
//                               console starts a fresh Ogg stream on `open`.
//                               Each page goes as it is made (a page or two of
//                               20 ms packets): a gap of 300 ms closes the mic
//   console {type:'close'}    → the hold ends (`mic_hold_end`), the next track
//                               starts, and the answer is `closed`. Before the
//                               change it disarms: the hold is taken back
//
// Talk-over (S20 stage two, #2684; the desktop's Shift V, getsubwave/apps#150)
// is the same socket with no hold, the DJ over the track on air:
//
//   console {type:'arm', over:true, depth:'light'|'normal'|'deep'}
//                             → the mixer ducks the mic layer to that depth and
//                               keeps its jingles off (`mic_over_open`), and
//                               the answer is `open` at once: no `armed` in
//                               between. A link or a held segment gives way
//                               only if the mic is still open at its change
//   console {type:'close'}    → `mic_over_close`, and the music comes back up
//
// A mixer without it (`mic_status` saying no `over`) is refused as `mixer`, and
// `GET /dj/mic` says whether this station has it (`talkOver`). It is refused
// as `speech` while the station's own voice is on air and as `break` when a
// pause-and-talk break is on air or may come under it. The limit is
// the same `mic.maxSeconds`, kept here, since there is no hold to run out.
//
// The station closes a mic by itself, and says why: its limit (the hold ran
// out), its audio stopped arriving for 300 ms (the spike's watchdog), no audio
// came within 5 s of opening, the socket dropped or stopped answering pings,
// or the mixer refused it. The rules are broadcast/mic-policy.ts.
//
// One mic at a time. While a mic is armed or open no autonomous talk starts
// (mic-state.ts, voice-policy.ts), and the track after a hold has no link.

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
import {
  micArmRequest, micCloseDue, MIC_DEPTHS, micHoldTurn, micOverDuck, MIC_TIMING,
  type MicArm, type MicCloseReason, type MicDepth, type MicTiming,
} from '../broadcast/mic-policy.js';
import { recordOperatorPress } from '../broadcast/operator-lines.js';
import { queue } from '../broadcast/queue.js';
import { ADMIN_AUTH_REQUIRED, requireAdmin } from '../middleware/auth.js';
import * as settings from '../settings.js';
import { readMicPassword } from '../settings/liquidsoap.js';
import { MIC_MAX_SECONDS_DEFAULT } from '../schemas/settings.js';
import { DEFAULTS } from '../settings/defaults.js';
import { envInt } from '../util/env.js';

export const router = express.Router();

/** The mixer's harbor port for the mic (radio.liq MIC_PORT). */
const MIC_PORT = envInt('LIQUIDSOAP_MIC_PORT', 7703, { max: 65_535 });
let timing: MicTiming = MIC_TIMING;

interface Session {
  holdId: string;
  ws: WebSocket;
  /** A talk-over: no hold, the DJ over the track on air. */
  over: boolean;
  depth: MicDepth;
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
  lastPingAt: number;
  lastPongAt: number;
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
    limitSec: mic?.maxSeconds ?? MIC_MAX_SECONDS_DEFAULT,
    ...micPublic(),
    ...(s ? { by: s.by.name, before: s.before, limitSecNow: s.limitSec, over: s.over, ...(s.over ? { depth: s.depth } : {}) } : {}),
    ...(s?.openedAt ? { until: new Date(s.openedAt + s.limitSec * 1000).toISOString() } : {}),
  };
}

router.get('/dj/mic', requireAdmin, async (_req, res) => {
  // Whether a console may offer talk-over here: the mic on, and a mixer that
  // takes it. Asked only when the mic is on, so a station without it costs no
  // telnet call per read.
  const talkOver = settings.get()?.mic?.enabled === true && (await mixerMic())?.over === true;
  // Read after the wait, so the state is the one now.
  res.json({ ...micView(), talkOver, depths: MIC_DEPTHS });
});

function send(ws: WebSocket, message: Record<string, unknown>) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
}

function sendState(s: Session) {
  send(s.ws, { type: 'state', ...micView() });
}

async function mixerMic(): Promise<{ enabled: boolean; holdOnAir: boolean; holdId: string; over?: boolean } | null> {
  try {
    const raw = await sendCommand('mic_status', 1000);
    const parsed = JSON.parse(raw.split('\n')[0]!.trim());
    return typeof parsed?.enabled === 'boolean' ? parsed : null;
  } catch {
    return null;
  }
}

async function arm(ws: WebSocket, by: Session['by'], ask: MicArm) {
  const mic = settings.get()?.mic;
  if (!mic?.enabled) return send(ws, { type: 'state', state: 'closed', reason: 'off' });
  if (session) {
    return send(ws, { type: 'state', state: session.ws === ws ? session.phase : 'busy', by: session.by.name });
  }
  const status = await mixerMic();
  // An older mixer answers no status, and one not restarted since the mic was
  // turned on has none built: refused, with the reason the console shows.
  if (!status?.enabled) return send(ws, { type: 'state', state: 'closed', reason: 'mixer' });
  // A mixer from before talk-over: the console asked for one, so it is refused,
  // never quietly turned into a break that stops the music.
  if (ask.over && status.over !== true) return send(ws, { type: 'state', state: 'closed', reason: 'mixer' });
  const holdId = randomBytes(8).toString('hex');
  const now = Date.now();
  const s: Session = {
    holdId, ws, by, over: ask.over, depth: ask.depth,
    phase: 'armed', limitSec: mic.maxSeconds, armedAt: now, openedAt: null,
    before: null, harbor: null, harborReady: false, pending: [], lastAudioAt: 0,
    lastPingAt: now, lastPongAt: now,
    timer: setInterval(() => void tick(), timing.pollMs), polling: false,
  };
  session = s;
  setMicState('armed');
  // An on-air press: the auto-return clock starts again (S19).
  queue.noteOperatorOnAir();
  if (s.over) return openOver(s);
  const armed = await queue.armMicHold(holdId, mic.maxSeconds);
  if (session !== s) {
    // Closed, dropped or expired while the hold was being armed: finish() may
    // have run before armMicHold recorded the hold, and found none to undo.
    // Undone now, or it airs as a silent break with nobody on the mic and
    // every later arm is refused as busy. (A no-op when finish() got it.)
    if (armed.ok) await queue.endMicHold(holdId);
    return;
  }
  if (!armed.ok) return finish(s, 'mixer');
  s.before = armed.before?.track?.title ?? null;
  queue.log('scheduler', `live mic armed${by.name ? ` by "${by.name}"` : ''}: on air at the change${s.before ? ` into "${s.before}"` : ''}`);
  sendState(s);
}

// A talk-over opens at once: the mixer takes its depth and its limit first,
// so the mic layer ducks to that depth as the harbor connects.
async function openOver(s: Session) {
  const refused = queue.micOverRefusal(s.limitSec);
  if (refused) return finish(s, refused);
  const ducking = settings.get()?.ducking ?? DEFAULTS.ducking;
  const p = micOverDuck(s.depth, { voice: Number(ducking.voice), intro: Number(ducking.intro) });
  const answer = (await sendCommand(`mic_over_open ${p} ${s.limitSec}`, 1000).catch(() => '')).trim();
  if (session !== s) {
    // Closed or dropped while the mixer was asked: undone, or its jingles
    // stay off until the limit.
    if (answer.startsWith('OK')) await sendCommand('mic_over_close', 1000).catch(() => '');
    return;
  }
  if (!answer.startsWith('OK')) return finish(s, 'mixer');
  // Asked again: a line may have reached the mixer during that wait. From here
  // to the open nothing awaits, so none can slip between.
  const late = queue.micOverRefusal(s.limitSec);
  if (late) return finish(s, late);
  queue.log('scheduler', `live mic over the music${s.by.name ? ` by "${s.by.name}"` : ''}: ${s.depth} duck (${p})`);
  open(s);
  queue.micOverOpens(s.limitSec);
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
  const due = micCloseDue(s.over ? { ...s, overLimitMs: s.limitSec * 1000 } : s, now, timing);
  if (due) {
    if (due === 'disconnected') s.ws.terminate();
    return finish(s, due);
  }
  if (now - s.lastPingAt >= timing.pingMs) {
    s.lastPingAt = now;
    try { s.ws.ping(); } catch { /* the close handler finishes it */ }
  }
  // A talk-over has no hold for the mixer to report: its limit is above.
  if (s.over) return;
  // The song the hold waits for can change (queue.ts resettleMicHold).
  const hold = s.phase === 'armed' ? queue.micHold() : null;
  const before = hold?.before?.track?.title ?? null;
  if (hold && before !== s.before) {
    s.before = before;
    sendState(s);
  }
  s.polling = true;
  const status = await mixerMic();
  s.polling = false;
  if (session !== s || !status) return;
  // The hold reached air, or left it without a close from here (its limit).
  const turn = micHoldTurn(s.phase, status, s.holdId);
  if (turn === 'open') open(s);
  else if (turn === 'limit') finish(s, 'limit');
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
    const password = await readMicPassword();
    if (session !== s) return;
    if (!password) return finish(s, 'mixer');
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
  if (s.over) {
    queue.micOverCloses();
    await sendCommand('mic_over_close', 1000).catch(() => '');
  } else await queue.endMicHold(s.holdId);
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
  ws.on('pong', () => {
    if (session?.ws === ws) session.lastPongAt = Date.now();
  });
  ws.on('message', (data: RawData, binary: boolean) => {
    if (binary) {
      if (session?.ws === ws) onAudio(session, Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      return;
    }
    let message: { type?: string; over?: unknown; depth?: unknown };
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (message.type === 'arm') void arm(ws, by, micArmRequest(message));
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

/** Test seam: shorter clocks for the heartbeat and the watchdogs. Applies to
 *  the next arm (its poll interval is set when it starts). */
export function _setMicTimingForTests(next: Partial<MicTiming> | null) {
  timing = next ? { ...MIC_TIMING, ...next } : MIC_TIMING;
}
