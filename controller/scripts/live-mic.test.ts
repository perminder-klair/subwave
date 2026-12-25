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
//   * a close before the change takes the hold out of the mixer's queue, and
//     one the mixer already took for prefetch is skipped as it airs, never
//     left to air as a whole limit of silence;
//   * a close while the hold is still being armed undoes it, so nothing airs
//     and the next arm works;
//   * a console that stops answering pings is closed as `disconnected`;
//   * a controller restart undoes every hold left behind and frees the row
//     that waited behind one;
//   * a talk-over (`over: true`) opens at once with no hold, at the depth the
//     console named, closes at its limit, and gives the music back; a mixer
//     without it refuses it as `mixer`;
//   * automatic speech gives way to it at the handoff to the mixer (a line
//     still rendering, a held segment, a link at its change), operator speech
//     does not, and a bed already sent for a yielding link is taken back.
//
// Driven over a real WebSocket against the real router, with the mixer's
// telnet and its harbor faked.
//
// Run: npm test -- live-mic

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

// The mixer's telnet: a hold pending in dj_queue, one it already took for
// prefetch (out of dj_queue's visible lists), and the one on air.
// `deferred` is radio.liq's mic_hold_cancelled: a cancel that found nothing to
// take out is remembered, and that hold is skipped when it airs.
const mixerState = {
  built: true, pending: new Set<string>(), prefetched: new Set<string>(), deferred: new Set<string>(), onAir: '',
  // Talk-over: whether this mixer takes it, and the duck it was opened at.
  takesOver: true, over: null as string | null,
};
const commands: string[] = [];
const mixer = createServer(socket => socket.once('data', (data) => {
  const cmd = data.toString().trim();
  commands.push(cmd);
  const [verb, arg = ''] = cmd.split(' ');
  let answer = 'OK';
  if (verb === 'mic_status') {
    answer = JSON.stringify({
      enabled: mixerState.built, holdOnAir: mixerState.onAir !== '', holdId: mixerState.onAir,
      ...(mixerState.takesOver ? { over: true, overOnAir: mixerState.over !== null } : {}),
    });
  } else if (verb === 'mic_over_open') {
    if (!mixerState.takesOver) answer = 'ERROR: unknown command';
    else mixerState.over = cmd.slice(verb.length + 1);
  } else if (verb === 'mic_over_close') {
    mixerState.over = null;
  } else if (verb === 'mic_hold_cancel') {
    if (mixerState.onAir === arg) answer = 'ON_AIR';
    else if (mixerState.pending.delete(arg)) answer = 'OK';
    else {
      mixerState.deferred.add(arg);
      answer = 'DEFERRED';
    }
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
const { withOperatorPress } = await import('../src/broadcast/operator-lines.js');
const { micPassword } = await import('../src/settings/liquidsoap.js');
const { default: express } = await import('express');
const { attachMicSocket, router: micRouter, _micSessionForTests, _setMicTimingForTests } = await import('../src/routes/mic.js');
const { config } = await import('../src/config.js');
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
  // A hold cancelled before it reached dj_queue never airs as a break.
  if (id && !mixerState.deferred.has(id)) mixerState.pending.add(id);
};
let takenBack: string[] = [];
const takeBackNow = async (r: any) => {
  takenBack.push(r.qid);
  r.sent = false;
  return 'ok';
};
q.takeBackForResend = takeBackNow;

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

async function connect(bearer: string | null = micToken, { autoPong = true } = {}): Promise<Client> {
  const ws = new WebSocket(wsUrl, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {}, autoPong });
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
const until = async (pred: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

const open: Client[] = [];
beforeEach(async () => {
  for (const c of open.splice(0)) c.ws.close();
  // Let a closed socket's own finish run before the next test sets up.
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(_micSessionForTests(), null, 'no mic left over from the test before');
  await settings.update({ mic: { enabled: true, maxSeconds: 30 } });
  mixerState.built = true;
  mixerState.pending.clear();
  mixerState.prefetched.clear();
  mixerState.deferred.clear();
  mixerState.onAir = '';
  mixerState.takesOver = true;
  mixerState.over = null;
  _setMicTimingForTests(null);
  commands.length = 0;
  handoffs.length = 0;
  harborIn = [];
  harborAnswer = 'HTTP/1.0 200 OK\r\n\r\n';
  takenBack = [];
  q.takeBackForResend = takeBackNow;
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

async function client(bearer?: string | null, opts?: { autoPong?: boolean }) {
  const c = await connect(bearer === undefined ? micToken : bearer, opts);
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
  // The audio watchdog is the next test's: here a busy machine's pause between
  // the pages must not close the mic before the test does.
  _setMicTimingForTests({ stallMs: 60_000 });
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
  const relayed = () => Buffer.concat(harborIn).toString('latin1').split('OggS fake page').length - 1;
  c.ws.send(page);
  await until(() => relayed() === 1);
  c.ws.send(page);
  await until(() => relayed() === 2);
  const sent = Buffer.concat(harborIn).toString('latin1');
  const auth = Buffer.from(`source:${await micPassword()}`).toString('base64');
  assert.ok(sent.startsWith(`SOURCE /mic HTTP/1.0\r\nAuthorization: Basic ${auth}\r\n`), sent.slice(0, 80));
  assert.equal(relayed(), 2, 'both pages relayed, in order');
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
  // Sooner than the no-audio watchdog (5 s), so only the drop can have closed it.
  await until(() => _micSessionForTests() === null, 2_000);
  // The session clears before the mixer is told, so the command is waited for too.
  await until(() => commands.includes(`mic_hold_end ${holdId}`), 2_000);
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

test('a hold the mixer already took is cancelled for its air time, never ended or left to air', async () => {
  queue.upcoming = [] as any;
  const c = await client();
  await arm(c);
  const holdId = _micSessionForTests()!.holdId;
  // The mixer popped it for prefetch: out of dj_queue's visible lists.
  mixerState.pending.delete(holdId);
  mixerState.prefetched.add(holdId);
  c.ws.send(JSON.stringify({ type: 'close' }));
  assert.equal((await c.next(s => s.state === 'closed')).reason, 'closed');
  assert.ok(commands.includes(`mic_hold_cancel ${holdId}`));
  assert.equal(commands.includes(`mic_hold_end ${holdId}`), false, 'nothing on air to end');
  assert.equal(queue.micHold(), null);
  assert.ok(existsSync(join(root, 'mic-hold', `${holdId}.wav`)), 'the file stays for the mixer to play out');
  assert.equal((await arm(c)).state, 'armed', 'the next arm works');
});

for (const [label, queued] of [['ahead of a track', true], ['with nothing queued', false]] as const) {
  test(`a close while the hold is still being armed undoes it (${label})`, async () => {
    if (!queued) queue.upcoming = [] as any;
    else item('q-A').sent = true;
    // The take-back is slow, so the close lands while armMicHold runs.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    q.takeBackForResend = async (r: any) => { await gate; return takeBackNow(r); };
    if (!queued) {
      const write = q._writeHandoff;
      q._writeHandoff = async (...args: any[]) => { await gate; return write(...args); };
      setTimeout(() => { q._writeHandoff = write; }, 2_000).unref();
    }
    const c = await client();
    c.ws.send(JSON.stringify({ type: 'arm' }));
    await until(() => _micSessionForTests() !== null);
    const holdId = _micSessionForTests()!.holdId;
    c.ws.send(JSON.stringify({ type: 'close' }));
    assert.equal((await c.next(s => s.state === 'closed')).reason, 'closed');
    release();
    await until(() => queue.micHold() === null && commands.includes(`mic_hold_cancel ${holdId}`));
    assert.equal(mixerState.pending.has(holdId), false, 'no hold left in the mixer');
    assert.equal(queue.upcoming.some((i: any) => i.micHoldAhead), false, 'no row waits behind a hold');
    assert.equal(autoVoiceAllowed(), true);
    q.takeBackForResend = takeBackNow;
    assert.equal((await arm(c)).state, 'armed', 'the next arm is not refused as busy');
  });
}

test('a console that stops answering pings is closed as disconnected', async () => {
  _setMicTimingForTests({ pingMs: 50, pongDeadlineMs: 300 });
  const quiet = await client(undefined, { autoPong: false });
  await arm(quiet);
  const holdId = _micSessionForTests()!.holdId;
  await until(() => _micSessionForTests() === null, 2_000);
  // The session clears before the mixer is told, so the cancel is waited for too (#2702).
  await until(() => commands.includes(`mic_hold_cancel ${holdId}`), 2_000);
  assert.ok(commands.includes(`mic_hold_cancel ${holdId}`));
  assert.equal(autoVoiceAllowed(), true, 'the host may talk again');

  // A console that does answer has its pongs counted: the deadline moves on.
  // When the deadline falls is micCloseDue's, pinned in mic-policy.test.ts; a
  // wall-clock wait here broke on a busy machine, whose stalled ticks outran
  // a deadline only one poll interval long (#2577).
  _setMicTimingForTests({ pingMs: 50, pongDeadlineMs: 60_000 });
  const live = await client();
  await arm(live);
  const armedAt = _micSessionForTests()!.lastPongAt;
  await until(() => (_micSessionForTests()?.lastPongAt ?? 0) > armedAt, 2_000);
  assert.equal(_micSessionForTests()?.phase, 'armed');
});

test('a restart undoes the holds left behind and frees the row that waited behind one', async () => {
  const dir = join(root, 'mic-hold');
  mkdirSync(dir, { recursive: true });
  const fresh = 'aaaaaaaaaaaaaaaa';
  const stale = 'bbbbbbbbbbbbbbbb';
  for (const id of [fresh, stale]) writeFileSync(join(dir, `${id}.wav`), 'RIFF');
  writeFileSync(join(dir, 'notes.wav'), 'not ours');
  const hourAndMore = (Date.now() - 2 * 60 * 60_000) / 1000;
  utimesSync(join(dir, `${stale}.wav`), hourAndMore, hourAndMore);
  utimesSync(join(dir, 'notes.wav'), hourAndMore, hourAndMore);
  mixerState.pending.add(fresh);
  mixerState.onAir = stale;
  const now = new Date().toISOString();
  writeFileSync(config.queue.file, JSON.stringify({
    upcoming: [{ ...row('C'), queuedAt: now, micHoldAhead: fresh }, { ...row('D'), queuedAt: now }],
    current: null,
    history: [],
  }));
  q._micHold = null;
  queue.recover();
  assert.equal(item('q-C').micHoldAhead, undefined, 'the row is free to move');
  await until(() => commands.includes(`mic_hold_end ${stale}`) && commands.includes(`mic_hold_cancel ${fresh}`));
  assert.equal(mixerState.pending.has(fresh), false, 'the queued hold is taken out');
  assert.equal(mixerState.onAir, '', 'the hold on air is ended, so the music comes back');
  await until(() => !existsSync(join(dir, `${stale}.wav`)));
  assert.ok(existsSync(join(dir, 'notes.wav')), 'a file the controller did not write stays');
});

test('the relay never invents a password the mixer does not hold', async () => {
  const { rmSync } = await import('node:fs');
  const { LIQ_MIC_PASSWORD_PATH } = await import('../src/settings/liquidsoap.js');
  const c = await client();
  await arm(c);
  rmSync(LIQ_MIC_PASSWORD_PATH);
  mixerState.onAir = _micSessionForTests()!.holdId;
  await c.next(s => s.state === 'open');
  c.ws.send(Buffer.from('OggS'));
  assert.equal((await c.next(s => s.state === 'closed')).reason, 'mixer');
  assert.equal(existsSync(LIQ_MIC_PASSWORD_PATH), false);
  await micPassword();
});

// ------------------------------------------------------------- talk-over

async function talkOver(c: Client, depth?: string) {
  c.ws.send(JSON.stringify({ type: 'arm', over: true, ...(depth ? { depth } : {}) }));
  return c.next(s => s.state === 'open' || s.state === 'closed' || s.state === 'armed');
}
const adminAuth = { authorization: `Basic ${Buffer.from('admin:password-for-tests').toString('base64')}` };

test('a talk-over opens at once over the track on air, and the close gives the music back', async () => {
  _setMicTimingForTests({ stallMs: 60_000 });
  await settings.update({ ducking: { voice: 0.22, intro: 0.3 } });
  const c = await client();
  const opened = await talkOver(c, 'deep');
  assert.equal(opened.state, 'open', 'no armed step: nothing waits for a change');
  assert.equal(opened.over, true);
  assert.equal(opened.depth, 'deep');
  assert.equal(mixerState.over, '0.11 30', 'half the voice duck, for the mic\'s limit');
  assert.equal(handoffs.length, 0, 'no hold is queued');
  assert.deepEqual(takenBack, [], 'the queue is left alone');
  assert.equal(autoVoiceAllowed(), false, 'no autonomous talk while it is open');
  assert.equal((await publicMic()).state, 'open');
  c.ws.send(Buffer.from('OggS fake page'));
  await until(() => Buffer.concat(harborIn).toString('latin1').includes('OggS fake page'));
  c.ws.send(JSON.stringify({ type: 'close' }));
  assert.equal((await c.next(s => s.state === 'closed')).reason, 'closed');
  assert.equal(mixerState.over, null, 'the mixer was told it closed');
  assert.equal(commands.some(cmd => cmd.startsWith('mic_hold')), false, 'no hold to end');
  assert.equal(autoVoiceAllowed(), true);
});

test('a talk-over\'s depth: Normal is the voice duck, Light the link duck, an unknown one Normal', async () => {
  await settings.update({ ducking: { voice: 0.22, intro: 0.3 } });
  for (const [depth, want] of [[undefined, '0.22'], ['normal', '0.22'], ['light', '0.3'], ['loud', '0.22']] as const) {
    const c = await client();
    assert.equal((await talkOver(c, depth)).state, 'open');
    assert.equal(mixerState.over, `${want} 30`, String(depth));
    c.ws.send(JSON.stringify({ type: 'close' }));
    await c.next(s => s.state === 'closed');
  }
});

// The queue's voice seams, faked for one test: `aired` is what reached the
// mixer, and `beforeWrite` is honoured as airVoice honours it.
async function withVoice(fn: (aired: string[]) => Promise<void>) {
  const real = { speak: q._speak, air: q._airVoice, spoken: q.onSpoken };
  const aired: string[] = [];
  q._speak = async () => clip;
  q._airVoice = async (_file: string, _wav: string, text: string, _gain: number, opts: any = {}) => {
    if (opts.beforeWrite && !opts.beforeWrite()) return null;
    aired.push(text);
    return { voiceId: 'v', clipMs: 1, aired: Promise.resolve(null) };
  };
  q.onSpoken = async () => true;
  try { await fn(aired); } finally {
    q._speak = real.speak;
    q._airVoice = real.air;
    q.onSpoken = real.spoken;
    q._pendingVoice = null;
  }
}
const clip = join(root, 'line.wav');
writeFileSync(clip, 'not really a wav');
const closeMic = async (c: Client) => {
  c.ws.send(JSON.stringify({ type: 'close' }));
  await c.next(s => s.state === 'closed');
};

test('a link yields only at its change: a talk-over closed before it costs nothing', async () => {
  await withVoice(async (aired) => {
    const link = { introScript: 'Here comes A.', introWav: clip, introKind: 'link', operator: false, requestedBy: null };
    queue.upcoming = [row('A', link)] as any;
    let c = await client();
    assert.equal((await talkOver(c)).state, 'open');
    assert.equal(item('q-A').introScript, 'Here comes A.', 'kept as the mic opens');
    await closeMic(c);
    await q.airIntro(item('q-A'));
    assert.deepEqual(aired, ['Here comes A.']);

    queue.upcoming = [row('B', { ...link, introScript: 'Here comes B.' })] as any;
    c = await client();
    await talkOver(c);
    await q.airIntro(item('q-B'));
    assert.equal(item('q-B').introAired, true, 'spent');
    await closeMic(c);
    await q.airIntro(item('q-B'));
    assert.deepEqual(aired, ['Here comes A.'], 'never over the DJ, nor late once the mic closed');

    queue.upcoming = [row('C', { ...link, introScript: 'Asked by hand.', introByOperator: true })] as any;
    c = await client();
    await talkOver(c);
    await q.airIntro(item('q-C'));
    assert.equal(aired.at(-1), 'Asked by hand.', 'a manual trigger is exempt');
    await closeMic(c);
  });
});

test('a segment still rendering as a talk-over opens never airs over the DJ, an operator\'s does', async () => {
  await withVoice(async (aired) => {
    let release!: () => void;
    q._speak = () => new Promise<string>(resolve => { release = () => resolve(clip); });
    const said = queue.announce('The weather tonight.', 'weather');
    await until(() => !!release);
    const c = await client();
    await talkOver(c);
    release();
    assert.equal((await said).accepted, false);
    assert.deepEqual(aired, []);

    q._speak = async () => clip;
    const persona = { id: 'p', name: 'Host' } as any;
    const exchange = await queue.deliverExchange([{ persona, text: 'One.' }, { persona, text: 'Two.' }], 'banter');
    assert.deepEqual(exchange, { accepted: false, reason: 'boundary-taken' });
    assert.deepEqual(aired, []);
    const pressed = await withOperatorPress({ action: 'say' }, () => queue.announce('Say this now.', 'dj-speak'));
    assert.equal(pressed.accepted, true);
    assert.deepEqual(aired, ['Say this now.']);
    await closeMic(c);
  });
});

test('a held segment keeps its slot while a talk-over is open, and airs at the next change', async () => {
  await withVoice(async (aired) => {
    queue.upcoming = [] as any;
    queue.holdForNextTrack('station-id', [{ text: 'You are listening.', wavPath: clip, persona: null, meta: {} }], { noClockClaim: true });
    const c = await client();
    await talkOver(c);
    await q.airPendingVoice(null);
    assert.deepEqual(aired, []);
    assert.ok(q._pendingVoice, 'postponed, not dropped');
    await closeMic(c);
    await q.airPendingVoice(null);
    assert.deepEqual(aired, ['You are listening.']);
  });
});

test('a bed sent for the next link is taken back when its change may come under a talk-over', async () => {
  const bedded = { sent: true, bedded: true, bedVoiceMs: 5000, introScript: 'Link.', introKind: 'link', operator: false, requestedBy: null };
  queue.upcoming = [row('Z', bedded)] as any;
  let c = await client();
  await talkOver(c);
  await until(() => takenBack.length === 1);
  assert.deepEqual(takenBack, ['q-Z']);
  assert.equal(item('q-Z').introScript, 'Link.', 'the link itself stays');
  await closeMic(c);

  takenBack.length = 0;
  queue.upcoming = [row('Y', bedded)] as any;
  const remaining = q.remainingSecOnAir;
  q.remainingSecOnAir = () => 120;
  try {
    c = await client();
    await talkOver(c);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(takenBack, [], 'its change is past the limit');
    await closeMic(c);
  } finally {
    q.remainingSecOnAir = remaining;
  }
});

test('a talk-over is refused over a pause-and-talk break already with the mixer', async () => {
  q._pendingVoice = { kind: 'segment', clips: [], t: Date.now(), pauseTalk: true, pauseId: 'x', pauseArmedAt: Date.now() };
  try {
    const c = await client();
    const refused = await talkOver(c);
    assert.equal(refused.state, 'closed');
    assert.equal(refused.reason, 'break');
    assert.equal(mixerState.over, null);
    assert.equal(_micSessionForTests(), null);
  } finally {
    q._pendingVoice = null;
  }
});

test('a talk-over closes at the mic\'s limit, with no hold to run out', async () => {
  const c = await client();
  await talkOver(c);
  _micSessionForTests()!.openedAt = Date.now() - 31_000;
  assert.equal((await c.next(s => s.state === 'closed')).reason, 'limit');
  assert.equal(mixerState.over, null);
});

test('a mixer without talk-over refuses it, and still takes a break between tracks', async () => {
  mixerState.takesOver = false;
  const c = await client();
  const refused = await talkOver(c);
  assert.equal(refused.state, 'closed');
  assert.equal(refused.reason, 'mixer', 'never turned into a break that stops the music');
  assert.equal(_micSessionForTests(), null);
  assert.equal((await arm(c)).state, 'armed');
});

test('GET /dj/mic says whether this station takes a talk-over', async () => {
  const read = async () => (await (await fetch(`${http.url}/dj/mic`, { headers: adminAuth })).json()) as any;
  assert.equal((await read()).talkOver, true);
  assert.deepEqual((await read()).depths, ['light', 'normal', 'deep']);
  mixerState.takesOver = false;
  assert.equal((await read()).talkOver, false);
  await settings.update({ mic: { enabled: false } });
  mixerState.takesOver = true;
  assert.equal((await read()).talkOver, false, 'the mic off: no talk-over either');
});
