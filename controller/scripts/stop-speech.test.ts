// Stop speech (#2759; `speech_stop` in radio.liq, the rig is
// scripts/liquidsoap-stop-speech.py). What regresses here does so on air:
//
//  - A stop marks the line on air as cut, with the length that aired, takes it
//    out of the DJ's prompts and every listener's feed, and ends its voice
//    window early.
//  - A line stopped before its first word is booked nowhere.
//  - The rest of an exchange is never written, delivered line by line or as one
//    batch, and a press between two speakers still stops it.
//  - The next segment waits about a second, not the stopped clip's length.
//  - Nothing being said, an older mixer and an idle pause each refuse with their
//    own reason and change nothing.
//  - A stopped handoff is settled, so it holds back no later segment.
//
// Driven over HTTP against the real dj router and the real voice serialiser,
// with a fake mixer that takes the handoff files, writes the start marker and
// answers telnet.
//
// Run: npm test -- stop-speech

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const commands: string[] = [];
let stopReply: 'speech' | 'ERROR: unknown command, type "help" to get a list of commands.' = 'speech';
/** The clips the fake mixer holds, the first of them on air. */
let playing: string[] = [];
/** An earlier stop is still fading. */
let fading = false;
const mixer = createServer(socket => socket.once('data', data => {
  const cmd = data.toString().trim();
  commands.push(cmd);
  let reply = 'OK';
  if (cmd.startsWith('speech_stop')) {
    reply = stopReply !== 'speech' ? stopReply : fading ? 'BUSY' : playing.length ? 'OK' : 'IDLE';
    if (reply === 'OK') playing = [];
  }
  socket.end(`${reply}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-stop-speech-'));
process.env.STATE_DIR = root;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { config } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const listeners = await import('../src/broadcast/listeners.js');
const { withheldFromPrompts } = await import('../src/broadcast/prompt-memory.js');
const { queue } = await import('../src/broadcast/queue.js');
const { resetVoiceMarkers } = await import('../src/broadcast/queue/voice-marker.js');
const { voiceBusy } = await import('../src/broadcast/queue/voice-io.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: publicRouter } = await import('../src/routes/public.js');

await settings.load();
const q = queue as any;
q.persist = () => {};
const CLIP_MS = 8_000;
const wav = join(root, 'line.wav');
await writeSilentWav(wav, CLIP_MS);
q._speak = async () => wav;

// The mixer's side of the files: take a handoff, and say when a clip starts.
// `silent` takes the file and starts nothing, as during the lead-in.
let silent = false;
let taking = true;
const taken: string[] = [];
const start = (id: string) => writeFileSync(config.liquidsoap.voicePlayingFile,
  JSON.stringify({ voiceId: id, channel: 'say', filename: wav, startedAt: Date.now() / 1000 }));
const pump = setInterval(() => {
  if (!taking) return;
  for (const file of [config.liquidsoap.sayFile, config.liquidsoap.introFile]) {
    if (!existsSync(file)) continue;
    const uri = readFileSync(file, 'utf8');
    rmSync(file, { force: true });
    const id = /subwave_voice="([^"]+)"/.exec(uri)![1];
    taken.push(id);
    playing.push(id);
    if (playing.length === 1 && !silent) start(id);
  }
}, 20);

const app = express();
app.use(express.json());
app.use(djRouter);
app.use(publicRouter);
const http = await listen(app);

after(async () => {
  clearInterval(pump);
  resetVoiceMarkers();
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(what: string, pred: () => boolean, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await sleep(10);
  }
}
const spoken = () => session.getSession()!.messages.filter((m: any) => m.role === 'segment') as any[];
const pressLines = () => session.getSession()!.messages.filter((m: any) => m.kind === 'operator').map((m: any) => m.text);
const feed = async (path: string) => (await (await fetch(`${http.url}${path}`)).json() as any).messages as any[];
async function stop() {
  const res = await fetch(`${http.url}/dj/speech/stop`, { method: 'POST' });
  return { status: res.status, body: await res.json() as any };
}

beforeEach(async () => {
  // The chain opens about a second after a stop; let the last test's go first.
  await until('the voice chain', () => !voiceBusy(), 12_000);
  commands.length = 0;
  taken.length = 0;
  playing = [];
  fading = false;
  silent = false;
  taking = true;
  stopReply = 'speech';
  // A mixer that has spoken before has left a marker behind.
  writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({ voiceId: `old-${Date.now()}`, startedAt: Date.now() / 1000 }));
  await settings.update({ djBehaviour: { holdDuckBetweenSpeakers: false } } as never);
  session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' }, weather: null, festival: null, dominantMood: 'calm', activeShow: null } as any);
});

const template = settings.get().personas[0];
const exchange = [
  { persona: { ...template, id: 'p_host', name: 'Host' } as never, text: 'The host opens the show.' },
  { persona: { ...template, id: 'p_guest', name: 'Guest' } as never, text: 'The guest answers.' },
  { persona: { ...template, id: 'p_host', name: 'Host' } as never, text: 'The host closes it.' },
];

test('a stop cuts the line on air: marked, timed and out of the DJ memory', async () => {
  await queue.announce('Here is a very long piece of news.', 'weather');
  await until('the line to be booked', () => spoken().length === 1);
  await sleep(400);
  const res = await stop();
  assert.deepEqual(res, { status: 200, body: { ok: true } });
  assert.deepEqual(commands, ['speech_stop']);
  const [turn] = spoken();
  assert.equal(turn.text, 'Here is a very long piece of news.');
  assert.equal(turn.meta.cut, true);
  assert.ok(turn.meta.durationMs >= 300 && turn.meta.durationMs < 3_000, `${turn.meta.durationMs} ms aired`);
  assert.equal(withheldFromPrompts(turn), true);
  assert.equal(JSON.stringify(session.windowMessages()).includes('piece of news'), false);
  assert.ok(queue.djLog.some((e: any) => /piece of news.*cut short by the operator/.test(e.message)));
  const line = session.getSession()!.messages.find((m: any) => m.kind === 'operator') as any;
  assert.equal(line.meta.action, 'stop-speech');
  assert.deepEqual(pressLines(), ['The DJ was stopped mid-line by the operator']);
});

test('the desk is told speech is on air while a stop would end it', async () => {
  assert.equal(queue.deskSpeechStatus().speechOnAir, false, 'nothing is being said');
  await queue.announce('Something to stop.', 'weather');
  await until('the line', () => spoken().length === 1);
  assert.equal(queue.deskSpeechStatus().speechOnAir, true);
  assert.equal((await stop()).status, 200);
  assert.equal(queue.deskSpeechStatus().speechOnAir, false, 'stopped, though its fade still holds the chain');
});

test('an exchange is speech on air between its speakers too', async () => {
  const said = queue.announceExchange(exchange);
  await until('the first line', () => spoken().length === 1);
  playing = [];
  assert.equal(queue.deskSpeechStatus().speechOnAir, true);
  assert.equal((await stop()).status, 200);
  await said;
});

test('a stopped line leaves the listener feed, with the pick note that quotes it, and stays in the console', async () => {
  session.appendTurn({ role: 'dj', kind: 'pick', text: 'A warm one for the rain.', meta: { trackId: 't1', say: 'Nova: Words that must   not stand.' } });
  session.appendTurn({ role: 'dj', kind: 'request', text: 'Words that must not stand.', meta: { requester: 'Sam' } });
  await queue.announce('Words that must not stand.', 'weather');
  await until('the line', () => spoken().length === 1);
  assert.ok(JSON.stringify(await feed('/session')).includes('must not stand'), 'published while it airs');
  await stop();

  const heard = await feed('/session');
  assert.equal(/must\s+not stand/.test(JSON.stringify(heard)), false);
  assert.equal(heard.some(t => t.role === 'segment'), false);
  assert.ok(heard.some(t => t.text === 'A warm one for the rain.'), 'the pick itself stays');
  assert.ok(heard.some(t => t.kind === 'operator'), 'and so does the press');

  const line = (await feed('/dj/session')).find(t => t.role === 'segment');
  assert.equal(line.text, 'Words that must not stand.');
  assert.equal(line.meta.cut, true);
});

test('a second press while the first is fading writes no second line', async () => {
  await queue.announce('Said once.', 'weather');
  await until('the line', () => spoken().length === 1);
  assert.equal((await stop()).status, 200);
  const { durationMs } = spoken()[0].meta;
  fading = true;
  assert.deepEqual(await stop(), { status: 200, body: { ok: true } });
  assert.equal(pressLines().length, 1);
  assert.equal(spoken()[0].meta.durationMs, durationMs);
});

test('the next segment airs about a second later, not after the stopped clip', async () => {
  await queue.announce('A long one.', 'weather');
  await until('the first line', () => spoken().length === 1);
  await stop();
  const pressed = Date.now();
  await queue.announce('The one after it.', 'time');
  assert.ok(Date.now() - pressed < 2_500, `waited ${Date.now() - pressed} ms`);
  await until('the next line', () => spoken().length === 2);
  assert.equal(spoken()[1].meta.cut, undefined);
  await stop();
});

test('a cut line whose start was never measured claims no length', async () => {
  // A mixer that has not spoken since it started has written no marker.
  rmSync(config.liquidsoap.voicePlayingFile, { force: true });
  silent = true;
  await queue.announce('Unmeasured.', 'weather');
  await until('the line to be booked', () => spoken().length === 1);
  await until('the mixer to take it', () => taken.length === 1);
  assert.equal((await stop()).status, 200);
  assert.equal(spoken()[0].meta.cut, true);
  assert.equal('durationMs' in spoken()[0].meta, false);
});

test('a line stopped before its first word is booked nowhere', async () => {
  silent = true;
  await queue.announce('Never heard.', 'weather');
  await until('the mixer to take it', () => taken.length === 1);
  assert.equal((await stop()).status, 200);
  await sleep(100);
  assert.equal(spoken().length, 0);
  assert.equal(queue.djLog.some((e: any) => /Never heard/.test(e.message)), false);
});

test('a clip still in its handoff file is stopped too', async () => {
  taking = false;
  const said = queue.announce('Just handed over.', 'weather');
  await until('the handoff', () => existsSync(config.liquidsoap.sayFile));
  const stopping = stop();
  await sleep(200);
  assert.deepEqual(commands, [], 'the stop waits for the mixer to take the clip');
  taking = true;
  assert.equal((await stopping).status, 200);
  await said;
  assert.deepEqual(playing, []);
});

for (const batch of [false, true]) {
  const how = batch ? 'as one batch' : 'line by line';
  test(`the rest of an exchange handed over ${how} never airs`, async () => {
    await settings.update({ djBehaviour: { holdDuckBetweenSpeakers: batch } } as never);
    const said = queue.announceExchange(exchange);
    await until('the first line', () => spoken().length === 1);
    assert.equal((await stop()).status, 200);
    await said;
    const handedOver = taken.length;
    await sleep(1_500);
    assert.equal(taken.length, handedOver, 'no later line was written');
    assert.deepEqual(playing, []);
    assert.deepEqual(spoken().map(t => [t.text, t.meta.cut]), [['The host opens the show.', true]]);
  });
}

test('a press between two speakers stops the exchange, and marks no finished line', async () => {
  const said = queue.announceExchange(exchange);
  await until('the first line', () => spoken().length === 1);
  // The first clip has ended and the second is still waiting its turn.
  playing = [];
  q._spoken.clipMs = 1;
  assert.equal((await stop()).status, 200);
  await said;
  await sleep(300);
  assert.equal(taken.length, 1);
  assert.equal(spoken()[0].meta.cut, undefined);
  assert.deepEqual(pressLines(), ['The DJ was stopped by the operator'], 'nobody was mid-line');
});

test('a handoff stopped between its two presenters is settled', async () => {
  const said = queue.deliverExchange(exchange.slice(0, 2).map(l => ({ ...l, wavPath: wav })) as never, 'handoff', {} as never);
  await until('the first line', () => spoken().length === 1);
  assert.notEqual(session.getSession()!.handoffAired, true, 'it settles on its last line');
  playing = [];
  q._spoken.clipMs = 1;
  assert.equal((await stop()).status, 200);
  await said;
  assert.equal(session.getSession()!.handoffAired, true);
});

test('a stopped handoff is settled', async () => {
  silent = true;
  await queue.announce('Over to the next presenter.', 'handoff');
  await until('the mixer to take it', () => taken.length === 1);
  assert.notEqual(session.getSession()!.handoffAired, true);
  await stop();
  await sleep(100);
  assert.equal(session.getSession()!.handoffAired, true);
});

test('nothing being said, an older mixer and an idle pause refuse and change nothing', async () => {
  const idle = await stop();
  assert.equal(idle.status, 409);
  assert.equal(idle.body.reason, 'no-speech');

  await queue.announce('Still talking.', 'weather');
  await until('the line', () => spoken().length === 1);
  stopReply = 'ERROR: unknown command, type "help" to get a list of commands.';
  const old = await stop();
  assert.equal(old.status, 503);
  assert.equal(old.body.reason, 'mixer-too-old');

  listeners.setStreamIdle(true);
  try {
    commands.length = 0;
    const paused = await stop();
    assert.equal(paused.status, 409);
    assert.equal(paused.body.reason, 'programme-paused');
    assert.deepEqual(commands, []);
  } finally {
    listeners.setStreamIdle(false);
  }
  assert.equal(spoken()[0].meta.cut, undefined);
  assert.equal(session.getSession()!.messages.some((m: any) => m.kind === 'operator'), false);
  stopReply = 'speech';
  assert.equal((await stop()).status, 200);
});

test('radio.liq: one gain on both speech layers, and a stop that always lets it back up', () => {
  const liq = readFileSync(new URL('../../liquidsoap/radio.liq', import.meta.url), 'utf8');
  for (const layer of ['voice', 'intro']) {
    assert.ok(liq.includes(`special_gain=speech_stop_gain,\n  special=${layer}\n`), `${layer} rides the stop gain on its own duck`);
  }
  assert.equal(liq.match(/special_gain=speech_stop_gain/g)!.length, 2, 'and nothing else does');
  const finish = liq.slice(liq.indexOf('def finish_speech_stop('), liq.indexOf('"speech_stop",'));
  for (const queueName of ['voice_queue', 'intro_queue']) {
    assert.ok(finish.includes(`${queueName}.set_queue([]) ${queueName}.skip()`));
  }
  assert.ok(finish.includes('if pause_talk_on_air() or bed_on_air() then skip_music() end'));
  assert.ok(finish.includes('speech_stop_at := -1.'));
  const drop = liq.slice(liq.indexOf('def drop_speech('), liq.indexOf('def finish_speech_stop('));
  assert.ok(drop.includes('catch err do'), 'a failed drop still reaches the reset');
});
