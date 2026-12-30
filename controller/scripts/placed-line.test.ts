// Lines placed in the queue (broadcast/placed-line.ts): `before` on POST
// /dj/say, /dj/segment and /dj/skill writes and voices the words now, and the
// clip waits before a queued track and airs at the change into it, on the
// placed voice drop's own path (voice-drop-placement.test.ts).
//
// Pinned here:
//   * a placed line shows on its row in GET /state as `{ id, kind, durationSec }`
//     with no words, and the admin GET /dj/placed has the words;
//   * nothing airs until the change; then the line airs with its own words,
//     kind and gain, stays verbatim when raw, carries the operator press beside
//     it, and plays its sound effect under it;
//   * a line written for a part of the day, a DJ session or a host epoch that
//     has passed at its change is dropped, the whole press with it;
//   * a placed line passes to the next row when its own row is removed;
//   * inside a placement a refused place reads as refused (placementRefused),
//     so a runner with a fallback line stops;
//   * an exchange places every line under one id, shows as one entry, and is
//     taken back whole by DELETE /dj/drop/:id;
//   * refusals: a row not queued or airing (409, before anything is written), a
//     segment about its own moment (400 not-placeable), a `before` that is not
//     a string (400);
//   * GET /dj/drop says the station places lines, and which segments;
//   * a prompt written inside a placement never reads the clock.
//
// Driven over HTTP against the real router with the mixer and TTS faked.
//
// Run: npm test -- placed-line

import assert from 'node:assert/strict';
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const mixer = createServer(socket => socket.once('data', () => socket.end('OK\r\nEND\r\n')));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-placed-line-'));
process.env.STATE_DIR = root;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { queue } = await import('../src/broadcast/queue.js');
const session = await import('../src/broadcast/session.js');
const { PLACED_DIR } = await import('../src/broadcast/voice-drop.js');
const { newPlacement, placedLineStale, placementRefused, withPlacement, writingForLater } = await import('../src/broadcast/placed-line.js');
const { buildContextLines } = await import('../src/llm/dj.js');
const { getClockContext } = await import('../src/context.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: publicRouter } = await import('../src/routes/public.js');

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};
q.runPickCycle = () => {};
q.handOverToCoast = () => {};
q._considerIdRotationRecovery = async () => {};
const realAirVoice = q._airVoice;
const realAirExchange = q._airExchange;
const realSpeak = q._speak;
const realPlaySfx = q.playSfx;
let aired: { wavPath: string; text: string; gainDb: number }[] = [];
let exchangeAired: string[] = [];
let sfxPlayed: string[] = [];

const app = express();
app.use(express.json());
app.use(djRouter);
app.use(publicRouter);
const http = await listen(app);

after(async () => {
  q._airVoice = realAirVoice;
  q._airExchange = realAirExchange;
  q._speak = realSpeak;
  q.playSfx = realPlaySfx;
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

const tonePath = join(root, 'tone.wav');
await writeSilentWav(tonePath, 1_000);

type Row = Record<string, any>;
const row = (id: string, extra: Row = {}): Row => ({
  qid: `q-${id}`,
  track: { id, title: `Song ${id}`, artist: 'Artist', duration: 200 },
  requestedBy: 'studio', operator: true, sent: false, ...extra,
});

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${http.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
};
q._airExchange = async (
  _path: string,
  clips: Array<{ text: string; onQueued?: (q: { voiceId: string; clipMs: number; estimatedAirInMs: number }) => void }>,
) => clips.map((clip, index) => {
  exchangeAired.push(clip.text);
  clip.onQueued?.({ voiceId: `placed-${index}`, clipMs: 1000, estimatedAirInMs: 0 });
  return { voiceId: `placed-${index}`, clipMs: 1000, aired: Promise.resolve(Date.now()) };
});
const state = async () => (await (await fetch(`${http.url}/state`)).json()) as any;
const rowOf = async (qid: string) => (await state()).upcoming.find((r: any) => r.qid === qid);
const item = (qid: string) => queue.upcoming.find((i: any) => i.qid === qid) as any;

const context = () => ({
  at: new Date().toISOString(),
  time: { period: 'day', vibe: 'day', mood: 'calm' },
  weather: null, festival: null, dominantMood: 'calm', activeShow: null,
}) as any;

let rendered = 0;
beforeEach(() => {
  aired = [];
  exchangeAired = [];
  sfxPlayed = [];
  queue.senderBusy = false;
  queue.current = null;
  queue.upcoming = [
    row('A'),
    row('B', { introScript: 'Here comes B.', introWav: join(root, 'link-b.wav') }),
    row('C'),
  ] as any;
  writeFileSync(join(root, 'link-b.wav'), 'x');
  // TTS: a fresh copy of the tone per line, as a render writes a new file.
  q._speak = async () => {
    const out = join(root, `tts-${rendered++}.wav`);
    copyFileSync(tonePath, out);
    return out;
  };
  q._airVoice = async (_path: string, wavPath: string, text: string, gainDb: number) => {
    aired.push({ wavPath, text, gainDb });
    return { voiceId: 'voice-test', clipMs: 1000, aired: Promise.resolve(Date.now()) };
  };
  q.playSfx = async (name: string) => { sfxPlayed.push(name); };
  session.start(context());
});

test('a continuous placed exchange airs as one batch in stored speaker order', async () => {
  const placement = newPlacement('q-C', 'segment');
  const outcome = await withPlacement(placement, () => queue.deliverExchange([
    { persona: { id: 'h', name: 'Host' } as any, text: 'First line.' },
    { persona: { id: 'g', name: 'Guest' } as any, text: 'Second line.' },
  ], 'programme-feature', { streamLines: true }));
  assert.equal(outcome.accepted, true);
  assert.equal(aired.length, 0);
  await queue.airIntro(item('q-C'), null);
  assert.deepEqual(exchangeAired, ['First line.', 'Second line.']);
  assert.equal(aired.length, 0, 'the exchange never falls through to per-line voice handoffs');
});

test('a raw say placed before a row shows on it without its words, and nothing airs yet', async () => {
  const r = await post('/dj/say', { text: 'Back after this one.', before: 'q-B' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.spoken, 'Back after this one.');
  assert.equal(r.body.placed.before, 'q-B');
  assert.equal(typeof r.body.placed.id, 'string');
  assert.ok(r.body.placed.durationSec > 0.5);
  const shown = await rowOf('q-B');
  assert.deepEqual(shown.drops, [{ id: r.body.placed.id, kind: 'say', durationSec: r.body.placed.durationSec }]);
  assert.ok(!JSON.stringify(await state()).includes('Back after this one'), 'no unaired words on the public read');
  assert.equal(item('q-B').introScript, null, 'the line takes the change in place of the link');
  assert.ok(item('q-B').drops[0].wavPath.startsWith(PLACED_DIR), 'out of the hourly voice sweep');
  assert.equal(aired.length, 0);

  const placed = (await (await fetch(`${http.url}/dj/placed`)).json() as any).placed;
  assert.equal(placed.length, 1);
  assert.equal(placed[0].id, r.body.placed.id);
  assert.equal(placed[0].before, 'q-B');
  assert.equal(placed[0].kind, 'say');
  assert.equal(placed[0].type, 'dj-speak');
  assert.deepEqual(placed[0].lines.map((l: any) => l.text), ['Back after this one.']);
  assert.equal(placed[0].track.title, 'Song B');
});

test('at the change it airs with its words, verbatim, its effect under it and the press beside it', async () => {
  const sfxName = (await (await import('../src/broadcast/sfx.js')).list())[0]?.name;
  const r = await post('/dj/say', { text: 'Back after this one.', before: 'q-B', ...(sfxName ? { sfx: sfxName } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await queue.airIntro(item('q-B'), null);
  assert.equal(aired.length, 1);
  assert.equal(aired[0].text, 'Back after this one.');
  if (sfxName) assert.deepEqual(sfxPlayed, [sfxName]);
  await new Promise(resolve => setImmediate(resolve));
  const body = await (await fetch(`${http.url}/session`)).json() as any;
  const at = body.messages.findIndex((m: any) => m.role === 'segment' && m.text === 'Back after this one.');
  assert.ok(at >= 0, 'the line joins the booth when it airs');
  assert.equal(body.messages[at + 1].meta.action, 'say');
  const turn = session.getSession()!.messages.find((t: any) => t.text === 'Back after this one.') as any;
  assert.equal(turn.meta.verbatim, true, 'a raw line stays out of every prompt');
  // Once its change has started it can't be taken back.
  assert.equal((await fetch(`${http.url}/dj/drop/${r.body.placed.id}`, { method: 'DELETE' })).status, 409);
});

test('a line the DJ wrote joins its memory when it airs, not when it is placed', async () => {
  const placement = newPlacement('q-B', 'say');
  const outcome = await withPlacement(placement, () => queue.announce('Words the DJ wrote.', 'dj-speak'));
  assert.equal(outcome.accepted, true);
  assert.equal(outcome.deferred, true);
  assert.equal(placement.outcome?.ok, true);
  assert.ok(!(queue.getDjRecap() ?? '').includes('Words the DJ wrote'), 'not in memory while it waits');
  await queue.airIntro(item('q-B'), null);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok((queue.getDjRecap() ?? '').includes('Words the DJ wrote'), 'in memory once it aired');
});

test('a line whose part of the day has passed at its change is dropped', async () => {
  const live = getClockContext().spokenDaypart;
  const r = await post('/dj/say', { text: 'A line.', before: 'q-B' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  item('q-B').drops[0].line.daypart = live === 'this morning' ? 'tonight' : 'this morning';
  await queue.airIntro(item('q-B'), null);
  assert.equal(aired.length, 0);
});

test('a line placed in one DJ session is dropped when the session has rolled by its change', async () => {
  const r = await post('/dj/say', { text: 'Before the roll.', before: 'q-B' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(item('q-B').drops[0].line.sessionId, session.getSession()!.id);
  session.start(context());
  await queue.airIntro(item('q-B'), null);
  assert.equal(aired.length, 0, 'not into the next session in the old voice');
  assert.ok(!session.getSession()!.messages.some((t: any) => t.text === 'Before the roll.'));
});

test('a line placed under one host is dropped when the host has changed by its change', async () => {
  const r = await post('/dj/say', { text: 'Old host speaking.', before: 'q-B' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // A stamp from a show and host that are no longer on air.
  item('q-B').drops[0].line.hostSpeech = { showKey: 'show:gone', personaId: 'old-host', revision: 0 };
  await queue.airIntro(item('q-B'), null);
  assert.equal(aired.length, 0);
});

test('placedLineStale: session, host and daypart, and an unstamped line airs', () => {
  const now = { daypart: 'this morning', sessionId: 's1', hostCurrent: true };
  assert.equal(placedLineStale({ daypart: 'this morning', sessionId: 's1' }, now), null);
  assert.equal(placedLineStale({}, now), null, 'a line from before the stamps fails open');
  assert.match(placedLineStale({ daypart: null, sessionId: 's0' }, now)!, /session/);
  assert.match(placedLineStale({ daypart: null, sessionId: 's1' }, { ...now, hostCurrent: false })!, /host/);
  assert.match(placedLineStale({ daypart: 'tonight', sessionId: 's1' }, now)!, /tonight/);
});

test('removing its row passes a placed line to the next one, still a line', async () => {
  const r = await post('/dj/say', { text: 'Moves with the gap.', before: 'q-B' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await queue.removeUpcomingItem(item('q-B'))).ok, true);
  assert.deepEqual((await rowOf('q-C')).drops, [{ id: r.body.placed.id, kind: 'say', durationSec: r.body.placed.durationSec }]);
  const placed = (await (await fetch(`${http.url}/dj/placed`)).json() as any).placed;
  assert.equal(placed.length, 1);
  assert.equal(placed[0].before, 'q-C');
  await queue.airIntro(item('q-C'), null);
  assert.deepEqual(aired.map(a => a.text), ['Moves with the gap.']);
});

test('a place the row refuses reads as refused inside the press, and nothing is placed', async () => {
  const placement = newPlacement('q-nope', 'segment');
  const refused = await withPlacement(placement, async () => {
    assert.equal(placementRefused(), false, 'nothing offered yet');
    const outcome = await queue.announce('A feature.', 'programme-feature');
    assert.equal(outcome.accepted, false);
    return placementRefused();
  });
  assert.equal(refused, true);
  assert.deepEqual(placement.outcome, { ok: false, reason: 'not-queued' });
  assert.equal(placementRefused(), false, 'outside the press');
});

test('an exchange places every line under one id, shows as one entry, and comes back out whole', async () => {
  const placement = newPlacement('q-C', 'segment');
  const outcome = await withPlacement(placement, () => queue.deliverExchange([
    { persona: { id: 'h', name: 'Host' } as any, text: 'First line.' },
    { persona: { id: 'g', name: 'Guest' } as any, text: 'Second line.' },
  ], 'banter', { streamLines: true }));
  assert.equal(outcome.accepted, true);
  assert.equal(placement.outcome?.ok, true);
  const drops = item('q-C').drops;
  assert.equal(drops.length, 2);
  assert.ok(drops.every((d: any) => d.id === placement.id));
  assert.ok(drops.every((d: any) => d.line.continuous), 'the placed press keeps its continuous air contract');
  const shown = (await rowOf('q-C')).drops;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].kind, 'segment');
  const files = drops.map((d: any) => d.wavPath);
  const del = await fetch(`${http.url}/dj/drop/${placement.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(item('q-C').drops, undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(files.every((f: string) => !existsSync(f)), 'every clip of the press is deleted');
});

test('refusals: not queued or airing before anything is written, an unplaceable segment, a bad before', async () => {
  let speaks = 0;
  q._speak = async () => { speaks++; return tonePath; };
  const gone = await post('/dj/say', { text: 'Hi.', before: 'q-nope' });
  assert.equal(gone.status, 409);
  assert.equal(gone.body.reason, 'not-queued');
  item('q-A').introAired = true;
  const airing = await post('/dj/skill', { name: 'weather', before: 'q-A' });
  assert.equal(airing.status, 409);
  assert.equal(airing.body.reason, 'airing');
  assert.equal(speaks, 0, 'refused before a voice runs');

  for (const type of ['hourly', 'link', 'banter', 'programme-intro', 'programme-outro']) {
    const r = await post('/dj/segment', { type, before: 'q-B' });
    assert.equal(r.status, 400, type);
    assert.equal(r.body.reason, 'not-placeable', type);
    assert.match(r.body.error, /can't be placed/);
  }
  const bad = await post('/dj/segment', { type: 'station-id', before: 7 });
  assert.equal(bad.status, 400);
  assert.equal(item('q-B').drops, undefined);
});

test('GET /dj/drop says this station places lines, and which segments', async () => {
  const cap = await (await fetch(`${http.url}/dj/drop`)).json() as any;
  assert.deepEqual(cap.places, { say: true, segments: ['station-id', 'programme-feature'], skill: true });
});

test('a prompt written inside a placement never reads the clock', async () => {
  const ctx = { clock: { display: '3:42 pm', hhmm: '15:42', isDark: false } };
  const outside = buildContextLines(ctx, { contextFields: ['clock'] }).join('\n');
  const inside = await withPlacement(newPlacement('q-B', 'say'), async () => {
    assert.equal(writingForLater(), true);
    return buildContextLines(ctx, { contextFields: ['clock'] }).join('\n');
  });
  assert.equal(writingForLater(), false);
  assert.ok(!inside.includes('3:42'));
  // The station clock may be off in this temp station; only then is it absent outside too.
  if (outside.includes('3:42')) assert.notEqual(inside, outside);
});
