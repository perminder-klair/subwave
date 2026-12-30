// A co-hosted skill's exchange takes a pauseTalk show's silent break (#2435).
// These pin the four promises that makes: one silence sized for the whole
// conversation, every line released in order under its own speaker, the
// eligibility kept to co-hosted skills over the threshold, and the
// exactly-once restart contract held per line.

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-pause-exchange-'));
process.env.STATE_DIR = root;
const fakePiper = join(root, 'fake-piper.sh');
const fakePiperWav = join(root, 'fake-piper.wav');
writeFileSync(fakePiper, `#!/bin/sh
# Read the text first, as Piper does: one that exits unread races the write (#2711).
cat > /dev/null
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output_file" ]; then cp "$FAKE_PIPER_WAV" "$2"; exit 0; fi
  shift
done
exit 2
`);
chmodSync(fakePiper, 0o755);
process.env.PIPER_BIN = fakePiper;
process.env.FAKE_PIPER_WAV = fakePiperWav;

const { config } = await import('../src/config.js');
const { PAUSE_TALK_COMMIT_FILE, writePauseTalkCommit, writeSilentWav } = await import('../src/audio/wav-silence.js');
const { queue } = await import('../src/broadcast/queue.js');
const { endSpeechHold, exchangeWindowMs, speechBetweenLines, speechDurationMs, VOICE_LEADIN_MS } = await import('../src/broadcast/queue/voice-io.js');
const { silenceDurationMs } = await import('../src/broadcast/pause-talk.js');
const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { withTalkAir } = await import('../src/broadcast/talk-air.js');

// Long enough that the second line is a batched continuation (no lead-in).
const hostWav = join(root, 'host.wav');
const guestWav = join(root, 'guest.wav');
await writeSilentWav(hostWav, 1_200);
await writeSilentWav(guestWav, 1_400);
await writeSilentWav(fakePiperWav, 6_000);

const host = { id: 'host', name: 'Hana' } as any;
const guest = { id: 'guest', name: 'Gus' } as any;
const lines = (hostPath = hostWav, guestPath = guestWav) => [
  { text: 'Here is the news, read by Gus.', wavPath: hostPath, persona: host, meta: {} },
  { text: 'Thank you Hana. The headlines.', wavPath: guestPath, persona: guest, meta: {} },
];
// A test that reaps a line gets its own copies, so the shared clips survive.
let copies = 0;
async function ownLines() {
  copies++;
  const hostPath = join(root, `host-${copies}.wav`);
  const guestPath = join(root, `guest-${copies}.wav`);
  await writeSilentWav(hostPath, 1_200);
  await writeSilentWav(guestPath, 1_400);
  return { hostPath, guestPath, clips: lines(hostPath, guestPath) };
}
const logged = (text: string) => queue.djLog.some((entry: { message: string }) => entry.message.includes(text));
const item = () => ({ track: { id: 'next', title: 'Next', artist: 'Artist', duration: 180 } }) as any;
const waitFor = async (fn: () => boolean, timeoutMs = 10_000, what = 'condition') => {
  const until = Date.now() + timeoutMs;
  while (!fn() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fn(), true, `timed out waiting for ${what}`);
};
const say = () => (existsSync(config.liquidsoap.sayFile) ? readFileSync(config.liquidsoap.sayFile, 'utf8') : '');

function clearPauseProtocol() {
  for (const path of [
    config.liquidsoap.sayFile,
    config.liquidsoap.voicePlayingFile,
    config.liquidsoap.pauseVoiceAcceptedFile,
    config.liquidsoap.pauseVoiceStartedFile,
    config.liquidsoap.pauseTalkPlayingFile,
    config.liquidsoap.queueFile,
    PAUSE_TALK_COMMIT_FILE,
  ]) rmSync(path, { force: true });
}

// What radio.liq does with one say.txt line: poll_voice takes it and writes the
// acceptance, then voice_marker writes the start.
function mixerTakes(deliveryId: string, { start = true } = {}) {
  rmSync(config.liquidsoap.sayFile, { force: true });
  writeFileSync(config.liquidsoap.pauseVoiceAcceptedFile, JSON.stringify({
    deliveryId, acceptedAt: Date.now() / 1000,
  }));
  if (start) {
    writeFileSync(config.liquidsoap.pauseVoiceStartedFile, JSON.stringify({
      deliveryId, startedAt: Date.now() / 1000,
    }));
  }
}

function silenceStarts(pauseId: string) {
  writeFileSync(config.liquidsoap.pauseTalkPlayingFile, JSON.stringify({
    pauseId, startedAt: Date.now() / 1000,
  }));
}

// Every line onSpoken books, as "speaker: text", in the order it booked them.
const booked: string[] = [];
const realOnSpoken = queue.onSpoken.bind(queue);
(queue as any).onSpoken = (handoff: any, seg: any) => {
  booked.push(`${seg.meta?.personaName}: ${seg.text}`);
  return realOnSpoken(handoff, seg);
};

test('a two-line exchange arms ONE silence for both lines and releases them in order', async () => {
  clearPauseProtocol();
  booked.length = 0;
  (queue as any)._pendingVoice = null;
  assert.equal(queue.holdForNextTrack('news', lines(), { exchange: true, pauseTalk: true }), true);

  const next = item();
  assert.equal(await queue.maybePushPauseTalk(next), true, 'an exchange can own a break');
  const p = (queue as any)._pendingVoice;
  const voiceWindowMs = exchangeWindowMs(lines());
  assert.equal(p.pauseSilenceMs, silenceDurationMs({ voiceWindowMs, incomingCrossMs: p.pauseIncomingCrossMs }),
    'the silence is budgeted on the exchange as its batch airs');
  const handed = readFileSync(config.liquidsoap.queueFile, 'utf8');
  assert.equal(handed.split('subwave_kind="pause-talk"').length - 1, 1, 'one silence item, not one per line');
  assert.ok(existsSync(PAUSE_TALK_COMMIT_FILE), 'the exchange is committed before the silence airs');
  p.pauseIncomingCrossMs = 0; // release at once, not after the crossfade tail
  const pauseId: string = p.pauseId;
  rmSync(config.liquidsoap.queueFile, { force: true });

  silenceStarts(pauseId);
  queue.onPauseTalkStarted();
  await waitFor(() => say().includes(`subwave_pause_delivery="${pauseId}"`), 10_000, 'line 1 publication');
  assert.ok(say().includes(hostWav), 'the host opens');
  mixerTakes(pauseId);

  await waitFor(() => say().includes(`subwave_pause_delivery="${pauseId}-1"`), 10_000, 'line 2 publication');
  const second = say();
  assert.ok(second.includes(guestWav), 'the guest follows');
  assert.ok(second.includes(`subwave_voice="${pauseId}-1"`), 'the line airs under its own stable id');
  assert.ok(second.includes('subwave_no_leadin="true"'),
    'the lines are batched: the second follows the first without a fresh lead-in');
  mixerTakes(`${pauseId}-1`);

  await waitFor(() => queue.pendingVoiceTalk() === null, 10_000, 'the slot to clear');
  await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
  assert.deepEqual(booked, [
    'Hana: Here is the news, read by Gus.',
    'Gus: Thank you Hana. The headlines.',
  ], 'each line is booked once, in order, under its own speaker');
});

test('stopping the speech gives the break up, with nothing booked, retried or logged as a failure', async () => {
  clearPauseProtocol();
  booked.length = 0;
  (queue as any)._pendingVoice = null;
  queue.djLog = [];
  assert.equal(queue.holdForNextTrack('news', lines(), { exchange: true, pauseTalk: true }), true);
  assert.equal(await queue.maybePushPauseTalk(item()), true);
  const p = (queue as any)._pendingVoice;
  p.pauseIncomingCrossMs = 0;
  let completed: boolean | null = null;
  p.onCompleted = (aired: boolean) => { completed = aired; };
  rmSync(config.liquidsoap.queueFile, { force: true });

  silenceStarts(p.pauseId);
  queue.onPauseTalkStarted();
  await waitFor(() => say().includes(`subwave_pause_delivery="${p.pauseId}"`), 10_000, 'line 1 publication');
  mixerTakes(p.pauseId, { start: false });
  await waitFor(() => say().includes(`subwave_pause_delivery="${p.pauseId}-1"`), 10_000, 'line 2 publication');
  mixerTakes(`${p.pauseId}-1`, { start: false });
  // What queue.stopSpeech does once the mixer has dropped the clips (#2759).
  endSpeechHold();

  await waitFor(() => queue.pendingVoiceTalk() === null, 2_000, 'the slot to clear');
  await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
  assert.equal(completed, false);
  assert.deepEqual(booked, []);
  assert.equal(queue.djLog.some((e: { kind: string }) => e.kind === 'error'), false);
});

test('a restart after line 1 started publishes only line 2', async () => {
  clearPauseProtocol();
  booked.length = 0;
  (queue as any)._pendingVoice = null;
  const pauseId = '7777777777777777';
  await writePauseTalkCommit({
    kind: 'news', clips: lines(), daypart: null, exchange: true, t: Date.now(),
    pauseTalk: true, pauseId, pauseArmedAt: Date.now(), pauseIncomingCrossMs: 0,
    pauseSilenceMs: 20_000, pauseTrackKey: 'id:next', pauseDelaySec: 10,
  });
  queue.recover();
  assert.equal((queue as any)._pendingVoice?.exchange, true, 'the commitment comes back as an exchange');
  // The mixer took and started the host's line before the controller died.
  mixerTakes(pauseId);
  silenceStarts(pauseId);

  // Every line handed to the voice writer after the restart.
  const published: (string | null | undefined)[] = [];
  const realAirExchange = (queue as any)._airExchange;
  (queue as any)._airExchange = (path: string, clips: any[], opts: any) => {
    published.push(...clips.map(c => c.pauseDeliveryId));
    return realAirExchange(path, clips, opts);
  };
  try {
    queue.onPauseTalkStarted();
    await waitFor(() => say().includes(`subwave_pause_delivery="${pauseId}-1"`), 10_000, 'line 2 publication');
    mixerTakes(`${pauseId}-1`);
    await waitFor(() => queue.pendingVoiceTalk() === null, 10_000, 'the slot to clear');
  } finally {
    (queue as any)._airExchange = realAirExchange;
  }
  assert.deepEqual(published, [`${pauseId}-1`], 'only line 2 is published; line 1 is never republished');
  assert.deepEqual(booked, [
    'Hana: Here is the news, read by Gus.',
    'Gus: Thank you Hana. The headlines.',
  ]);
  await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
});

// The mixer holds the clips and the restarted controller only waits for them, so
// a stop (#2759) has to reach that wait: the mixer has dropped the clip, and its
// start marker never comes.
for (const exchange of [false, true]) {
  test(`a restart, then a stop before the first word, settles a ${exchange ? 'two-line' : 'one-voice'} handoff at once`, async () => {
    clearPauseProtocol();
    booked.length = 0;
    queue.djLog = [];
    (queue as any)._pendingVoice = null;
    session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' }, weather: null, festival: null, dominantMood: 'calm', activeShow: null } as any);
    const pauseId = exchange ? '4444444444444444' : '3333333333333333';
    const clips = exchange ? lines() : lines().slice(0, 1);
    await writePauseTalkCommit({
      kind: 'handoff', clips, daypart: null, exchange, t: Date.now(),
      pauseTalk: true, pauseId, pauseArmedAt: Date.now(), pauseIncomingCrossMs: 0,
      pauseSilenceMs: 20_000, pauseTrackKey: 'id:next', pauseDelaySec: 10,
    });
    queue.recover();
    mixerTakes(exchange ? `${pauseId}-1` : pauseId, { start: false });
    silenceStarts(pauseId);
    queue.onPauseTalkStarted();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(queue.pendingVoiceTalk(), 'the break is waiting for the first word');
    assert.equal(speechBetweenLines(), false, 'every line is the mixer\'s, so none is left to come');

    endSpeechHold();
    await waitFor(() => queue.pendingVoiceTalk() === null, 1_000, 'the slot to clear');
    assert.equal(session.getSession()!.handoffAired, true);
    assert.deepEqual(queue.djLog.filter((e: { kind: string }) => e.kind === 'error'), []);
    assert.equal(session.getSession()!.messages.some((m: { role: string }) => m.role === 'segment'), false, 'nothing was heard, so nothing is booked');
    await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
  });
}

test('a restart after line 1 was booked does not book it again', async () => {
  clearPauseProtocol();
  booked.length = 0;
  (queue as any)._pendingVoice = null;
  const pauseId = '8888888888888888';
  await writePauseTalkCommit({
    kind: 'news', clips: lines(), daypart: null, exchange: true, t: Date.now(),
    pauseTalk: true, pauseId, pauseArmedAt: Date.now(), pauseIncomingCrossMs: 0,
    pauseSilenceMs: 20_000, pauseTrackKey: 'id:next', pauseDelaySec: 10, pauseSpokenLines: 1,
  });
  queue.recover();
  // Both lines already belong to the mixer: line 2 accepted, not yet started.
  mixerTakes(pauseId);
  mixerTakes(`${pauseId}-1`, { start: false });
  silenceStarts(pauseId);

  queue.onPauseTalkStarted();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(existsSync(config.liquidsoap.sayFile), false, 'an accepted line is never republished');
  writeFileSync(config.liquidsoap.pauseVoiceStartedFile, JSON.stringify({
    deliveryId: `${pauseId}-1`, startedAt: Date.now() / 1000,
  }));
  await waitFor(() => queue.pendingVoiceTalk() === null, 10_000, 'the slot to clear');
  assert.deepEqual(booked, ['Gus: Thank you Hana. The headlines.'], 'only the unbooked line is booked');
});

test('an exchange is budgeted as its batch lays it out: one lead-in, one tail', async () => {
  const shortWav = join(root, 'short.wav');
  await writeSilentWav(shortWav, 400);
  const one = [lines()[0]];
  assert.equal(exchangeWindowMs(one), speechDurationMs(hostWav, one[0].text), 'one clip is speechDurationMs exactly');
  assert.equal(exchangeWindowMs([]), 0);

  // The host's 1.2s line is long enough that the guest follows without a lead-in.
  const both = lines();
  const perLine = speechDurationMs(hostWav, both[0].text) + speechDurationMs(guestWav, both[1].text);
  assert.equal(exchangeWindowMs(both), perLine - VOICE_LEADIN_MS - 700,
    'a continuation adds only its clip: no lead-in, and no tail until the last line');

  // After a short line, or one whose length is only estimated, the next line
  // keeps its lead-in, as airVoiceExchange gives it one.
  const afterShort = [{ ...both[0], wavPath: shortWav }, both[1]];
  assert.equal(exchangeWindowMs(afterShort),
    speechDurationMs(shortWav, '') + speechDurationMs(guestWav, '') - 700);
  const afterUnmeasured = [{ ...both[0], wavPath: join(root, 'missing.wav') }, both[1]];
  assert.equal(exchangeWindowMs(afterUnmeasured),
    speechDurationMs(join(root, 'missing.wav'), both[0].text) + speechDurationMs(guestWav, '') - 700);
});

test('a line reaped before release disarms the break with nothing published', async () => {
  clearPauseProtocol();
  booked.length = 0;
  queue.djLog = [];
  (queue as any)._pendingVoice = null;
  const own = await ownLines();
  assert.equal(queue.holdForNextTrack('news', own.clips, { exchange: true, pauseTalk: true }), true);
  assert.equal(await queue.maybePushPauseTalk(item()), true);
  const p = (queue as any)._pendingVoice;
  p.pauseIncomingCrossMs = 0; // release at once, not after the crossfade tail
  const pauseId: string = p.pauseId;
  rmSync(config.liquidsoap.queueFile, { force: true });

  // The guest's audio goes after the silence was armed, before it airs.
  rmSync(own.guestPath);
  silenceStarts(pauseId);
  queue.onPauseTalkStarted();
  await waitFor(() => !p.pauseId, 5_000, 'the break to disarm');

  assert.equal(say(), '', 'no line is published, so no conversation airs with a hole in it');
  assert.equal(p.pauseTalk, false, 'the exchange falls back to its ducked boundary delivery');
  assert.equal((queue as any)._pendingVoice, p, 'and keeps its slot for it');
  assert.ok(logged('reaped before release'));
  await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
  assert.deepEqual(booked, []);
  (queue as any)._pendingVoice = null;
});

test('a line reaped after the mixer owns an earlier one drops only the rest', async () => {
  clearPauseProtocol();
  booked.length = 0;
  queue.djLog = [];
  (queue as any)._pendingVoice = null;
  const own = await ownLines();
  const pauseId = '6666666666666666';
  await writePauseTalkCommit({
    kind: 'news', clips: own.clips, daypart: null, exchange: true, t: Date.now(),
    pauseTalk: true, pauseId, pauseArmedAt: Date.now(), pauseIncomingCrossMs: 0,
    pauseSilenceMs: 20_000, pauseTrackKey: 'id:next', pauseDelaySec: 10,
  });
  queue.recover();
  mixerTakes(pauseId);
  rmSync(own.guestPath);
  silenceStarts(pauseId);

  queue.onPauseTalkStarted();
  await waitFor(() => queue.pendingVoiceTalk() === null, 10_000, 'the slot to clear');
  assert.equal(say(), '', 'the reaped line is never published');
  assert.deepEqual(booked, ['Hana: Here is the news, read by Gus.'], 'the owned line is booked, never replayed ducked');
  assert.ok(logged('line 2 of 2 was reaped before release'));
  await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
});

test('a line the mixer has not taken is never written over: the rest of the exchange stops', async () => {
  clearPauseProtocol();
  booked.length = 0;
  queue.djLog = [];
  (queue as any)._pendingVoice = null;
  assert.equal(queue.holdForNextTrack('news', lines(), { exchange: true, pauseTalk: true }), true);
  assert.equal(await queue.maybePushPauseTalk(item()), true);
  const pauseId: string = (queue as any)._pendingVoice.pauseId;
  (queue as any)._pendingVoice.pauseIncomingCrossMs = 0; // release at once
  rmSync(config.liquidsoap.queueFile, { force: true });

  // What the batch writer reports once it stops.
  let landed: unknown[] | null = null;
  const realAirExchange = (queue as any)._airExchange;
  (queue as any)._airExchange = async (path: string, clips: any[], opts: any) => {
    landed = await realAirExchange(path, clips, opts);
    return landed;
  };
  try {
    silenceStarts(pauseId);
    queue.onPauseTalkStarted();
    await waitFor(() => say().includes(`subwave_pause_delivery="${pauseId}"`), 10_000, 'line 1 publication');
    // The mixer stalls past writeHandoff's wait, so the next write would
    // replace line 1. It must stop instead.
    await waitFor(() => landed !== null, 10_000, 'the batch to stop');
    assert.equal(landed!.length, 2);
    assert.ok(landed![0], 'line 1 landed');
    assert.equal(landed![1], null, 'line 2 was not written');
    assert.ok(say().includes(`subwave_pause_delivery="${pauseId}"`), 'line 1 is still there, not overwritten');
    assert.ok(!say().includes(`${pauseId}-1`), 'line 2 was never written');

    // The mixer takes line 1 late; it airs and is booked once.
    mixerTakes(pauseId);
    await waitFor(() => queue.pendingVoiceTalk() === null, 10_000, 'the slot to clear');
  } finally {
    (queue as any)._airExchange = realAirExchange;
  }
  assert.deepEqual(booked, ['Hana: Here is the news, read by Gus.']);
  assert.ok(logged('line 2 of 2 never reached the mixer'));
  assert.equal(say(), '', 'nothing more is published');
  await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
});

test('a restart after line 1 was accepted but not started publishes only line 2 and books both once', async () => {
  clearPauseProtocol();
  booked.length = 0;
  (queue as any)._pendingVoice = null;
  const pauseId = '5555555555555555';
  await writePauseTalkCommit({
    kind: 'news', clips: lines(), daypart: null, exchange: true, t: Date.now(),
    pauseTalk: true, pauseId, pauseArmedAt: Date.now(), pauseIncomingCrossMs: 0,
    pauseSilenceMs: 20_000, pauseTrackKey: 'id:next', pauseDelaySec: 10,
  });
  queue.recover();
  // The mixer took the host's line before the controller died; it has not started.
  mixerTakes(pauseId, { start: false });
  silenceStarts(pauseId);

  const published: (string | null | undefined)[] = [];
  const realAirExchange = (queue as any)._airExchange;
  (queue as any)._airExchange = (path: string, clips: any[], opts: any) => {
    published.push(...clips.map(c => c.pauseDeliveryId));
    return realAirExchange(path, clips, opts);
  };
  try {
    queue.onPauseTalkStarted();
    await waitFor(() => say().includes(`subwave_pause_delivery="${pauseId}-1"`), 10_000, 'line 2 publication');
    assert.deepEqual(booked, [], 'nothing is booked before it starts');
    // Line 1 starts, then the mixer takes and starts line 2.
    writeFileSync(config.liquidsoap.pauseVoiceStartedFile, JSON.stringify({
      deliveryId: pauseId, startedAt: Date.now() / 1000,
    }));
    mixerTakes(`${pauseId}-1`);
    await waitFor(() => queue.pendingVoiceTalk() === null, 10_000, 'the slot to clear');
  } finally {
    (queue as any)._airExchange = realAirExchange;
  }
  assert.deepEqual(published, [`${pauseId}-1`], 'the accepted line is never republished');
  assert.deepEqual(booked, [
    'Hana: Here is the news, read by Gus.',
    'Gus: Thank you Hana. The headlines.',
  ], 'each line is booked once, in order');
  await waitFor(() => !existsSync(PAUSE_TALK_COMMIT_FILE), 2_000, 'the commit to clear');
});

test('a commit naming several clips without being an exchange is discarded', async () => {
  clearPauseProtocol();
  (queue as any)._pendingVoice = null;
  await writePauseTalkCommit({
    kind: 'news', clips: lines(), daypart: null, exchange: false, t: Date.now(),
    pauseTalk: true, pauseId: '9999999999999999', pauseArmedAt: Date.now(),
    pauseSilenceMs: 20_000, pauseTrackKey: 'id:next', pauseDelaySec: 10,
  });
  queue.recover();
  assert.equal(queue.pendingVoiceTalk(), null);
});

test('only an eligible exchange over the threshold takes a break; banter stays ducked', async () => {
  clearPauseProtocol();
  await settings.load();
  const personaId = settings.get().personas[0].id;
  const week: Record<number, string[]> = {};
  for (let day = 0; day < 7; day++) week[day] = Array(24).fill('pause_show');
  await settings.update({
    pauseTalkMinSeconds: 10,
    shows: [{ id: 'pause_show', name: 'Pause Show', topic: 'tests', personaId, pauseTalk: true }],
  });
  await settings.update({ schedule: week });
  const spoken = [
    { persona: host, text: 'A long bulletin opens.' },
    { persona: guest, text: 'And the newsreader reads it.' },
  ];
  const castNames = ['Hana', 'Gus'];

  queue.senderBusy = true; // keep the test off the real drain
  try {
    // Each fake render is 6s, so two lines clear 10s together, one does not.
    const long = await withTalkAir('next-track', () =>
      queue.deliverExchange(spoken, 'news', { castNames, pauseTalkEligible: true }));
    assert.equal(long.accepted, true);
    assert.equal((queue as any)._pendingVoice.pauseTalk, true, 'the summed exchange clears the threshold');
    assert.equal((queue as any)._pendingVoice.exchange, true);
    assert.equal((queue as any)._pendingVoice.clips.length, 2);
    queue.dropPendingVoice('test cleanup');

    // Outside a talk-air scope a qualifying break still waits for the boundary.
    const manual = await queue.deliverExchange(spoken, 'news', { castNames, pauseTalkEligible: true });
    assert.equal(manual.accepted, true);
    assert.equal((queue as any)._pendingVoice?.pauseTalk, true, 'Run now takes the break too');
    queue.dropPendingVoice('test cleanup');

    await withTalkAir('next-track', () =>
      queue.deliverExchange(spoken.slice(0, 1), 'news', { castNames, pauseTalkEligible: true }));
    assert.equal((queue as any)._pendingVoice.pauseTalk, false, 'a short exchange keeps the ducked boundary delivery');
    queue.dropPendingVoice('test cleanup');

    await withTalkAir('next-track', () => queue.announceExchange(spoken, 'banter', { castNames }));
    assert.equal((queue as any)._pendingVoice.pauseTalk, false, 'banter never takes a break');
    queue.dropPendingVoice('test cleanup');

    await withTalkAir('next-track', () => queue.deliverExchange(spoken, 'programme-intro', { castNames }));
    assert.equal((queue as any)._pendingVoice.pauseTalk, false, 'a programme beat never takes a break');
    queue.dropPendingVoice('test cleanup');

    // On air the two 6s lines take 13.5s (one lead-in, one tail). A lead-in
    // and a tail per line would make it 15s and clear a 14s bar it does not.
    await settings.update({ pauseTalkMinSeconds: 14 });
    await withTalkAir('next-track', () =>
      queue.deliverExchange(spoken, 'news', { castNames, pauseTalkEligible: true }));
    assert.equal((queue as any)._pendingVoice.pauseTalk, false, 'the bar is the conversation as it airs');
    queue.dropPendingVoice('test cleanup');
    await settings.update({ pauseTalkMinSeconds: 10 });

    await settings.update({
      shows: [{ id: 'pause_show', name: 'Pause Show', topic: 'tests', personaId, pauseTalk: false }],
    });
    await withTalkAir('next-track', () =>
      queue.deliverExchange(spoken, 'news', { castNames, pauseTalkEligible: true }));
    assert.equal((queue as any)._pendingVoice.pauseTalk, false, 'a show without pauseTalk stays ducked');
    queue.dropPendingVoice('test cleanup');
  } finally {
    queue.senderBusy = false;
    queue.pendingForceDrain = false;
  }
});

// radio.liq is unchanged by #2435; these pin the two mixer facts the per-line
// ids rely on.
test('the mixer reads a suffixed delivery id and acknowledges a continuation line', () => {
  const liq = readFileSync(new URL('../../liquidsoap/radio.liq', import.meta.url), 'utf8');
  const extract = liq.match(/def pause_voice_delivery_id\(uri\) =\n\s*matches = string\.extract\(pattern="(.*)", uri\)/);
  assert.ok(extract, 'pause_voice_delivery_id reads the id with string.extract');
  // The Liquidsoap string literal unescaped once gives the regex source.
  const pattern = new RegExp(extract[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"'));
  const uri = 'annotate:subwave_voice="0123456789abcdef-1",subwave_no_leadin="true",subwave_pause_delivery="0123456789abcdef-1":/tmp/a.wav';
  assert.equal(uri.match(pattern)?.[1], '0123456789abcdef-1');

  const poll = liq.slice(liq.indexOf('def poll_voice() ='), liq.indexOf('def poll_intro() ='));
  const leadinBranch = poll.slice(poll.indexOf('if has_leadin'), poll.indexOf('end', poll.indexOf('if has_leadin')));
  assert.ok(!leadinBranch.includes('write_pause_voice_accepted'),
    'acceptance is written whether or not the line has a lead-in');
});

test.after(() => removeTempDir(root));
