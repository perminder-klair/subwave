// Voice drops (broadcast/voice-drop.ts, POST /dj/drop): the operator's own
// recording, aired through the voice path a RAW /dj/say takes (S4,
// getsubwave/subwave-pro#56).
//
// Pinned here:
//   * GET /dj/drop tells a console drops are taken, and the longest;
//   * a drop is levelled into a WAV in the voice folder and aired as the clip
//     itself: no TTS render, and none of the station's TTS trims;
//   * it is verbatim (no prompt reads it), says only "Voice drop (m:ss)" in
//     the booth, and writes the operator's line beside it;
//   * anything that is not a drop (too long, not audio, the wrong type, none
//     at all) is a 400 that leaves no file behind;
//   * a drop the queue turns down is a 502 that leaves no file behind.
//
// Driven over HTTP against the real router with the mixer faked, as
// operator-lines.test.ts does. Needs ffmpeg and ffprobe, as the route does.
//
// Run: npm test -- voice-drop

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const root = createTempDir(join(tmpdir(), 'subwave-voice-drop-'));
process.env.STATE_DIR = root;
// requireAdmin is a no-op with these unset, so the router mounts bare.
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { config } = await import('../src/config.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { DROP_MAX_SEC, DROP_MIN_SEC } = await import('../src/broadcast/voice-drop.js');
const { VOICE_TARGET_LUFS } = await import('../src/audio/clip-level.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: publicRouter } = await import('../src/routes/public.js');

const q = queue as any;
q.persist = () => {};
const realSpeak = q._speak;
const realAirVoice = q._airVoice;
let aired: { path: string; wavPath: string; text: string; gainDb: number }[] = [];
let rendered = 0;

const app = express();
app.use(express.json());
app.use(djRouter);
app.use(publicRouter);
const http = await listen(app);

after(async () => {
  q._speak = realSpeak;
  q._airVoice = realAirVoice;
  await http.close();
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

/** `secs` of a 440 Hz tone, encoded as `ext` by ffmpeg. */
function tone(secs: number, ext = 'wav'): Buffer {
  const out = join(root, `tone-${secs}-${Math.random().toString(36).slice(2)}.${ext}`);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${secs}`, '-ac', '2', out]);
  assert.equal(r.status, 0, r.stderr?.toString());
  return readFileSync(out);
}

async function upload(bytes: Buffer | null, name = 'take.wav') {
  const form = new FormData();
  if (bytes) form.append('file', new Blob([bytes]), name);
  const res = await fetch(`${http.url}/dj/drop`, { method: 'POST', body: form });
  return { status: res.status, body: await res.json() as any };
}

const drops = () => {
  try {
    return readdirSync(config.piper.outDir).filter(f => f.startsWith('drop-'));
  } catch {
    return [];
  }
};

const context = () => ({
  at: new Date().toISOString(),
  time: { period: 'day', vibe: 'day', mood: 'calm' },
  weather: null, festival: null, dominantMood: 'calm', activeShow: null,
}) as any;

beforeEach(() => {
  aired = [];
  rendered = 0;
  queue.senderBusy = true;
  queue.upcoming = [];
  q._pendingVoice = null;
  q._speak = async () => {
    rendered++;
    throw new Error('a drop is never rendered');
  };
  q._airVoice = async (path: string, wavPath: string, text: string, gainDb: number) => {
    aired.push({ path, wavPath, text, gainDb });
    return { voiceId: 'voice-test', clipMs: 2000, aired: Promise.resolve(Date.now()) };
  };
  session.start(context());
});

test('a console can read that drops are taken here, and the longest', async () => {
  const res = await fetch(`${http.url}/dj/drop`);
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.available, true);
  assert.equal(body.maxSec, 88.5);
  assert.equal(DROP_MAX_SEC, 88.5);
  assert.ok(body.formats.includes('wav') && body.formats.includes('m4a'));
});

test('a drop airs as the clip itself, verbatim, with the operator line beside it', async () => {
  const r = await upload(tone(2));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.ok(Math.abs(r.body.durationSec - 2) < 0.2, `measured ${r.body.durationSec}`);
  assert.equal(rendered, 0, 'no TTS render');
  assert.equal(aired.length, 1);
  assert.equal(aired[0].path, config.liquidsoap.sayFile, 'the voice channel a RAW say takes');
  assert.ok(aired[0].wavPath.startsWith(join(config.piper.outDir, 'drop-')), aired[0].wavPath);
  assert.equal(aired[0].gainDb, 0, 'no TTS trim');
  assert.equal(aired[0].text, 'Voice drop (0:02)');
  // Levelled to mono WAV at 44.1 kHz.
  const header = readFileSync(aired[0].wavPath);
  assert.equal(header.toString('ascii', 0, 4), 'RIFF');
  assert.equal(header.readUInt16LE(22), 1, 'mono');
  assert.equal(header.readUInt32LE(24), 44_100);

  await new Promise(resolve => setImmediate(resolve));
  const body = await (await fetch(`${http.url}/session`)).json() as any;
  const spoken = body.messages.findIndex((m: any) => m.role === 'segment' && m.text === 'Voice drop (0:02)');
  assert.ok(spoken >= 0, 'the drop is in the booth');
  assert.equal(body.messages[spoken + 1].meta.action, 'drop');
  assert.equal(body.messages[spoken + 1].text, 'A voice drop put on air by the operator');
  const window = session.windowMessages().map(m => m.content).join('\n');
  assert.doesNotMatch(window, /Voice drop/, 'no prompt reads it');
});

test('an m4a take is taken too', async () => {
  const r = await upload(tone(1, 'm4a'), 'take.m4a');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(aired.length, 1);
});

test('a drop past the longest is refused and leaves nothing', async () => {
  const before = drops().length;
  const r = await upload(tone(DROP_MAX_SEC + 3));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /the longest is 88\.5 s/);
  assert.equal(aired.length, 0);
  assert.equal(drops().length, before);
});

test('a drop just past the longest names its own length, never the longest', async () => {
  const r = await upload(tone(DROP_MAX_SEC + 0.3));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^the drop is 88\.[89] s; the longest is 88\.5 s$/);
});

test('a drop under the shortest is refused and leaves nothing', async () => {
  const before = drops().length;
  const r = await upload(tone(DROP_MIN_SEC / 2));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /too short/);
  assert.equal(aired.length, 0);
  assert.equal(drops().length, before);
});

test('a stereo take is levelled to the voice target as the mono clip it airs as', async () => {
  const r = await upload(tone(3));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const m = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', aired[0].wavPath, '-af', 'ebur128', '-f', 'null', '-']);
  const lufs = Number(/I:\s*(-?\d+(?:\.\d+)?) LUFS/.exec(m.stderr.toString().slice(m.stderr.toString().lastIndexOf('Summary:')))?.[1]);
  assert.ok(Math.abs(lufs - VOICE_TARGET_LUFS) < 1, `measured ${lufs} LUFS`);
});

test('a station that cannot write the drop answers 500, not a refused take', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root writes through a read-only mode');
  const before = drops().length;
  chmodSync(config.piper.outDir, 0o500);
  try {
    const r = await upload(tone(1));
    assert.equal(r.status, 500);
    assert.match(r.body.error, /Permission denied/);
    assert.equal(aired.length, 0);
  } finally {
    chmodSync(config.piper.outDir, 0o755);
  }
  assert.equal(drops().length, before);
});

test('bytes that are not audio are refused and leave nothing', async () => {
  const before = drops().length;
  const r = await upload(Buffer.from('not a wav at all'.repeat(200)));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /could not be read as audio/);
  assert.equal(drops().length, before);
});

test('the wrong file type, or no file, is refused', async () => {
  const typed = await upload(tone(1), 'take.txt');
  assert.equal(typed.status, 400);
  assert.match(typed.body.error, /not \.txt/);
  const none = await upload(null);
  assert.equal(none.status, 400);
  assert.equal(none.body.error, 'file is required');
});

test('a drop the queue turns down is a 502 and leaves nothing', async () => {
  const before = drops().length;
  const realAnnounce = q.announce;
  q.announce = async () => ({ accepted: false, deferred: false, completed: Promise.resolve(false) });
  try {
    const r = await upload(tone(1));
    assert.equal(r.status, 502);
  } finally {
    q.announce = realAnnounce;
  }
  assert.equal(drops().length, before);
});
