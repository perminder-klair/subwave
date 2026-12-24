// A held segment about one track airs only at the change out of that track
// (#2756, part of #2275). A now-playing dig held for a change, while a link
// took that boundary or the singer was coming in, used to air at a later one
// and back-announce an older song. It is now dropped there, and a held segment
// about no track is untouched. A pause-and-talk break, which follows whichever
// track plays ahead of the item it is armed before, is only taken when that is
// the dig's own track, and a dig that reaches its own change with no break
// armed airs there ducked rather than waiting for one.
// Run: `npm test -- held-track-line`.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';

import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir('subwave-held-track-line-');
process.env.STATE_DIR = root;
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';

const { config } = await import('../src/config.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const { queue } = await import('../src/broadcast/queue.js');

const voice = join(root, 'dig.wav');
await writeSilentWav(voice, 1_000);

const logs: string[] = [];
const q = queue as any;
const origLog = q.log.bind(q);
q.log = (tag: string, msg: string) => { logs.push(msg); origLog(tag, msg); };

const HBHG = { id: 'hbhg', title: 'Hey Boy Hey Girl', artist: 'The Chemical Brothers', duration: 291 };
const BULLET = { id: 'bullet', title: 'Bullet Proof', artist: 'Morcheeba', duration: 250 };
const NEXT = { id: 'next', title: 'Next Song', artist: 'Someone', duration: 200 };

const clip = (text = 'That was the Chemical Brothers, the lead single from Surrender.') =>
  ({ text, wavPath: voice, persona: null, meta: {} }) as any;
const np = (t: { id: string; title: string; artist: string }) => ({ subsonic_id: t.id, title: t.title, artist: t.artist }) as any;
const onAir = (track: Record<string, unknown> | null) => {
  q.current = track ? { track, startedAt: new Date(Date.now() - 60_000).toISOString(), source: 'dj' } : null;
};
const intro = () => existsSync(config.liquidsoap.introFile) ? readFileSync(config.liquidsoap.introFile, 'utf8') : '';
const settle = () => new Promise(r => setTimeout(r, 100));

function reset() {
  q._pendingVoice = null;
  q.upcoming = [];
  logs.length = 0;
  rmSync(config.liquidsoap.introFile, { force: true });
}

after(async () => {
  q.log = origLog;
  await removeTempDir(root);
});

test('a dig held during its own track airs at the change out of it', async () => {
  reset();
  onAir(HBHG);
  assert.equal(queue.holdForNextTrack('now-playing-dig', [clip()], { about: { id: HBHG.id, title: HBHG.title, artist: HBHG.artist } }), true);
  await queue.airPendingVoice(np(BULLET));
  await settle();
  assert.equal(q._pendingVoice, null);
  assert.match(intro(), /dig\.wav/, 'it aired');
  assert.ok(!logs.some(l => /^Dropped pending/.test(l)), logs.join('\n'));
});

test('a dig that waited past its own track is dropped at the next change, not aired of an older song', async () => {
  reset();
  // Held during "Hey Boy Hey Girl"; that change was taken (a link, the vocal
  // runway, an open mic), so "Bullet Proof" is the track ending now.
  onAir(BULLET);
  assert.equal(queue.holdForNextTrack('now-playing-dig', [clip()], { about: { id: HBHG.id, title: HBHG.title, artist: HBHG.artist } }), true);
  await queue.airPendingVoice(np(NEXT));
  await settle();
  assert.equal(q._pendingVoice, null, 'the slot is freed');
  assert.equal(intro(), '', 'nothing aired');
  assert.ok(
    logs.includes('Dropped pending now-playing-dig — it is about "Hey Boy Hey Girl", and the track ending here is "Bullet Proof"'),
    logs.join('\n'),
  );
});

test('an auto-playlist track with no id is matched on its title', async () => {
  reset();
  onAir({ id: null, title: 'Hey Boy Hey Girl', artist: 'The Chemical Brothers' });
  assert.equal(queue.holdForNextTrack('now-playing-dig', [clip()], { about: { id: null, title: 'Hey Boy Hey Girl', artist: 'The Chemical Brothers' } }), true);
  await queue.airPendingVoice(np(BULLET));
  await settle();
  assert.match(intro(), /dig\.wav/);
});

test('a held segment about no track still airs at a later change', async () => {
  reset();
  // The same wait, for a segment with no `about`: the rule never reaches it.
  onAir(BULLET);
  assert.equal(queue.holdForNextTrack('weather', [clip('Clear skies tonight.')]), true);
  assert.equal(q._pendingVoice?.about, null);
  await queue.airPendingVoice(np(NEXT));
  await settle();
  assert.equal(q._pendingVoice, null);
  assert.match(intro(), /dig\.wav/, 'the weather clip aired');
  assert.ok(!logs.some(l => /^Dropped pending/.test(l)), logs.join('\n'));
});

// The break's silence is pushed ahead of `item`, so it follows the track that
// plays before `item`: the previous queued row, or the one on air.
function pendingBreak(about: Record<string, unknown> | null) {
  q._pendingVoice = {
    kind: 'now-playing-dig', clips: [clip()], daypart: null, exchange: false, t: Date.now(), pauseTalk: true, about,
  };
}
const row = (track: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ track: { ...track }, sent: false, ...extra });

test('a pause-and-talk dig takes no break that would follow a later track than its own', async () => {
  reset();
  onAir(HBHG);
  pendingBreak({ id: HBHG.id, title: HBHG.title, artist: HBHG.artist });
  const item = row(NEXT);
  q.upcoming = [row(BULLET, { sent: true }), item];
  assert.equal(await queue.maybePushPauseTalk(item), false);
  assert.equal(q._pendingVoice?.pauseTalk, false, 'it keeps ducked boundary delivery');
  assert.equal(q._pendingVoice?.pauseId, undefined, 'no silence was armed');
  assert.ok(logs.some(l => /the break would follow a later track than the one it is about/.test(l)), logs.join('\n'));
});

test('a pause-and-talk dig whose own track plays ahead of the item passes the check', async () => {
  // Each seam is owned by a listener request, so arming stops at the request
  // rule just after this one: the log line it writes proves the dig's check
  // let it through, without arming a real silence.
  for (const [label, upcoming, about] of [
    ['the track on air', () => [row(BULLET, { requestedBy: 'Sam' })], HBHG],
    ['the previous queued row', () => [row(BULLET, { sent: true }), row(NEXT, { requestedBy: 'Sam' })], BULLET],
  ] as const) {
    reset();
    onAir(HBHG);
    pendingBreak({ id: about.id, title: about.title, artist: about.artist });
    q.upcoming = upcoming();
    const item = q.upcoming[q.upcoming.length - 1];
    assert.equal(await queue.maybePushPauseTalk(item), false);
    assert.ok(!logs.some(l => /would follow a later track/.test(l)), `${label}: ${logs.join('\n')}`);
    assert.ok(logs.some(l => /listener request owns this seam/.test(l)), `${label}: ${logs.join('\n')}`);
  }
});

test('a pause-and-talk segment about no track is never stopped by it', async () => {
  reset();
  onAir(HBHG);
  pendingBreak(null);
  q._pendingVoice.kind = 'news';
  const item = row(NEXT, { requestedBy: 'Sam' });
  q.upcoming = [row(BULLET, { sent: true }), item];
  assert.equal(await queue.maybePushPauseTalk(item), false);
  assert.ok(!logs.some(l => /would follow a later track/.test(l)), logs.join('\n'));
  assert.ok(logs.some(l => /listener request owns this seam/.test(l)), logs.join('\n'));
});

// A break is armed only when the track after the boundary is pushed, so a
// segment held after that track was already sent reaches the change unarmed.
// #2440 holds an ordinary one for the next push to arm. A dig held so would
// meet the check above at that push (the break would follow a later track)
// and be dropped at the next change: it never aired. It falls back to ducked
// speech at its own change instead.
test('a pause-and-talk dig held after the next track was sent airs ducked at its own change', async () => {
  reset();
  onAir(HBHG);
  q.upcoming = [row(BULLET, { sent: true })];
  const about = { id: HBHG.id, title: HBHG.title, artist: HBHG.artist };
  assert.equal(queue.holdForNextTrack('now-playing-dig', [clip()], { about, pauseTalk: true }), true);
  await q.drainToLiquidsoap();
  assert.equal(q._pendingVoice?.pauseId, undefined, 'nothing unsent was there to arm it');

  await queue.airPendingVoice(np(BULLET));
  await settle();
  assert.equal(q._pendingVoice, null, 'it did not keep its slot for a later change');
  assert.match(intro(), /dig\.wav/, 'it aired at the change out of its own track');
  assert.ok(!logs.some(l => /Holding now-playing-dig — its pause-and-talk break has no silence/.test(l)), logs.join('\n'));
  assert.ok(
    logs.includes('Pause-and-talk now-playing-dig falling back to ducked boundary speech — it is about the track that just ended, and a later break would follow a later one'),
    logs.join('\n'),
  );
});

test('a pause-and-talk segment about no track held the same way still waits for a push to arm its break', async () => {
  reset();
  onAir(HBHG);
  q.upcoming = [row(BULLET, { sent: true })];
  assert.equal(queue.holdForNextTrack('news', [clip('Tonight’s headlines.')], { pauseTalk: true }), true);
  await q.drainToLiquidsoap();

  await queue.airPendingVoice(np(BULLET));
  await settle();
  assert.equal(q._pendingVoice?.kind, 'news', 'the #2440 hold is unchanged');
  assert.equal(q._pendingVoice?.pauseTalk, true);
  assert.equal(intro(), '', 'nothing aired ducked over the song');
  assert.ok(logs.some(l => /Holding news — its pause-and-talk break has no silence/.test(l)), logs.join('\n'));
});
