// The operator's presses in the booth feed (broadcast/operator-lines.ts). On
// 2026-12-02 an operator skip ended a track four minutes early and GET /session
// showed only the next track starting: no console could say it was skipped.
//
// Pinned here:
//   * each press that lands writes one `role: 'event'`, `kind: 'operator'`
//     line, in words a public feed can carry, with `meta.action`;
//   * a refused targeted skip says so, any other refused press says nothing;
//   * a mode switch writes no line (its change record is admin-only);
//   * the line names no person, no token and no skill;
//   * no prompt reads it back (verbatim), so the AI's own context is unchanged;
//   * it survives a show roll's carry, so a takeover's line outlives its roll;
//   * every manual on-air route records its press.
//
// Driven over HTTP against the real routers, with a fake mixer on the telnet
// port, as targeted-skip.test.ts does.
//
// Run: npm test -- operator-lines

import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const commands: string[] = [];
const mixer = createServer(socket => socket.once('data', data => {
  commands.push(data.toString().trim());
  socket.end('OK\r\nEND\r\n');
}));
await new Promise<void>(resolve => mixer.listen(0, '127.0.0.1', resolve));
const mixerAddress = mixer.address();
if (!mixerAddress || typeof mixerAddress === 'string') throw new Error('mixer has no TCP port');
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = String(mixerAddress.port);
const root = createTempDir(join(tmpdir(), 'subwave-operator-lines-'));
process.env.STATE_DIR = root;
// requireAdmin is a no-op with these unset, so the routers mount bare.
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const { config } = await import('../src/config.js');
const session = await import('../src/broadcast/session.js');
const mode = await import('../src/broadcast/station-mode.js');
const { queue } = await import('../src/broadcast/queue.js');
const lines = await import('../src/broadcast/operator-lines.js');
const { snapshotBoothCarry, composeBoothFeed } = await import('../src/broadcast/booth-carry.js');
const { publicSessionTurn } = await import('../src/util/public-feed.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const { default: express } = await import('express');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: publicRouter } = await import('../src/routes/public.js');

const q = queue as any;
q.persist = () => {};
const realCommit = queue.commitBeforeSkip;
q.commitBeforeSkip = async () => ({ pending: false, committed: false, waitedMs: 0 });
const realSpeak = q._speak;
const realAirVoice = q._airVoice;
const wav = join(root, 'clip.wav');
await writeSilentWav(wav, 100);

const app = express();
app.use(express.json());
app.use(djRouter);
app.use(publicRouter);
const http = await listen(app);

after(async () => {
  q.commitBeforeSkip = realCommit;
  q._speak = realSpeak;
  q._airVoice = realAirVoice;
  queue.senderBusy = false;
  await http.close();
  await new Promise<void>((resolve, reject) => mixer.close(err => err ? reject(err) : resolve()));
  // Let the session's debounced persist land before its directory goes.
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

const context = () => ({
  at: new Date().toISOString(),
  time: { period: 'day', vibe: 'day', mood: 'calm' },
  weather: null, festival: null, dominantMood: 'calm', activeShow: null,
}) as any;

function songOnAir(id: string, title: string, artist: string) {
  writeFileSync(config.liquidsoap.nowPlayingFile, JSON.stringify({
    title, artist, album: 'Album', subsonic_id: id,
    filename: `/tmp/${id}.mp3`, timestamp: Math.floor(Date.now() / 1000 - 120),
  }));
  queue.current = { track: { id, title, artist, album: 'Album', duration: 400 } } as any;
}

async function post(path: string, body?: unknown) {
  const res = await fetch(`${http.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}

async function operatorFeed(): Promise<any[]> {
  const body = await (await fetch(`${http.url}/session`)).json() as any;
  return body.messages.filter((m: any) => m.kind === 'operator');
}

beforeEach(() => {
  commands.length = 0;
  rmSync(config.liquidsoap.nowPlayingFile, { force: true });
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  queue.senderBusy = true;
  queue.upcoming = [];
  q._pendingVoice = null;
  q._speak = async () => wav;
  q._airVoice = async () => ({ voiceId: 'voice-test', clipMs: 1000, aired: Promise.resolve(null) });
  session.start(context());
  // windowMessages() drops leading assistant turns; an ask on the user side
  // keeps "not in the window" from passing on an empty window.
  session.appendTurn({ role: 'event', kind: 'pick', text: 'Track started, pick the next one.' });
});

test('a skip lands in the feed as its own line, with the track and its moment', async () => {
  songOnAir('dhan', 'Dhan Dhan Kalgidhar Diyan Gallan', 'Bhai Harjinder Singh');
  const before = Date.now();
  const r = await post('/dj/skip');
  assert.equal(r.status, 200);
  assert.deepEqual(commands, ['skip']);

  const [line, ...rest] = await operatorFeed();
  assert.equal(rest.length, 0);
  assert.equal(line.role, 'event');
  assert.equal(line.kind, 'operator');
  assert.equal(line.text, 'Skipped by the operator: "Dhan Dhan Kalgidhar Diyan Gallan" by Bhai Harjinder Singh');
  assert.equal(line.meta.action, 'skip');
  assert.equal(line.meta.title, 'Dhan Dhan Kalgidhar Diyan Gallan');
  // Live-edge, so a listener surface holds it until its buffer reaches the cut.
  assert.ok(Date.parse(line.meta.airedAt) >= before);
  // The public projection drops the verbatim stamp, as it always has.
  assert.equal(line.meta.verbatim, undefined);
});

test('a targeted skip that arrived too late says nothing was skipped', async () => {
  songOnAir('B', 'Next Song', 'Someone');
  const r = await post('/dj/skip', { expectId: 'A' });
  assert.equal(r.status, 409);
  assert.deepEqual(commands, [], 'nothing reached the mixer');
  const [line] = await operatorFeed();
  assert.equal(line.meta.action, 'skip-refused');
  assert.equal(line.text, 'A skip from the operator arrived after that track had ended, so nothing was skipped');
});

test('a mode switch writes no line: its change record stays off public reads', async () => {
  await post('/dj/mode', { mode: 'manual' });
  assert.deepEqual(await operatorFeed(), []);
});

test('a say deferred to a boundary that refused it writes no line', async () => {
  const realAnnounce = q.announce;
  q.announce = async () => ({ accepted: false, deferred: true, completed: Promise.resolve(false) });
  try {
    await post('/dj/say', { text: 'Back after the news.', mode: 'raw' });
  } finally {
    q.announce = realAnnounce;
  }
  assert.deepEqual(await operatorFeed(), []);
});

test('a say writes the operator line beside the spoken line, and no prompt reads it', async () => {
  const r = await post('/dj/say', { text: 'Back after the news.', mode: 'raw' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const feed = await operatorFeed();
  assert.deepEqual(feed.map(l => [l.meta.action, l.text]), [['say', 'A line put on air by the operator']]);

  songOnAir('C', 'Some Song', 'Some Artist');
  await post('/dj/skip');
  const window = session.windowMessages().map(m => m.content).join('\n');
  assert.doesNotMatch(window, /operator/i, 'the AI is handed nothing new');
  assert.match(window, /pick the next one/, 'the window is not empty');
});

test('a say\'s line is written when the spoken line airs, with its airedAt, right after it', async () => {
  const airedAt = Date.now() - 500;
  q._airVoice = async () => ({ voiceId: 'voice-test', clipMs: 1000, aired: Promise.resolve(airedAt) });
  const r = await post('/dj/say', { text: 'Back after the news.', mode: 'raw' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await new Promise(resolve => setImmediate(resolve));
  const body = await (await fetch(`${http.url}/session`)).json() as any;
  const spokenAt = body.messages.findIndex((m: any) => m.role === 'segment' && m.text === 'Back after the news.');
  assert.ok(spokenAt >= 0, 'the spoken line aired');
  const note = body.messages[spokenAt + 1];
  assert.equal(note?.kind, 'operator');
  assert.equal(note.meta.action, 'say');
  // The spoken line's own stamp, so a listener surface holds both alike.
  assert.equal(note.meta.airedAt, new Date(airedAt).toISOString());
  assert.equal(note.meta.airedAt, body.messages[spokenAt].meta.airedAt);
  // The press rides the spoken turn's meta, never the public read.
  assert.equal(body.messages[spokenAt].meta.operatorPress, undefined);
});

test('a press held for the next track rides its first clip, once, and only inside its scope', async () => {
  const clip = (text: string) => ({ text, wavPath: wav, persona: null, meta: {} });
  await lines.withOperatorPress({ action: 'segment', type: 'station-id' }, async () => {
    assert.equal(queue.holdForNextTrack('station-id', [clip('one'), clip('two')]), true);
  });
  const held = q._pendingVoice.clips;
  assert.deepEqual(held[0].meta[lines.OPERATOR_PRESS_META], { action: 'segment', type: 'station-id' });
  assert.equal(held[1].meta[lines.OPERATOR_PRESS_META], undefined, 'one line per press');
  assert.deepEqual(await operatorFeed(), [], 'nothing written until it airs');
  // A second line inside the same press, and a claim after it settled, carry nothing.
  let inner: Record<string, unknown> = {};
  await lines.withOperatorPress({ action: 'say' }, async () => {
    lines.claimOperatorPress();
    inner = lines.claimOperatorPress();
  });
  assert.deepEqual(inner, {});
  assert.deepEqual(lines.claimOperatorPress(), {}, 'outside a scope');
});

test('an unmeasured air writes the line without a stamp, never an invented one', () => {
  lines.recordSpokenPress({ [lines.OPERATOR_PRESS_META]: { action: 'skill' } }, null);
  lines.recordSpokenPress({}, Date.now());
  const ops = (session.getSession() as any).messages.filter((m: any) => m.kind === 'operator');
  assert.equal(ops.length, 1);
  assert.equal(ops[0].text, 'Segment run by the operator');
  assert.equal(ops[0].meta.airedAt, undefined);
});

test('the words, for every press: no person, no token, no skill', () => {
  const texts = [
    lines.operatorLineText({ action: 'skip', track: null }),
    lines.operatorLineText({ action: 'jingle' }),
    lines.operatorLineText({ action: 'sfx', name: 'airhorn' }),
    lines.operatorLineText({ action: 'segment', type: 'station-id' }),
    // Only a press restored from disk can name a type the list lost.
    lines.operatorLineText({ action: 'segment', type: 'something-new' as never }),
    lines.operatorLineText({ action: 'skill' }),
    lines.operatorLineText({ action: 'takeover-start', show: 'Night Shift' }),
    lines.operatorLineText({ action: 'takeover-start', show: null }),
    lines.operatorLineText({ action: 'takeover-end' }),
    lines.operatorLineText({ action: 'play-next', track: { title: 'Lovely Day', artist: 'Bill Withers' } }),
    lines.operatorLineText({ action: 'move', direction: 'up', track: { title: 'Lovely Day', artist: 'Bill Withers' } }),
    lines.operatorLineText({ action: 'move', direction: 'down', track: { title: 'Akela', artist: null } }),
    lines.operatorLineText({ action: 'remove', track: null }),
    lines.operatorLineText({ action: 'clear', removed: 4 }),
    lines.operatorLineText({ action: 'clear', removed: 1 }),
    lines.operatorLineText({ action: 'fade', track: { title: 'Wild Thoughts', artist: 'DJ Khaled' } }),
    lines.operatorLineText({ action: 'queue', track: { title: 'Lovely Day', artist: 'Bill Withers' } }),
    lines.operatorLineText({ action: 'queue', track: { title: 'Akela', artist: null } }),
    lines.operatorLineText({ action: 'queue', block: { label: 'Blue Lines — Massive Attack', size: 9 } }),
    lines.operatorLineText({ action: 'queue', block: { label: 'Late Night', size: 1 } }),
  ];
  assert.deepEqual(texts, [
    'Skipped by the operator',
    'Jingle queued by the operator',
    'Sound effect played by the operator: airhorn',
    'Station ID fired by the operator',
    'Segment fired by the operator',
    'Segment run by the operator',
    'Takeover started by the operator: Night Shift',
    'Takeover started by the operator: Default programming',
    'Takeover ended by the operator, back to the weekly schedule',
    'Moved to play next by the operator: "Lovely Day" by Bill Withers',
    'Moved up the queue by the operator: "Lovely Day" by Bill Withers',
    'Moved down the queue by the operator: "Akela"',
    'Removed from the queue by the operator',
    'Queue cleared by the operator: 4 tracks removed',
    'Queue cleared by the operator: 1 track removed',
    'Faded out by the operator: "Wild Thoughts" by DJ Khaled',
    'Queued by the operator: "Lovely Day" by Bill Withers',
    'Queued by the operator: "Akela"',
    'Queued by the operator: "Blue Lines — Massive Attack", 9 tracks',
    'Queued by the operator: "Late Night", 1 track',
  ]);
});

test('queueing a track writes its line, naming no one', async () => {
  const r = await post('/dj/queue-track', { id: 'ld', title: 'Lovely Day', artist: 'Bill Withers' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const feed = await operatorFeed();
  assert.equal(feed.length, 1);
  assert.equal(feed[0].text, 'Queued by the operator: "Lovely Day" by Bill Withers');
  assert.equal(feed[0].meta.action, 'queue');
  assert.equal(feed[0].meta.title, 'Lovely Day');
  assert.doesNotMatch(JSON.stringify(feed[0]), /studio/, 'no requester, no person');
  // Verbatim, so no prompt reads it back.
  const turn = session.getSession()!.messages.find(m => m.kind === 'operator')!;
  assert.equal(turn.meta.verbatim, true);
  // A refused body writes nothing.
  assert.equal((await post('/dj/queue-track', { title: 'No id' })).status, 400);
  assert.equal((await operatorFeed()).length, 1);
  queue.upcoming = [];
});

test('every segment type has its own label, and the route takes only the list', async () => {
  const { DJ_SEGMENT_TYPES } = await import('../src/schemas/dj.js');
  for (const type of DJ_SEGMENT_TYPES) {
    assert.doesNotMatch(lines.operatorLineText({ action: 'segment', type }), /^Segment fired/, type);
  }
  // An inherited name used to reach a non-runner through SEGMENTS[type].
  for (const type of ['constructor', 'toString', 'nope']) {
    const r = await post('/dj/segment', { type });
    assert.equal(r.status, 400, type);
  }
  assert.deepEqual(await operatorFeed(), []);
});

test('a show roll carries the operator line, never the agent\'s own events', () => {
  const t = (offsetMs: number) => new Date(Date.now() - offsetMs).toISOString();
  const prev = {
    id: 'old', key: 'old-show', show: { name: 'Old Show' }, persona: { name: 'Iris' },
    messages: [
      { t: t(60_000), role: 'event', kind: 'pick', text: 'pick the next one', meta: {} },
      { t: t(30_000), role: 'segment', kind: 'link', text: 'That was a good one.', meta: {} },
      { t: t(1_000), role: 'event', kind: 'operator', text: 'Takeover started by the operator: Night Shift', meta: { verbatim: true, action: 'takeover-start' } },
    ],
  };
  const carry = snapshotBoothCarry(prev, { key: 'night', startedAt: t(0) }, Date.now());
  assert.deepEqual(carry!.turns.map(x => x.kind), ['link', 'operator']);
  const feed = composeBoothFeed({ messages: [], boothCarry: carry, show: { name: 'Night Shift' } }, Date.now(), () => '21:06')
    .map(publicSessionTurn);
  assert.deepEqual(feed.map(x => x.kind), ['link', 'operator', 'show-boundary']);
  assert.equal(feed[1].meta.action, 'takeover-start');
});

test('every manual on-air route records its press', () => {
  // The routes this file does not drive over HTTP (they need imaging files, a
  // voiced segment, a skill run or a session roll): each must call the
  // recorder with its action, inside its own handler.
  const read = (f: string) => readFileSync(new URL(`../src/routes/${f}`, import.meta.url), 'utf8');
  const handler = (src: string, route: string) => {
    const start = src.indexOf(route);
    assert.ok(start >= 0, `${route} exists`);
    const next = src.indexOf('\nrouter.', start + route.length);
    return src.slice(start, next < 0 ? undefined : next);
  };
  const expect: Array<[string, string, string]> = [
    ['jingles.ts', "router.post('/jingles/:filename/play'", "action: 'jingle'"],
    ['sfx.ts', "router.post('/sfx/:name/play'", "action: 'sfx'"],
    ['dj/on-air.ts', "router.post('/dj/say'", "action: 'say'"],
    ['dj/on-air.ts', "router.post('/dj/drop'", "action: 'drop'"],
    ['dj/on-air.ts', "router.post('/dj/segment'", "action: 'segment'"],
    ['dj/on-air.ts', "router.post('/dj/skill'", "action: 'skill'"],
    ['dj/on-air.ts', "router.post('/dj/skip'", "action: 'skip'"],
    ['dj/on-air.ts', "router.post('/dj/skip'", "action: 'skip-refused'"],
    ['shows.ts', "router.post('/schedule/override'", "action: 'takeover-start'"],
    ['shows.ts', "router.post('/schedule/takeover/activate'", "action: 'takeover-start'"],
    ['shows.ts', "router.delete('/schedule/override'", "action: 'takeover-end'"],
    ['dj/queue.ts', "router.post('/dj/queue/move'", "action: 'play-next'"],
    ['dj/queue.ts', "router.post('/dj/queue/move'", "action: 'move'"],
    ['dj/queue.ts', "router.post('/dj/queue/clear'", "action: 'clear'"],
    ['dj/queue.ts', "router.delete('/dj/queue/:trackId'", "action: 'remove'"],
    ['dj/on-air.ts', "router.post('/dj/fade'", "action: 'fade'"],
    ['dj/on-air.ts', "router.post('/dj/speech/stop'", "action: 'stop-speech'"],
    ['dj/on-air.ts', "router.post('/dj/seam/ask'", "action: 'transition'"],
    ['dj/queue.ts', "router.post('/dj/queue-track'", "action: 'queue'"],
    ['dj/queue.ts', "'/dj/queue-block'", "action: 'queue'"],
    // The live mic records its press when the mic opens on air, not at a route.
    ['mic.ts', 'function open(', "action: 'mic'"],
  ];
  for (const [file, route, call] of expect) {
    assert.ok(handler(read(file), route).includes(call), `${route} records ${call}`);
  }
  // The set of actions is exactly the presses above.
  assert.deepEqual([...new Set(expect.map(([, , c]) => c.slice(9, -1)))].sort(), [...lines.OPERATOR_ACTIONS].sort());
});
