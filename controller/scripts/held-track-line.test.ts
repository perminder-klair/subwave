// A held segment about one track airs only at the change out of that track
// (#2756, part of #2275). A now-playing dig held for a change, while a link
// took that boundary or the singer was coming in, used to air at a later one
// and back-announce an older song. It is now dropped there, and a held segment
// about no track is untouched. A pause-and-talk break, which follows whichever
// track plays ahead of the item it is armed before, is only taken when that is
// the dig's own track.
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
