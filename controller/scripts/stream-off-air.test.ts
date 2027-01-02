// Stop stream freezes the programme and Start stream resumes the same track
// (radio.liq, IDLE GATE), so off air the controller must treat it as an idle
// pause: the track's clock stops, the DJ writes nothing that would pile up in
// the mixer and air back to back on resume, and a skip or fade is refused
// rather than reported done. The audio side is scripts/liquidsoap-off-air.py;
// the mixer source is pinned at the end.
//
// Run: npm test -- stream-off-air

import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const commands: string[] = [];
// What the mixer says; anything unlisted is OK.
let replies: Record<string, string> = {};
// Commands that land but whose answer is lost.
const lost = new Set<string>();
const mixer = createServer(socket => socket.once('data', data => {
  const command = data.toString().trim();
  commands.push(command);
  if (lost.has(command)) { socket.resetAndDestroy(); return; }
  socket.end(`${replies[command.split(' ')[0]!] ?? 'OK'}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const address = mixer.address();
if (!address || typeof address === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(address.port);
const root = createTempDir(join(tmpdir(), 'subwave-off-air-'));
process.env.STATE_DIR = root;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { config } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const listeners = await import('../src/broadcast/listeners.js');
const { queue } = await import('../src/broadcast/queue.js');
const control = await import('../src/broadcast/liquidsoap-control.js');
const { router: requestRouter } = await import('../src/routes/request.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: stationRouter } = await import('../src/routes/settings/station.js');

await settings.load();
const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
let commits = 0;
q.commitBeforeSkip = async () => { commits++; return { pending: false, committed: false, waitedMs: 0 }; };

const app = express();
app.use(express.json());
app.use(djRouter);
app.use(stationRouter);
app.use(requestRouter);
const http = await listen(app);

after(async () => {
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

async function post(path: string, body?: unknown) {
  const res = await fetch(`${http.url}${path}`, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}

const START = Date.parse('2026-12-01T12:00:00.000Z');
const MIN = 60_000;

beforeEach(() => {
  commands.length = 0;
  replies = {};
  lost.clear();
  commits = 0;
  q._fade = null;
  listeners.setStreamOffAir(false);
  listeners.setStreamIdle(false);
  queue.upcoming = [];
  queue.current = {
    track: { id: 'A', title: 'Song A', artist: 'Artist', duration: 600 },
    startedAt: new Date(START).toISOString(),
    source: 'ai',
  } as any;
  writeFileSync(config.liquidsoap.nowPlayingFile, JSON.stringify({
    title: 'Song A', artist: 'Artist', album: '', subsonic_id: 'A', filename: '/tmp/A.mp3', timestamp: START / 1000,
  }));
});

test('Stop stream shuts the DJ gate and Start stream opens it', async () => {
  assert.equal(listeners.djCallsAllowed(), true);
  assert.equal((await post('/stream-stop')).status, 200);
  assert.deepEqual(commands, ['stream_off']);
  assert.equal(listeners.djCallsAllowed(), false, 'speech written off air would air back to back on resume');
  assert.ok(queue.current!.pausedAt, 'the frozen track\'s clock has stopped');
  assert.equal((await post('/stream-start')).status, 200);
  assert.equal(listeners.djCallsAllowed(), true);
  assert.equal(queue.current!.pausedAt, undefined);
});

test('the time off air is not time the track has played', () => {
  queue.noteStreamStopped(START + 2 * MIN);
  queue.noteStreamStarted({ idle: false }, START + 62 * MIN);
  assert.equal(queue.current!.pausedMs, 60 * MIN);
  assert.equal(queue.current!.startedAt, new Date(START).toISOString(), 'the raw air time stays');
});

test('off air and an idle pause overlap as one frozen span, whichever ends last', () => {
  // The idle gate opens while still off air.
  queue.noteIdlePauseStart(START + 2 * MIN);
  queue.noteStreamStopped(START + 5 * MIN);
  queue.noteIdlePauseEnd(8 * MIN, START + 10 * MIN);
  assert.ok(queue.current!.pausedAt, 'still frozen: off air');
  queue.noteStreamStarted({ idle: false }, START + 20 * MIN);
  assert.equal(queue.current!.pausedMs, 18 * MIN);

  // The stream comes back into an idle pause.
  delete queue.current!.pausedMs;
  queue.noteStreamStopped(START + 30 * MIN);
  queue.noteStreamStarted({ idle: true }, START + 40 * MIN);
  assert.ok(queue.current!.pausedAt, 'still frozen: idle');
  queue.noteIdlePauseEnd(0, START + 45 * MIN);
  assert.equal(queue.current!.pausedMs, 15 * MIN);
});

test('a second Start stream, with nothing stopped, moves no clock', () => {
  queue.noteStreamStarted({ idle: false }, START + 5 * MIN);
  assert.equal(queue.current!.pausedMs, undefined);
});

test('a live idle gate at boot does not drop the pause of a station still off air', () => {
  queue.current!.pausedAt = new Date(START + MIN).toISOString();
  queue.noteStreamStopped(START + 9 * MIN);
  queue.clearStaleIdlePause();
  assert.equal(queue.current!.pausedAt, new Date(START + MIN).toISOString(), 'the recovered stamp is kept');
});

test('a new track proves the mixer is playing, so a stale off-air flag goes', () => {
  queue.noteStreamStopped();
  q.lastSeenKey = null;
  queue.onTrackStarted({ title: 'Song B', artist: 'Artist', subsonic_id: 'B', timestamp: Math.floor(Date.now() / 1000) } as any);
  assert.equal(listeners.isStreamOffAir(), false);
});

test('the song put back by Start stream is the same play, not a new one', () => {
  q.lastSeenKey = null;
  const np = { title: 'Song A', artist: 'Artist', subsonic_id: 'A', timestamp: START / 1000 } as any;
  queue.onTrackStarted(np);
  const playing = queue.current;
  const plays = queue.history.length;
  queue.noteStreamStopped();
  queue.onTrackStarted(null);
  queue.noteStreamStarted({ idle: false });
  queue.onTrackStarted(np);
  assert.equal(queue.current, playing);
  assert.equal(queue.history.length, plays);
});

test('off air, a skip or fade is refused before anything is committed or sent', async () => {
  await post('/stream-stop');
  rmSync(config.liquidsoap.nowPlayingFile);
  commands.length = 0;
  for (const body of [undefined, { expectId: 'A' }]) {
    const skipped = await post('/dj/skip', body);
    assert.equal(skipped.status, 409);
    assert.equal(skipped.body.reason, 'programme-paused');
    const faded = await post('/dj/fade', body);
    assert.equal(faded.status, 409);
    assert.equal(faded.body.reason, 'programme-paused');
    assert.match(faded.body.error, /nothing faded/);
  }
  assert.equal(commits, 0);
  assert.deepEqual(commands, []);
});

test('the mixer\'s own PAUSED refuses a pause the controller does not know of', async () => {
  replies = { skip: 'PAUSED', fade_out: 'PAUSED' };
  queue.current!.startedAt = new Date().toISOString();
  const skipped = await post('/dj/skip');
  assert.equal(skipped.status, 409);
  assert.equal(skipped.body.reason, 'programme-paused');
  const faded = await post('/dj/fade');
  assert.equal(faded.status, 409);
  assert.equal(faded.body.reason, 'programme-paused');
  assert.equal(queue.fadeOnAir(), null, 'no fade is remembered');
  replies = {};
  assert.equal((await post('/dj/skip')).status, 200, 'and OK still skips');
});

test('a Stop stream whose answer was lost still shuts the gate when the mixer says off', async () => {
  lost.add('stream_off');
  replies = { stream_status: 'off' };
  assert.equal((await post('/stream-stop')).status, 200);
  assert.equal(listeners.djCallsAllowed(), false);
  assert.ok(queue.current!.pausedAt);

  lost.add('stream_on');
  replies = { stream_status: 'on' };
  assert.equal((await post('/stream-start')).status, 200);
  assert.equal(listeners.djCallsAllowed(), true);
  assert.equal(queue.current!.pausedAt, undefined);
});

test('and is a failure that changes nothing when the mixer is still on air or does not say', async () => {
  lost.add('stream_off');
  for (const status of ['on', '']) {
    replies = { stream_status: status };
    assert.equal((await post('/stream-stop')).status, 500);
    assert.equal(listeners.isStreamOffAir(), false);
    assert.equal(queue.current!.pausedAt, undefined);
  }
});

test('only a mixer that answers off is off air: a booting one closes telnet unanswered', async () => {
  replies = { stream_status: 'off' };
  assert.equal(await control.streamState(), 'off');
  replies = { stream_status: 'on' };
  assert.equal(await control.streamState(), 'on');
  replies = { stream_status: '' };
  assert.equal(await control.streamState(), null);
  lost.add('stream_status');
  await assert.rejects(control.streamState());
  const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
  assert.match(server, /if \(await streamState\(\)\.catch\(\(\) => null\) === 'off'\) queue\.noteStreamStopped\(\)/);
});

test('a mixer restart clears off air once it has landed, not while it can still fail', async () => {
  queue.noteStreamStopped();
  let up = true;
  let offAirWhileUp: boolean | null = null;
  control._setMixerReachableForTests(() => {
    if (up) { offAirWhileUp = listeners.isStreamOffAir(); up = false; return true; }
    return false;
  });
  try {
    await control.restartLiquidsoap();
  } finally {
    control._setMixerReachableForTests(null);
  }
  assert.equal(offAirWhileUp, true);
  assert.equal(listeners.isStreamOffAir(), false);
});

test('an idle pause refuses a skip, a fade and a speech stop the same way, before asking the mixer', async () => {
  listeners.setStreamIdle(true);
  // Close to its end, a fade would otherwise be refused as `ending`.
  queue.current!.startedAt = new Date(Date.now() - 598_000).toISOString();
  for (const path of ['/dj/skip', '/dj/fade', '/dj/speech/stop']) {
    const res = await post(path);
    assert.equal(res.status, 409);
    assert.equal(res.body.reason, 'programme-paused', path);
  }
  assert.deepEqual(commands, []);
});

test('a request off air is not told to tune in', async () => {
  queue.noteStreamStopped();
  const off = await post('/request', { text: 'play something warm', name: 'Sam' });
  assert.equal(off.status, 503);
  assert.match(off.body.message, /off air/);
  queue.noteStreamStarted({ idle: false });
  listeners.setStreamIdle(true);
  const idle = await post('/request', { text: 'play something warm', name: 'Sam' });
  assert.equal(idle.status, 503);
  assert.match(idle.body.message, /tuned in/);
});

test('radio.liq: off air is the idle gate over a clock that keeps running, and PAUSED is its answer', () => {
  const liq = readFileSync(new URL('../../liquidsoap/radio.liq', import.meta.url), 'utf8');
  assert.match(liq, /def programme_paused\(\) =\s+idle_mode\(\) or not stream_on\(\)\s+end/);
  assert.equal(liq.match(/not idle_mode\(\) and|stream_on\(\) and/g), null, 'no second copy of the check');
  assert.match(liq, /\[\(\{programme_paused\(\)\}, idle_silence\), \(\{true\}, radio\)\]/);
  // It overlaps the real outputs at both ends, and is never built on air.
  assert.match(liq, /def stream_down\(\) =\s+if stream_on\(\) then\s+keepalive = output\.dummy\(id="keepalive", fallible=true, radio\)[\s\S]*?fn\(\)/);
  assert.match(liq, /def stream_up\(\) =[\s\S]*?make_stream_outputs\(\)[\s\S]*?keepalive_off\(\)/);
  assert.equal(liq.match(/output\.dummy\(/g)?.length, 1);
  const command = (name: string) => liq.slice(liq.indexOf(`  "${name}",\n`)).split('\n)')[0]!;
  assert.match(command('skip'), /if programme_paused\(\) then[\s\S]*?"PAUSED"\s+else/);
  assert.match(command('fade_out'), /elsif programme_paused\(\) then\s+"PAUSED"/);
  assert.match(command('stream_off'), /cancel_fade_out\(\)[\s\S]*stream_down\(\)/);
  // now-playing comes back before the gate opens: on_meta writes in the same temp dir.
  assert.match(liq, /def stream_up\(\) =[\s\S]*?write_now_playing\(\)[\s\S]*?stream_on := true/);
});

test('radio.liq: every handoff poll is guarded and reads through the one reader', () => {
  const liq = readFileSync(new URL('../../liquidsoap/radio.liq', import.meta.url), 'utf8');
  for (const file of ['next.txt', 'jingle-now.txt', 'say.txt', 'intro.txt', 'sfx.txt']) {
    assert.ok(liq.includes(`= take_handoff("${file}")`), `${file} is read by take_handoff`);
    assert.match(liq, new RegExp(`thread\\.run\\(every=[\\d.]+, handoff_poll\\("${file.replace('.', '\\.')}", poll_\\w+\\)\\)`));
    // Flow gates inspect next and speech clips without consuming them.
    // Only take_handoff may remove the file.
    const directReads = liq.split(`file.contents("#{state_dir}/${file}")`).length - 1;
    assert.equal(directReads, file === 'jingle-now.txt' ? 0 : 1, `${file} has no unexpected reader`);
    if (['say.txt', 'intro.txt', 'sfx.txt'].includes(file)) {
      const take = file === 'say.txt' ? 'say' : file.split('.')[0];
      assert.ok(liq.includes(`clip_sec = jingle_duration(string.trim(file.contents("#{state_dir}/${file}")))`));
      assert.ok(liq.includes(`contents = take_${take}()`));
    }
    if (file === 'next.txt') {
      assert.match(liq, /def poll_queue\(\) =[\s\S]*?raw = string\.trim\(file\.contents\("#\{state_dir\}\/next\.txt"\)\)[\s\S]*?if occurrence == "" or \(not bed_on_air\(\) and not pause_talk_on_air\(\)\) then\s+contents = take_next\(\)/);
    }
  }
  assert.match(liq, /voice_until := max\(voice_until\(\), now \+ min\(dur, VOICE_GATE_MAX_SEC\) \+ 2\.\)/);
});
