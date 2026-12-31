// #2440: a pause-and-talk segment held after the next track was already sent
// to the mixer was never armed (breaks arm only when the next track is pushed),
// and at that track's start it aired as ducked speech over the song's head,
// with nothing logged. It now keeps its slot for one boundary so the next push
// can arm it, and falls back to ducked speech out loud when none does.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir('subwave-pause-unarmed-');
process.env.STATE_DIR = root;
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';

const { config } = await import('../src/config.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const { queue } = await import('../src/broadcast/queue.js');
const {
  PAUSE_TALK_UNARMED_MAX_BOUNDARIES,
  unarmedBreakAtBoundary,
} = await import('../src/broadcast/pause-talk.js');

const voice = join(root, 'voice.wav');
await writeSilentWav(voice, 30_000);
const shortVoice = join(root, 'short-voice.wav');
await writeSilentWav(shortVoice, 1_000);

const logs: string[] = [];
const q = queue as any;
const origLog = q.log.bind(q);
q.log = (tag: string, msg: string) => { logs.push(msg); origLog(tag, msg); };

const clip = () => ({ text: 'A long news read', wavPath: voice, persona: null, meta: {} }) as any;
const shortClip = () => ({ ...clip(), text: 'A short news read', wavPath: shortVoice });
const sentTrack = (id: string) => ({ track: { id, title: `Track ${id}`, artist: 'Artist', duration: 200 }, sent: true });
const np = (id: string) => ({ subsonic_id: id, title: `Track ${id}`, artist: 'Artist' }) as any;
const intro = () => existsSync(config.liquidsoap.introFile) ? readFileSync(config.liquidsoap.introFile, 'utf8') : '';

function reset() {
  q._pendingVoice = null;
  q.upcoming = [];
  logs.length = 0;
  rmSync(config.liquidsoap.introFile, { force: true });
}

test('the policy holds an unarmed break for one boundary, then falls back', () => {
  assert.equal(PAUSE_TALK_UNARMED_MAX_BOUNDARIES, 1);
  assert.equal(unarmedBreakAtBoundary(undefined), 'hold');
  assert.equal(unarmedBreakAtBoundary(0), 'hold');
  assert.equal(unarmedBreakAtBoundary(1), 'fallback');
  assert.equal(unarmedBreakAtBoundary(Number.NaN), 'hold', 'a nonsense count is a fresh hold, not a skipped break');
  // #2756: a segment about the track that just ended can only air at this
  // change, so it never holds; any other segment holds as before.
  assert.equal(unarmedBreakAtBoundary(0, { aboutEndingTrack: true }), 'fallback');
  assert.equal(unarmedBreakAtBoundary(0, { aboutEndingTrack: false }), 'hold');
});

// First, and on a short clip: airing a clip holds the voice chain for its
// length, so a 30 s read aired before this would hold it for 30 s.
test('a segment that never wanted a break airs at the first boundary as before', async () => {
  reset();
  q.upcoming = [sentTrack('M')];
  assert.equal(queue.holdForNextTrack('news', [shortClip()], { pauseTalk: false }), true);
  await queue.airPendingVoice(np('M'));
  await new Promise(r => setTimeout(r, 100));
  assert.equal(q._pendingVoice, null);
  assert.match(intro(), /short-voice\.wav/);
  assert.ok(!logs.some(l => /pause-and-talk/i.test(l)), logs.join('\n'));
});

test('an unarmed break keeps its slot through the start of an already-sent track', async () => {
  reset();
  q.upcoming = [sentTrack('N')];
  assert.equal(queue.holdForNextTrack('news', [clip()], { pauseTalk: true }), true);
  await q.drainToLiquidsoap();
  assert.equal(q._pendingVoice?.pauseId, undefined, 'nothing unsent was there to arm it');

  await queue.airPendingVoice(np('N'));
  await new Promise(r => setTimeout(r, 100));
  assert.equal(q._pendingVoice?.kind, 'news', 'the segment keeps its slot');
  assert.equal(q._pendingVoice?.pauseTalk, true, 'and still wants its break');
  assert.equal(intro(), '', 'nothing aired ducked over the song');
  assert.ok(logs.some(l => /Holding news — its pause-and-talk break has no silence/.test(l)), logs.join('\n'));
});

test('with no push to arm it, the next boundary falls back to ducked speech and says so', async () => {
  // Continues from the hold above: track N+1 (an auto.m3u track) starts with
  // nothing pushed in between.
  logs.length = 0;
  await queue.airPendingVoice(np('auto-1'));
  await new Promise(r => setTimeout(r, 100));
  assert.equal(q._pendingVoice, null, 'the segment aired');
  assert.match(intro(), /voice\.wav/, 'as ordinary boundary speech');
  assert.ok(logs.some(l => /Pause-and-talk news falling back to ducked boundary speech — no track was pushed/.test(l)), logs.join('\n'));
});

test.after(async () => {
  reset();
  await removeTempDir(root);
});
