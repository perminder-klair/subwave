// The live mic between tracks (S20, routes/mic.ts): a DJ's own voice on air
// while the music holds at a track change.
//
// Pinned here:
//   * the socket takes a token with the mic scope, and nothing else: no
//     token, a token without the scope, and an unknown token are refused;
//   * the mic is off by default, and a mixer without the harbor refuses it;
//   * arming queues a hold ahead of the next track: the track the mixer holds
//     is taken back, the track after the break loses its link, scheduled talk
//     is dropped, no autonomous talk may start, and /state says `armed`;
//   * with nothing queued the hold goes to the mixer at once;
//   * the hold on air opens the mic: the audio is relayed into the harbor with
//     the station's own password, and the close ends the hold;
//   * the station closes a mic itself: audio that stops, a hold that ran to
//     its limit, and a dropped socket, each saying why;
//   * a close before the change takes the hold out of the mixer's queue.
//
// Driven over a real WebSocket against the real router, with the mixer's
// telnet and its harbor faked.
//
// Run: npm test -- live-mic

import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

// The mixer's telnet: a hold pending in dj_queue, and the one on air.
const mixerState = { built: true, pending: new Set<string>(), onAir: '' };
const commands: string[] = [];
const mixer = createServer(socket => socket.once('data', (data) => {
  const cmd = data.toString().trim();
  commands.push(cmd);
  const [verb, arg = ''] = cmd.split(' ');
  let answer = 'OK';
  if (verb === 'mic_status') {
    answer = JSON.stringify({ enabled: mixerState.built, holdOnAir: mixerState.onAir !== '', holdId: mixerState.onAir });
  } else if (verb === 'mic_hold_cancel') {
    answer = mixerState.pending.delete(arg) ? 'OK' : 'NOT_FOUND';
  } else if (verb === 'mic_hold_end') {
    answer = mixerState.onAir === arg ? 'OK' : 'NOT_ON_AIR';
    if (answer === 'OK') mixerState.onAir = '';
  }
  socket.end(`${answer}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));

// The mixer's harbor: what a SOURCE connection sends it.
let harborIn: Buffer[] = [];
let harborAnswer = 'HTTP/1.0 200 OK\r\n\r\n';
const harborSockets: Socket[] = [];
const harbor = createServer(socket => {
  harborSockets.push(socket);
  let answered = false;
  socket.on('data', (data) => {
    harborIn.push(data);
    if (!answered) {
      answered = true;
      socket.write(harborAnswer);
    }
  });
  socket.on('error', () => {});
});
await new Promise<void>(resolve => harbor.listen(0, '127.0.0.1', resolve));

const port = (s: ReturnType<typeof createServer>) => (s.address() as { port: number }).port;
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(port(mixer));
process.env.LIQUIDSOAP_MIC_PORT = String(port(harbor));
const root = createTempDir(join(tmpdir(), 'subwave-live-mic-'));
process.env.STATE_DIR = root;
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASS = 'password-for-tests';

const { queue } = await import('../src/broadcast/queue.js');
const settings = await import('../src/settings.js');
const { DEFAULTS } = await import('../src/settings/defaults.js');
const tokens = await import('../src/access/tokens.js');
const { autoVoiceAllowed } = await import('../src/broadcast/voice-policy.js');
const { micPassword } = await import('../src/settings/liquidsoap.js');
const { default: express } = await import('express');
const { attachMicSocket, router: micRouter, _micSessionForTests } = await import('../src/routes/mic.js');
const { router: publicRouter } = await import('../src/routes/public.js');
const { WebSocket } = await import('ws');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
q.runPickCycle = () => {};
q.handOverToCoast = () => {};
q._considerIdRotationRecovery = async () => {};
q.noteOperatorOnAir = () => {};
const handoffs: string[] = [];
q._writeHandoff = async (_file: string, uri: string) => {
  handoffs.push(uri);
  const id = /subwave_mic_id="([0-9a-f]+)"/.exec(uri)?.[1];
  if (id) mixerState.pending.add(id);
};
let takenBack: string[] = [];
q.takeBackForResend = async (r: any) => {
  takenBack.push(r.qid);
  r.sent = false;
  return 'ok';
};

const app = express();
app.use(express.json());
app.use(micRouter);
app.use(publicRouter);
const http = await listen(app);
attachMicSocket(http.server);
const wsUrl = `ws://127.0.0.1:${http.port}/dj/mic`;

async function token(scopes: ('read' | 'air' | 'mic' | 'admin')[]) {
  const { code } = tokens.createPairCode(scopes);
  const r = await tokens.redeemPairCode(code, `Desk ${scopes.join('+')}`);
  if (!r.ok) throw new Error(r.reason);
  return r.token;
}
const micToken = await token(['read', 'air', 'mic']);

type State = Record<string, any>;
interface Client { ws: InstanceType<typeof WebSocket>; states: State[]; next(pred: (s: State) => boolean, ms?: number): Promise<State> }

async function connect(bearer: string | null = micToken): Promise<Client> {
  const ws = new WebSocket(wsUrl, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });
  const states: State[] = [];
  const waiters: { pred: (s: State) => boolean; resolve: (s: State) => void }[] = [];
  ws.on('message', (data, binary) => {
    if (binary) return;
    const s = JSON.parse(data.toString());
    states.push(s);
    for (const w of [...waiters]) if (w.pred(s)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(s); }
  });
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
  const next = (pred: (s: State) => boolean, ms = 3000) => new Promise<State>((resolve, reject) => {
    const seen = states.find(pred);
    if (seen) { states.splice(states.indexOf(seen), 1); return resolve(seen); }
    const timer = setTimeout(() => reject(new Error(`no matching state; saw ${JSON.stringify(states)}`)), ms);
    waiters.push({ pred, resolve: (s) => { clearTimeout(timer); states.splice(states.indexOf(s), 1); resolve(s); } });
  });
  return { ws, states, next };
}

async function refusal(bearer: string | null): Promise<number> {
  const ws = new WebSocket(wsUrl, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });
  return new Promise((resolve) => {
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.once('open', () => { ws.close(); resolve(101); });
    ws.once('error', () => {});
  });
}

const row = (id: string, extra: Record<string, any> = {}) => ({
  qid: `q-${id}`,
  track: { id, title: `Song ${id}`, artist: 'Artist', duration: 200 },
  requestedBy: 'studio', operator: true, sent: false, ...extra,
});
const item = (qid: string) => queue.upcoming.find((i: any) => i.qid === qid) as any;
const publicMic = async () => ((await (await fetch(`${http.url}/state`)).json()) as any).mic;

const open: Client[] = [];
beforeEach(async () => {
  for (const c of open.splice(0)) c.ws.close();
  // Let a closed socket's own finish run before the next test sets up.
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(_micSessionForTests(), null, 'no mic left over from the test before');
  await settings.update({ mic: { enabled: true, maxSeconds: 30 } });
  mixerState.built = true;
  mixerState.pending.clear();
  mixerState.onAir = '';
  commands.length = 0;
  handoffs.length = 0;
  harborIn = [];
  harborAnswer = 'HTTP/1.0 200 OK\r\n\r\n';
  takenBack = [];
  queue.current = null;
  queue.upcoming = [row('A'), row('B', { introScript: 'Here comes B.' })] as any;
  q._pendingVoice = null;
});

after(async () => {
  for (const c of open.splice(0)) c.ws.close();
  for (const s of harborSockets) s.destroy();
  await http.close();
  await new Promise<void>(resolve => mixer.close(() => resolve()));
  await new Promise<void>(resolve => harbor.close(() => resolve()));
  await removeTempDir(root);
});

async function client(bearer?: string | null) {
  const c = await connect(bearer === undefined ? micToken : bearer);
  open.push(c);
  return c;
}

async function arm(c: Client) {
  c.ws.send(JSON.stringify({ type: 'arm' }));
  return c.next(s => s.state === 'armed' || s.state === 'closed');
}

test('only a token with the mic scope opens the socket', async () => {
  assert.equal(await refusal(null), 401, 'the admin password is never enough');
  assert.equal(await refusal(await token(['read', 'air'])), 403);
  assert.equal(await refusal('swt_nope_nope'), 401);
  assert.equal(await refusal(await token(['admin'])), 101, 'admin covers every scope');
  assert.equal(await refusal(micToken), 101);
});

test('the mic is off by default, and a mixer without the harbor refuses it', async () => {
  assert.equal(DEFAULTS.mic.enabled, false);
  await settings.update({ mic: { enabled: false } });
  const c = await client();
  assert.equal((await arm(c)).reason, 'off');
  await settings.update({ mic: { enabled: true } });
  mixerState.built = false;
  assert.equal((await arm(c)).reason, 'mixer', 'a mixer not restarted since the mic was turned on');
  assert.equal(handoffs.length, 0);
});

test('arming holds the next change: the held track comes back and loses its link', async () => {
  item('q-A').sent = true;
  item('q-A').introScript = 'Here comes A.';
  const c = await client();
  const armed = await arm(c);
  assert.equal(armed.state, 'armed');
  assert.equal(armed.before, 'Song A');
  assert.deepEqual(takenBack, ['q-A'], 'the track the mixer held is taken back');
  assert.ok(item('q-A').micHoldAhead);
  assert.equal(item('q-A').introScript, null, 'the host does not link into it');
  assert.equal(item('q-B').introScript, 'Here comes B.', 'the track after keeps its own');
  assert.equal(autoVoiceAllowed(), false, 'no autonomous talk while a mic is armed');
  assert.equal((await publicMic()).state, 'armed');
  assert.equal(handoffs.length, 0, 'the hold waits for the drain');
  assert.equal(await q.maybePushMicHold(item('q-B')), false, 'only ahead of its own track');
  assert.equal(await q.maybePushMicHold(item('q-A')), true);
  assert.match(handoffs[0]!, /^annotate:subwave_kind="mic-hold",subwave_mic_id="[0-9a-f]{16}",liq_cross_duration="1\.50":.*\/mic-hold\/[0-9a-f]{16}\.wav$/);
});

test('with nothing queued the hold goes to the mixer at once', async () => {
  queue.upcoming = [] as any;
  const c = await client();
  const armed = await arm(c);
  assert.equal(armed.state, 'armed');
  assert.equal(armed.before, null);
  assert.equal(handoffs.length, 1);
});

test('the hold on air opens the mic; the audio reaches the harbor; the close ends the hold', async () => {
  const c = await client();
  await arm(c);
  const holdId = _micSessionForTests()!.holdId;
  mixerState.onAir = holdId;
  const opened = await c.next(s => s.state === 'open');
  assert.equal(opened.limitSec, 30);
  assert.ok(Date.parse(opened.until) > Date.now() + 25_000);
  assert.equal((await publicMic()).state, 'open');
  assert.equal(autoVoiceAllowed(), false);
  const page = Buffer.from('OggS fake page');
  c.ws.send(page);
  await new Promise(resolve => setTimeout(resolve, 100));
  c.ws.send(page);
  await new Promise(resolve => setTimeout(resolve, 100));
  const sent = Buffer.concat(harborIn).toString('latin1');
  const auth = Buffer.from(`source:${await micPassword()}`).toString('base64');
  assert.ok(sent.startsWith(`SOURCE /mic HTTP/1.0\r\nAuthorization: Basic ${auth}\r\n`), sent.slice(0, 80));
  assert.equal(sent.split('OggS fake page').length - 1, 2, 'both pages relayed, in order');
  c.ws.send(JSON.stringify({ type: 'close' }));
  const closed = await c.next(s => s.state === 'closed');
  assert.equal(closed.reason, 'closed');
  assert.ok(commands.includes(`mic_hold_end ${holdId}`));
  assert.equal(mixerState.onAir, '', 'the next track starts');
  assert.equal(item('q-A').micHoldAhead, undefined);
  assert.equal((await publicMic()).state, 'idle');
  assert.equal(autoVoiceAllowed(), true);
});

test('audio that stops closes the mic within the watchdog', async () => {
  const c = await client();
  await arm(c);
  mixerState.onAir = _micSessionForTests()!.holdId;
  await c.next(s => s.state === 'open');
  c.ws.send(Buffer.from('OggS'));
  const started = Date.now();
  const closed = await c.next(s => s.state === 'closed');
  assert.equal(closed.reason, 'audio-stopped');
  assert.ok(Date.now() - started < 1_000, `closed after ${Date.now() - started} ms`);
  assert.equal(mixerState.onAir, '', 'the hold is ended, so the music comes back');
});

test('a hold that ran to its limit closes the mic as `limit`', async () => {
  const c = await client();
  await arm(c);
  mixerState.onAir = _micSessionForTests()!.holdId;
  await c.next(s => s.state === 'open');
  mixerState.onAir = '';
  assert.equal((await c.next(s => s.state === 'closed')).reason, 'limit');
});

test('a dropped socket closes the mic', async () => {
  const c = await client();
  await arm(c);
  const holdId = _micSessionForTests()!.holdId;
  mixerState.onAir = holdId;
  await c.next(s => s.state === 'open');
  c.ws.terminate();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(_micSessionForTests(), null);
  assert.ok(commands.includes(`mic_hold_end ${holdId}`));
});

test('a close before the change takes the hold out of the mixer\'s queue', async () => {
  queue.upcoming = [] as any;
  const c = await client();
  await arm(c);
  const holdId = _micSessionForTests()!.holdId;
  assert.ok(mixerState.pending.has(holdId));
  c.ws.send(JSON.stringify({ type: 'close' }));
  assert.equal((await c.next(s => s.state === 'closed')).reason, 'closed');
  assert.ok(commands.includes(`mic_hold_cancel ${holdId}`));
  assert.equal(mixerState.pending.has(holdId), false);
  assert.equal(commands.includes(`mic_hold_end ${holdId}`), false);
});

test('one mic at a time', async () => {
  const first = await client();
  await arm(first);
  const second = await client(await token(['mic']));
  second.ws.send(JSON.stringify({ type: 'arm' }));
  const busy = await second.next(s => s.state === 'busy');
  assert.equal(busy.by, 'Desk read+air+mic');
});
