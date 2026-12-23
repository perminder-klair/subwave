// Fade out now (S7, perminder-klair/subwave-pro#54; broadcast/fade-policy.ts,
// the ramp in radio.liq's FADE OUT NOW block). What regresses here does so on
// air:
//
//  - The fade's length is the station's crossfade, held to 3–15 s, and the
//    answer says it, with when the fade started.
//  - A targeted fade is refused with skip's reasons once its track has gone,
//    a track already inside the fade plus its own crossfade is refused as
//    `ending`, and one with a stem-blend clip queued behind it (the clip is its
//    own tail) as `blend-queued`; none reaches the mixer.
//  - What follows is `pending` until the held pick's commit settles, then
//    `queued` or `fallback` on the seam read's fade, as skip's answer says.
//  - One fade at a time; a mixer without `fade_out` answers 503.
//  - While it runs, GET /dj/seam carries it; every seam read advertises the
//    length; a new track or an idle pause ends it.
//  - The press resets auto-return and writes its booth line.
//  - radio.liq: the gain rides the music bus into the first duck as a track
//    amplify, the ramp's command exists, a new item or idle_on cancels it, and
//    an operator skip mid-fade is the same hard switch as the fade's own.
//
// Driven over HTTP against the real dj router, with a fake mixer on the telnet
// port, as targeted-skip.test.ts does.
//
// Run: npm test -- fade

import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const commands: string[] = [];
let fadeReply = 'OK';
const mixer = createServer(socket => socket.once('data', data => {
  const cmd = data.toString().trim();
  commands.push(cmd);
  const reply = cmd.startsWith('fade_out ') ? fadeReply : 'OK';
  socket.end(`${reply}\r\nEND\r\n`);
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-fade-'));
process.env.STATE_DIR = root;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { config } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const policy = await import('../src/broadcast/fade-policy.js');
const { queue } = await import('../src/broadcast/queue.js');
const { seamReadSchema } = await import('../src/schemas/transitions.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');

await settings.load();
const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
const noCommit = async () => ({ pending: false, committed: false, waitedMs: 0 });
q.commitBeforeSkip = noCommit;

const app = express();
app.use(express.json());
app.use(djRouter);
const http = await listen(app);

after(async () => {
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

/** A track on air `elapsedSec` into its `durationSec`, as the mixer and the queue both see it. */
function onAir(id: string, { elapsedSec = 30, durationSec = 240 } = {}) {
  const startedMs = Date.now() - elapsedSec * 1000;
  writeFileSync(config.liquidsoap.nowPlayingFile, JSON.stringify({
    title: `Song ${id}`, artist: 'Artist', album: 'Album', subsonic_id: id,
    filename: `/tmp/${id}.mp3`, timestamp: Math.floor(startedMs / 1000) - 5,
  }));
  queue.current = {
    track: { id, title: `Song ${id}`, artist: 'Artist', duration: durationSec },
    startedAt: new Date(startedMs).toISOString(),
    source: 'request',
  } as any;
}

async function fade(body?: unknown) {
  const res = await fetch(`${http.url}/dj/fade`, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}

beforeEach(async () => {
  commands.length = 0;
  fadeReply = 'OK';
  q._fade = null;
  q.commitBeforeSkip = noCommit;
  queue.upcoming = [];
  for (const f of [config.liquidsoap.nowPlayingFile, config.liquidsoap.jinglePlayingFile, config.liquidsoap.bedPlayingFile, config.liquidsoap.pauseTalkPlayingFile]) {
    rmSync(f, { force: true });
  }
  await settings.update({ crossfadeDuration: 10 } as never);
  session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' }, weather: null, festival: null, dominantMood: 'calm', activeShow: null } as any);
});

// ── the policy, pure ─────────────────────────────────────────────────────────

test('the length is the station crossfade, held to 3–15 s', () => {
  assert.equal(policy.fadeSecFor(10), 10);
  assert.equal(policy.fadeSecFor(0), 3);
  assert.equal(policy.fadeSecFor(1.2), 3);
  assert.equal(policy.fadeSecFor(30), 15);
  assert.equal(policy.fadeSecFor(6.25), 6.3);
  assert.equal(policy.fadeSecFor('junk'), 3);
});

test('a queued stem blend refuses before the clock does; what follows, said honestly', () => {
  assert.equal(policy.fadeRefusal({ remainingSec: 200, fadeSec: 10, crossSec: 10, blendQueued: true }), 'blend-queued');
  assert.equal(policy.fadeRefusal({ remainingSec: 15, fadeSec: 10, crossSec: 10, blendQueued: false }), 'ending');
  assert.equal(policy.fadeRefusal({ remainingSec: 200, fadeSec: 10, crossSec: 10, blendQueued: false }), null);
  assert.equal(policy.fadeNextAtPress(0), 'fallback');
  assert.equal(policy.fadeNextAtPress(2), 'pending');
  assert.equal(policy.fadeNextAfterCommit({ committed: true }, 1_000, 2_000), 'queued');
  assert.equal(policy.fadeNextAfterCommit({ committed: true }, 3_000, 2_000), 'fallback', 'landed after the fade\'s own skip');
  assert.equal(policy.fadeNextAfterCommit({ committed: false }, 1_000, 2_000), 'fallback');
});

test('too late: inside the fade plus the track\'s own crossfade; unknown never is', () => {
  assert.equal(policy.fadeTooLate({ remainingSec: 21, fadeSec: 10, crossSec: 10 }), true);
  assert.equal(policy.fadeTooLate({ remainingSec: 21.5, fadeSec: 10, crossSec: 10 }), false);
  assert.equal(policy.fadeTooLate({ remainingSec: 5, fadeSec: 3, crossSec: 0 }), false);
  assert.equal(policy.fadeTooLate({ remainingSec: null, fadeSec: 10, crossSec: 10 }), false);
});

// ── the station ─────────────────────────────────────────────────────────────

test('a fade asks the mixer, says its length and start, and shows on the seam read', async () => {
  onAir('A');
  queue.upcoming = [{ track: { id: 'B', title: 'Song B', artist: 'Artist' }, requestedBy: 'studio', operator: true } as any];
  q.commitBeforeSkip = async () => ({ pending: true, committed: true, waitedMs: 0 });
  const before = Date.now();
  const r = await fade({ expectId: 'A' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(commands.includes('fade_out 10'), `the mixer was asked: ${commands.join(', ')}`);
  assert.equal(r.body.fade.trackId, 'A');
  assert.equal(r.body.fade.title, 'Song A');
  assert.equal(r.body.fade.durationSec, 10);
  assert.ok(r.body.fade.startedAt >= before);
  // Something is queued, but its commit has not been waited on: not yet known.
  assert.equal(r.body.next, 'pending');
  assert.equal(r.body.fade.next, 'pending');

  const seam = seamReadSchema.parse(await (await fetch(`${http.url}/dj/seam`)).json());
  assert.deepEqual(seam.fadeOut, { durationSec: 10 });
  // The same fade, its commit since landed.
  assert.deepEqual(seam.fade, { ...r.body.fade, next: 'queued' });

  // The booth line, at the moment it landed.
  const line = session.getSession()!.messages.find(m => m.kind === 'operator')!;
  assert.equal(line.text, 'Faded out by the operator: "Song A" by Artist');
  assert.equal(line.meta.action, 'fade');
  assert.ok(Date.parse(line.meta.airedAt as string) >= before);

  // A second press while it runs.
  const again = await fade();
  assert.equal(again.status, 409);
  assert.equal(again.body.reason, 'already-fading');
});

test('with nothing queued the fallback follows, and the answer says so', async () => {
  onAir('A');
  const r = await fade();
  assert.equal(r.status, 200);
  assert.equal(r.body.next, 'fallback');
});

test('next stays pending until the commit lands, then says what followed', async () => {
  onAir('A');
  queue.upcoming = [{ track: { id: 'B', title: 'Song B', artist: 'Artist' }, requestedBy: 'studio', operator: true } as any];
  let settle!: (prep: { pending: boolean; committed: boolean; waitedMs: number }) => void;
  q.commitBeforeSkip = () => new Promise(resolve => { settle = resolve; });
  const r = await fade();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.next, 'pending', 'the press does not wait for the commit');
  assert.equal(queue.fadeOnAir()!.next, 'pending');
  settle({ pending: true, committed: true, waitedMs: 400 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(seamReadSchema.parse(queue.seamRead()).fade!.next, 'queued');

  // A commit that never lands leaves the fallback to follow.
  q._fade = null;
  q.commitBeforeSkip = async () => ({ pending: true, committed: false, waitedMs: 20_000 });
  const again = await fade();
  assert.equal(again.body.next, 'pending');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queue.fadeOnAir()!.next, 'fallback');
});

test('a stem-blend clip queued behind the track refuses the fade', async () => {
  onAir('A');
  (queue.current as any).stemBlend = { clipPath: '/tmp/A-B.wav' };
  queue.upcoming = [{ track: { id: 'B', title: 'Song B', artist: 'Artist' }, stemSeam: true, sent: true } as any];
  const r = await fade({ expectId: 'A' });
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'blend-queued');
  assert.ok(!commands.some(c => c.startsWith('fade_out')), 'nothing reached the mixer');
  assert.equal(queue.fadeOnAir(), null);
});

test('a targeted fade whose track has gone fades nothing', async () => {
  onAir('B');
  const r = await fade({ expectId: 'A' });
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'track-changed');
  assert.equal(r.body.onAirId, 'B');
  assert.ok(!commands.some(c => c.startsWith('fade_out')), 'nothing reached the mixer');
  assert.equal(session.getSession()!.messages.filter(m => m.kind === 'operator').length, 0, 'no booth line');
});

test('a track about to end on its own is left to end', async () => {
  onAir('A', { elapsedSec: 225, durationSec: 240 }); // 15 s left, inside 10 + 10 + 1
  const r = await fade({ expectId: 'A' });
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'ending');
  assert.ok(!commands.some(c => c.startsWith('fade_out')));
});

test('a mixer without fade_out answers 503, and one already fading 409', async () => {
  onAir('A');
  fadeReply = 'ERROR: unknown command, type "help" to get a list of commands.';
  const old = await fade();
  assert.equal(old.status, 503);
  assert.equal(old.body.reason, 'mixer-too-old');
  fadeReply = 'BUSY';
  const busy = await fade();
  assert.equal(busy.status, 409);
  assert.equal(busy.body.reason, 'already-fading');
});

test('the fade is gone from the seam read once it ends, a new track starts or the room empties', async () => {
  onAir('A');
  const over = { trackId: 'A', title: 'Song A', artist: 'Artist', startedAt: Date.now() - 60_000, durationSec: 10, next: 'queued' };
  q._fade = over;
  assert.equal(queue.fadeOnAir(), null, 'long over');
  assert.equal(seamReadSchema.parse(queue.seamRead()).fade, undefined);
  assert.equal(q._fade, over, 'a read changes nothing');

  q._fade = { trackId: 'A', title: 'Song A', artist: 'Artist', startedAt: Date.now(), durationSec: 10, next: 'queued' };
  queue.noteIdlePauseStart();
  assert.equal(queue.fadeOnAir(), null, 'idle_on cancels the ramp, so the queue forgets it');

  q._fade = { trackId: 'A', title: 'Song A', artist: 'Artist', startedAt: Date.now(), durationSec: 10, next: 'queued' };
  q.lastSeenKey = null;
  queue.onTrackStarted({ title: 'Song C', artist: 'Artist', subsonic_id: 'C', timestamp: Math.floor(Date.now() / 1000) } as any);
  assert.equal(queue.fadeOnAir(), null, 'a new track ends it');
});

test('radio.liq: the ramp on the music bus, its command, and what cancels it', () => {
  const liq = readFileSync(new URL('../../liquidsoap/radio.liq', import.meta.url), 'utf8');
  // A track amplify on the bus into the first duck, never a source wrapper.
  assert.match(liq, /normal=track\.audio\.amplify\(override=null, fade_out_gain, bus_tracks\.audio\)/);
  assert.match(liq, /server\.register\(\s*"fade_out",/);
  // The delayed skip only for the fade it belongs to, and it leaves the gain
  // at 0 for the seam to reset.
  assert.match(liq, /if fade_out_gen\(\) == gen then\s+#[^\n]*\n\s+fade_out_skip\(\)/);
  // The skip that ends a fade: a new generation (a delayed skip still waiting
  // stands down), the pending flag for the hard switch, then the skip.
  const skipFn = liq.slice(liq.indexOf('def fade_out_skip() ='), liq.indexOf('def fade_out_skip() =') + 700);
  assert.match(skipFn, /^def fade_out_skip\(\) =\s+fade_out_gen := fade_out_gen\(\) \+ 1\s+gen = fade_out_gen\(\)\s+fade_out_skip_pending := true\s+try\s+music_bus\.skip\(\)/);
  // An operator skip while a fade runs takes the same hard switch, never a
  // crossfade that brings the faded track back up once on_meta resets the gain.
  const skipCmd = liq.slice(liq.indexOf('"skip",'), liq.indexOf('"fade_out",'));
  assert.match(liq, /def skip_music\(\) =\s+if fade_out_start\(\) >= 0\. then[\s\S]{0,120}?\n\s+fade_out_skip\(\)\s+else\s+music_bus\.skip\(\)\s+end\s+end/);
  assert.match(skipCmd, /\n\s+skip_music\(\)\s+"OK"/);
  assert.match(liq, /\nmic_hold_skip := skip_music\n/);
  const holdEnd = liq.slice(liq.indexOf('"mic_hold_end",'), liq.indexOf('"mic_hold_cancel",'));
  assert.match(holdEnd, /\n\s+skip_music\(\)\s+"OK"/);
  // Every skip ends the music chain's track alone. On the final source it also
  // ended the voice or link clip on air (#2750).
  assert.doesNotMatch(liq, /^(?!\s*#).*\bradio\.skip\(\)/m);
  // That seam is a hard switch: the incoming track alone, with no tail of the
  // faded one (measured live: a crossfade there brought the tail back at full
  // level, because the bus gain is downstream of cross).
  assert.match(liq, /def fade_out_transition\(a, b\) =\s+if fade_out_skip_pending\(\) then[\s\S]{0,200}?fade_out_start := -1\.[\s\S]{0,120}?\(b\.source : source\)\s+else\s+dj_transition\(a, b\)/);
  assert.match(liq, /persist_override=true,\n[^\n]*\n\s+fade_out_transition,\n\s+music\n\)/);
  // A safety net restores the gain when no seam follows the skip.
  assert.match(skipFn, /if fade_out_skip_pending\(\) and fade_out_gen\(\) == gen then[\s\S]{0,160}?cancel_fade_out\(\)/);
  // Every new item and idle_on cancel it.
  const onMeta = liq.slice(liq.indexOf('def on_meta(m) ='), liq.indexOf('def on_meta(m) =') + 300);
  assert.match(onMeta, /fade_out_on_new_item\(\)/);
  assert.match(liq, /def fade_out_on_new_item\(\) =\s+if not fade_out_skip_pending\(\) then cancel_fade_out\(\) end/);
  const idleOn = liq.slice(liq.indexOf('"idle_on",'), liq.indexOf('"idle_off",'));
  assert.match(idleOn, /cancel_fade_out\(\)/);
});
