// GET /now-playing/peaks (routes/now-playing-peaks.ts, #2585): the on-air
// track's bars for a listener's player. Driven through a real Express app over
// the analyzer's own writer, so the scope (on air, the recent window, the row
// up next, nothing else), the play's cue span, the station gate and the cache
// headers are the route's own behaviour. The bars themselves are the admin
// read's rule, pinned in track-peaks.test.ts.
//
// Run: `npm test -- now-playing-peaks`.
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-now-playing-peaks-'));
process.env.STATE_DIR = stateDir;
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASS = 'admin-pass';

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const { queue } = await import('../src/broadcast/queue.js');
const { router } = await import('../src/routes/now-playing-peaks.js');
const { router: adminPeaks } = await import('../src/routes/library/peaks.js');
const { listenerPlay, cueInFor, cueOutFor } = await import('../src/broadcast/heard-play-policy.js');
const { nowPlayingPeaksSchema } = await import('../src/schemas/peaks.js');

await library.load();
const song = { title: 'Song', artist: 'Artist', album: 'Album', duration: 240 };
const series = (lufs: number[]) => ({ startMs: 3000, stepMs: 1000, lufs });
const body = Array.from({ length: 238 }, (_, i) => (i < 20 ? -260 : -90));
const WHOLE = { loudnessLufs: -10.1, peakDb: -0.3, samplePeakDb: -0.6, loudnessRangeLu: 6.2, version: 2 };
const measure = (id: string) => db.writeFacetResults(id, {
  source: 'url',
  loudness: { ...WHOLE, curve: { whole: series(body) } },
  // The edges facet outranks the window trim, so the auto-playlist case
  // leaves it out to read the window's lead silence.
  ...(id === 'auto-song' ? {} : { edges: { leadMs: 0, tailMs: 900, durationMs: 240_480 } }),
} as never);
for (const id of ['live', 'prev', 'older-1', 'older-2', 'too-old', 'next', 'later', 'auto-song', 'unmeasured', 'library-only']) {
  db.upsertTrackMeta(id, song);
}
for (const id of ['live', 'prev', 'older-1', 'older-2', 'too-old', 'next', 'later', 'auto-song', 'library-only']) measure(id);

const app = express();
app.use(router);
app.use(adminPeaks);
const { server, url: base } = await listen(app);

after(async () => {
  server.close();
  library.shutdown();
  await removeTempDir(stateDir);
});

async function get(path: string, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as any };
}

let onAir: string | null = 'live';
queue.getNowPlaying = (async () => (onAir ? { subsonic_id: onAir, title: onAir, artist: 'A' } : null)) as never;

const play = (id: string, extra: Record<string, unknown> = {}) => ({
  track: { id, title: id, artist: 'A' },
  startedAt: new Date().toISOString(),
  sent: true,
  ...extra,
});

beforeEach(async () => {
  onAir = 'live';
  // A drained request: the queue stamped the cues it handed Liquidsoap.
  queue.current = play('live', { source: 'request', cueInSec: 5.75, cueOutSec: 230.2 }) as never;
  queue.history = [
    play('prev', { source: 'dj' }),
    play('older-1', { source: 'dj' }),
    play('older-2', { source: 'dj' }),
    play('too-old', { source: 'dj' }),
  ] as never;
  queue.upcoming = [
    play('next', { source: 'dj', sent: false }),
    play('later', { source: 'dj', sent: false }),
  ] as never;
  await settings.update({ privacy: { privatePlayer: false, listenerAuth: false }, silenceTrim: { enabled: false } } as never);
});

test('the on-air track: the admin read\'s bars, plus the span its play airs', async () => {
  const r = await get('/now-playing/peaks?n=120');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'private, no-cache');
  assert.ok(r.headers.get('etag'), 'an ETag, so a player that asks again gets a 304');
  const admin = await get('/library/track/live/peaks?n=120', {
    Authorization: `Basic ${Buffer.from('admin:admin-pass').toString('base64')}`,
  });
  assert.deepEqual(r.body, { ...admin.body, play: 'on-air', cueInMs: 5750, cueOutMs: 230_200 });
  assert.equal(r.body.peaks.length, 120);
  assert.equal(r.body.durationMs, 240_480);
  assert.deepEqual((await get('/now-playing/peaks?n=120&songId=live')).body, r.body, 'naming it is the same answer');

  // node:http, not fetch: fetch adds Cache-Control: no-cache to a conditional
  // request, which a server must answer in full.
  const again = await new Promise<number>((resolve, reject) => {
    http.get(`${base}/now-playing/peaks?n=120`, { headers: { 'If-None-Match': r.headers.get('etag')! } }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    }).on('error', reject);
  });
  assert.equal(again, 304);
});

test('a listener behind the live edge gets the track it is hearing, within the recent window only', async () => {
  const prev = await get('/now-playing/peaks?songId=prev');
  assert.equal(prev.status, 200);
  assert.equal(prev.body.play, 'recent');
  assert.equal(prev.body.cueInMs, null, 'a play with no cue starts at the file\'s start');
  assert.equal(prev.body.cueOutMs, null);
  assert.equal((await get('/now-playing/peaks?songId=older-2')).status, 200);

  const old = await get('/now-playing/peaks?songId=too-old');
  assert.equal(old.status, 409, 'the fourth play back is outside the window');
  assert.equal(old.body.songId, 'live');
  assert.equal(old.headers.get('cache-control'), 'no-store');
});

test('the first row up next answers, as a forecast; nothing past it, and no library walk', async () => {
  const next = await get('/now-playing/peaks?songId=next');
  assert.equal(next.status, 200);
  assert.equal(next.body.play, 'next');
  assert.equal(next.body.peaks.length, 200);
  assert.equal((await get('/now-playing/peaks?songId=later')).status, 409, 'only the first row');
  assert.equal((await get('/now-playing/peaks?songId=library-only')).status, 409, 'a measured library track the station is not airing');
  assert.equal((await get('/now-playing/peaks?songId=never-heard-of-it')).status, 409);
  assert.equal((await get(`/now-playing/peaks?songId=${'x'.repeat(201)}`)).status, 400);
});

test('an unmeasured track answers null with the reason; nothing on air is a 409', async () => {
  onAir = 'unmeasured';
  queue.current = play('unmeasured', { source: 'dj' }) as never;
  const r = await get('/now-playing/peaks');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { id: 'unmeasured', play: 'on-air', peaks: null, reason: 'not-measured' });

  onAir = 'not-in-library';
  queue.current = play('not-in-library', { source: 'dj' }) as never;
  assert.equal((await get('/now-playing/peaks')).status, 404);

  onAir = null;
  const none = await get('/now-playing/peaks');
  assert.equal(none.status, 409);
  assert.equal(none.body.songId, null);
});

test('an auto-playlist play takes its span from the trim policy its playlist line carried', async () => {
  db.upsertTrackAnalysis('auto-song', { leadSilenceMs: 6000, tailSilenceMs: 0, tailStartMs: 240_000 } as never);
  await settings.update({ silenceTrim: { enabled: true, minGapMs: 1500 } } as never);
  onAir = 'auto-song';
  queue.current = play('auto-song', { source: 'auto', cueInSec: 99 }) as never;
  const r = await get('/now-playing/peaks');
  assert.equal(r.status, 200);
  assert.equal(r.body.cueInMs, 5750, 'the policy (6 s of lead less its pre-roll), never a stray stamp on an auto play');
});

test('a private station keeps the read behind the station password', async () => {
  await settings.update({ privacy: { privatePlayer: true, password: 'letmein' } } as never);
  assert.equal((await get('/now-playing/peaks')).status, 401);
  assert.equal((await get('/now-playing/peaks', { 'x-station-auth': 'letmein' })).status, 200);
});

test('a play brought in by a stem clip starts where the clip does, while it is on air and after', async () => {
  // Limitless, 25 Dec 2026: 13.5 s of clip, then its file from 20.9 s.
  const out = { source: 'dj', cueOutSec: 200, stemBlend: { clipPath: '/c.wav', clipSec: 13.5 } };
  const before = play('prev', out) as any;
  before.track.crossSec = 0.3;
  const stem = { source: 'dj', stemSeam: true, cueInSec: 20.9, cueOutSec: 173.4 };
  queue.current = play('live', stem) as never;
  queue.history = [before] as never;
  assert.deepEqual([(await get('/now-playing/peaks')).body].map((b) => [b.cueInMs, b.cueOutMs]), [[7700, 173_400]]);

  // Heard a buffer late: the same play, one back.
  onAir = 'next';
  queue.current = play('next', { source: 'dj' }) as never;
  queue.history = [play('live', stem), before] as never;
  assert.equal((await get('/now-playing/peaks?songId=live')).body.cueInMs, 7700);
});

test('the policy: a clip that plays the whole head starts at the file\'s start, and one that takes a play out carries it on', () => {
  const stem = { source: 'dj', stemSeam: true, cueInSec: 20, cueOutSec: 200 };
  assert.equal(cueInFor(stem, () => 3, 20), null);
  assert.equal(cueInFor(stem, () => 3, 21.5), null, 'a head played slowed');
  assert.equal(cueInFor({ ...stem, cueInSec: undefined, stemCueInSec: 20 }, () => 3, 12), 8);
  assert.equal(cueInFor({ ...stem, stemSeam: false }, () => 3, 12), 20, 'only into a stem seam');
  assert.equal(cueOutFor(stem, () => 3, 4), 204);
  assert.equal(cueOutFor({ source: 'dj' }, () => 3, 4), null);
});

test('the policy: a stem-blended play starts at byte zero when its clip was not measured; an unsent row is not stamped yet', () => {
  const blended = { track: { id: 'a' }, source: 'dj', sent: true, stemSeam: true, cueInSec: 7.7, cueOutSec: 200 };
  assert.equal(cueInFor(blended, () => 3), null);
  assert.equal(cueOutFor(blended, () => 3), 200);

  // An unsent row up next answers with no record, so the cues are the policy's
  // forecast, not a stamp the drain may still change.
  const unsent = { track: { id: 'a' }, source: 'dj', sent: false, cueInSec: 7.7 };
  const forecast = listenerPlay('a', 'x', null, [], [unsent]);
  assert.deepEqual(forecast, { play: null, when: 'next' });
  assert.equal(cueInFor(forecast!.play, () => 3), 3, 'an unsent row is asked of the policy');
  assert.equal(cueOutFor(forecast!.play, () => null), null);
  const sent = { ...unsent, sent: true };
  assert.deepEqual(listenerPlay('a', 'x', null, [], [sent]), { play: sent, when: 'next' }, 'a sent row carries its stamp');

  // cueInFor is the rule /lyrics/current had: a record's stamp wins whatever its
  // `sent`, and only an auto play or no record asks the policy.
  assert.equal(cueInFor(unsent, () => 3), 7.7);
  assert.equal(cueInFor({ ...unsent, source: 'auto' }, () => 3), 3);

  // The row up next is never the on-air track itself.
  const cur = { track: { id: 'x' } };
  assert.deepEqual(listenerPlay('x', 'x', cur, [], [{ track: { id: 'x' } }]), { play: cur, when: 'on-air' });
});

test('the answer schema: a `play` this client does not know reads as next, never as final', () => {
  const ok = { id: 'a', peaks: null };
  assert.equal(nowPlayingPeaksSchema.parse({ ...ok, play: 'cued' }).play, 'next');
  assert.equal(nowPlayingPeaksSchema.parse(ok).play, 'next');
  assert.equal(nowPlayingPeaksSchema.parse({ ...ok, play: 'recent' }).play, 'recent');
});
