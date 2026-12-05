// Fade out now (S7, perminder-klair/subwave-pro#54; broadcast/fade-policy.ts,
// the ramp in radio.liq's FADE OUT NOW block). What regresses here does so on
// air:
//
//  - The fade's length is the station's crossfade, held to 3–15 s, and the
//    answer says it, with when the fade started.
//  - A targeted fade is refused with skip's reasons once its track has gone,
//    and a track already inside the fade plus its own crossfade is refused as
//    `ending`; neither reaches the mixer.
//  - One fade at a time; a mixer without `fade_out` answers 503.
//  - While it runs, GET /dj/seam carries it; every seam read advertises the
//    length; a new track or an idle pause ends it.
//  - The press resets auto-return and writes its booth line.
//  - radio.liq: the gain rides the music bus into the first duck as a track
//    amplify, the ramp's command exists, and a new item or idle_on cancels it.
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
q.commitBeforeSkip = async () => ({ pending: false, committed: false, waitedMs: 0 });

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
  const before = Date.now();
  const r = await fade({ expectId: 'A' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(commands.includes('fade_out 10'), `the mixer was asked: ${commands.join(', ')}`);
  assert.equal(r.body.fade.trackId, 'A');
  assert.equal(r.body.fade.title, 'Song A');
  assert.equal(r.body.fade.durationSec, 10);
  assert.ok(r.body.fade.startedAt >= before);
  assert.equal(r.body.next, 'queued');

  const seam = seamReadSchema.parse(await (await fetch(`${http.url}/dj/seam`)).json());
  assert.deepEqual(seam.fadeOut, { durationSec: 10 });
  assert.deepEqual(seam.fade, r.body.fade);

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
  q._fade = { trackId: 'A', title: 'Song A', artist: 'Artist', startedAt: Date.now() - 60_000, durationSec: 10 };
  assert.equal(queue.fadeOnAir(), null, 'long over');
  assert.equal(seamReadSchema.parse(queue.seamRead()).fade, undefined);

  q._fade = { trackId: 'A', title: 'Song A', artist: 'Artist', startedAt: Date.now(), durationSec: 10 };
  queue.noteIdlePauseStart();
  assert.equal(queue.fadeOnAir(), null, 'idle_on cancels the ramp, so the queue forgets it');

  q._fade = { trackId: 'A', title: 'Song A', artist: 'Artist', startedAt: Date.now(), durationSec: 10 };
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
  assert.match(liq, /if fade_out_gen\(\) == gen then\s+#[^\n]*\n\s+fade_out_skip_pending := true\s+try\s+radio\.skip\(\)/);
  // That seam is a hard switch: the incoming track alone, with no tail of the
  // faded one (measured live: a crossfade there brought the tail back at full
  // level, because the bus gain is downstream of cross).
  assert.match(liq, /def fade_out_transition\(a, b\) =\s+if fade_out_skip_pending\(\) then[\s\S]{0,200}?fade_out_start := -1\.[\s\S]{0,120}?\(b\.source : source\)\s+else\s+dj_transition\(a, b\)/);
  assert.match(liq, /persist_override=true,\n[^\n]*\n\s+fade_out_transition,\n\s+music\n\)/);
  // A safety net restores the gain when no seam follows the skip.
  assert.match(liq, /if fade_out_skip_pending\(\) and fade_out_gen\(\) == gen then[\s\S]{0,160}?cancel_fade_out\(\)/);
  // Every new item and idle_on cancel it.
  const onMeta = liq.slice(liq.indexOf('def on_meta(m) ='), liq.indexOf('def on_meta(m) =') + 300);
  assert.match(onMeta, /fade_out_on_new_item\(\)/);
  assert.match(liq, /def fade_out_on_new_item\(\) =\s+if not fade_out_skip_pending\(\) then cancel_fade_out\(\) end/);
  const idleOn = liq.slice(liq.indexOf('"idle_on",'), liq.indexOf('"idle_off",'));
  assert.match(idleOn, /cancel_fade_out\(\)/);
});
