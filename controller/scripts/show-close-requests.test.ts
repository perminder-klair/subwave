// show.closeRequests: a show that closes listener requests while it is on air.
//
// The policy (util/requests-open.ts) is the one decision; POST /request refuses
// on it and GET /state publishes it, so these drive both routes for real. Also
// pinned: the schema's reading and a cold load (a field that only lives in
// memory passes every in-process check and vanishes at the next restart), the
// resolved show (the object the policy reads: a field missing there is a silent
// no-op, the #779 failure), the station switch keeping its own line and
// precedence, operator pushes staying exempt, and the MCP client passing the
// refusal through.
// Run: `npm test -- show-close-requests`.

import test, { after, beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-show-close-requests-'));
process.env.STATE_DIR = dir;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
delete process.env.REQUESTS_DISABLED;

const express = (await import('express')).default;
const { STATE_DIR } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { showSchema } = await import('../src/schemas/show.js');
const { router: requestRouter } = await import('../src/routes/request.js');
const { router: publicRouter } = await import('../src/routes/public.js');
const { router: djRouter } = await import('../src/routes/dj.js');
const { queue } = await import('../src/broadcast/queue.js');
const { SubwaveClient, SubwaveError } = await import('../src/mcp/client.js');
const {
  requestsClosure, showClosesRequests, showClosedMessage, publicRequestsState, REQUESTS_CLOSED_MESSAGE,
} = await import('../src/util/requests-open.js');

await settings.load();

const app = express();
app.use(express.json());
app.use(requestRouter);
app.use(publicRouter);
app.use(djRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  queue.senderBusy = false;
  server.close();
  await removeTempDir(dir);
});

const realFetch = globalThis.fetch;
const SONG = { id: 'song-1', title: 'Harbour Lights', artist: 'The Fixture Band', album: 'Tide', duration: 240 };
const subsonicOk = (body: Record<string, unknown>) =>
  Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...body } });

// Every outside call is counted: a refused request must make none (no
// resolution, no model call), and the rest answer as an offline station would.
let outside = 0;
function stubNetwork(t: TestContext) {
  outside = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(base)) return realFetch(input, init);
    outside++;
    if (url.includes('/rest/getSong')) return subsonicOk({ song: SONG });
    if (url.includes('/rest/')) return subsonicOk({});
    throw new Error('offline');
  });
}

const host = () => settings.get().personas[0].id;

async function onAir(show: Record<string, unknown>) {
  const now = Date.now();
  await settings.update({
    shows: [{ id: 's_live', name: 'Harbour Session', personaId: host(), ...show }],
    scheduleOverride: { showId: 's_live', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  } as never);
}

// Each ask comes from its own address, so the per-IP cooldown between two
// accepted requests never stands in for the answer under test.
let askFrom = 0;
const ask = (text = 'something by The Fixture Band') => realFetch(`${base}/request`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${++askFrom}` },
  body: JSON.stringify({ text, name: 'Robin' }),
});
const state = async () => (await (await realFetch(`${base}/state`)).json()) as Record<string, any>;

// Let an accepted request's background resolution settle before the next test
// moves settings.
async function settled(requestId: string) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const r = await (await realFetch(`${base}/request/${requestId}`)).json() as { status: string };
    if (r.status !== 'pending') return;
    if (Date.now() > deadline) throw new Error('request never settled');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const REQUESTS_OPEN = { enabled: true, maxPending: 20, onePendingPerIp: false, globalHourlyCap: 10000 };

beforeEach(async () => {
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.history = [];
  queue.current = { track: { id: 'on-air', title: 'On Air', artist: 'Someone' } } as any;
  await settings.update({
    llm: {
      provider: 'openai-compatible', model: 'fixture-model', compatibleMode: 'local',
      baseUrl: 'http://127.0.0.1:9/v1', fallback: { enabled: false }, requestMatching: 'direct',
    },
    requests: REQUESTS_OPEN,
    scheduleOverride: null,
  } as never);
});

// ── the policy ───────────────────────────────────────────────────────────────

test('policy: only an explicit true closes; absent and malformed stay open', () => {
  for (const show of [null, undefined, {}, { closeRequests: false }, { closeRequests: 'yes' }, { closeRequests: 1 }]) {
    assert.equal(showClosesRequests(show as never), false, JSON.stringify(show));
    assert.deepEqual(requestsClosure({ disabledByEnv: false, stationEnabled: undefined, show: show as never }), { open: true });
  }
  assert.equal(showClosesRequests({ closeRequests: true }), true);
});

test('policy: a closing show names itself, and an unnamed one still reads', () => {
  assert.deepEqual(
    requestsClosure({ disabledByEnv: false, stationEnabled: true, show: { name: '  Album Night ', closeRequests: true } }),
    { open: false, reason: 'show', message: 'Requests are closed during Album Night. They reopen when the show ends.' },
  );
  assert.equal(showClosedMessage({ name: '   ' }), 'Requests are closed during this show. They reopen when it ends.');
  assert.equal(showClosedMessage({}), 'Requests are closed during this show. They reopen when it ends.');
  // One line of plain text a client shows as it is: a line break or tab in the
  // operator's show name folds to a space.
  assert.equal(
    showClosedMessage({ name: 'Album\n\tNight' }),
    'Requests are closed during Album Night. They reopen when the show ends.',
  );
});

test('policy: "they reopen" is promised only while the next show is not known to close them too', () => {
  const show = { name: 'Album Night', closeRequests: true };
  const kept = 'Requests are closed during Album Night, and the show after it keeps them closed.';
  const reopens = 'Requests are closed during Album Night. They reopen when the show ends.';
  assert.equal(showClosedMessage(show, { name: 'Late Set', closeRequests: true }), kept);
  assert.equal(showClosedMessage({}, { closeRequests: true }), 'Requests are closed during this show, and the show after it keeps them closed.');
  // An open next show, default programming after it, and no change inside the
  // look-ahead all keep the line it always had.
  for (const nextShow of [{ name: 'Open', closeRequests: false }, null, undefined]) {
    assert.equal(showClosedMessage(show, nextShow), reopens, JSON.stringify(nextShow));
  }
  assert.deepEqual(
    requestsClosure({ disabledByEnv: false, stationEnabled: true, show, nextShow: { closeRequests: true } }),
    { open: false, reason: 'show', message: kept },
  );
});

test('policy: the station switch comes first and keeps its own line', () => {
  const show = { name: 'Album Night', closeRequests: true };
  for (const input of [
    { disabledByEnv: true, stationEnabled: true, show },
    { disabledByEnv: false, stationEnabled: false, show },
    { disabledByEnv: false, stationEnabled: false, show: null },
  ]) {
    assert.deepEqual(requestsClosure(input), { open: false, reason: 'station', message: REQUESTS_CLOSED_MESSAGE });
  }
  assert.equal(REQUESTS_CLOSED_MESSAGE, 'Requests are temporarily closed.');
});

test('policy: the public read is an allowlist of open, reason and message', () => {
  assert.deepEqual(publicRequestsState({ open: true }), { open: true });
  const extra = { open: false, reason: 'show', message: 'm', show: { soul: 'secret' }, cooldownSec: 9 } as never;
  assert.deepEqual(publicRequestsState(extra), { open: false, reason: 'show', message: 'm' });
});

// ── the setting ──────────────────────────────────────────────────────────────

const schema = showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null });
const parse = (fields: Record<string, unknown>) => schema.parse({ id: 's_x', name: 'X', personaId: '', ...fields });

test('schema: off unless it is literally true, so a show from before the field is unchanged', () => {
  assert.equal(parse({}).closeRequests, false);
  assert.equal(parse({ closeRequests: null }).closeRequests, false);
  assert.equal(parse({ closeRequests: 'true' }).closeRequests, false);
  assert.equal(parse({ closeRequests: true }).closeRequests, true);
});

test('setting: a saved closing show survives a restart; missing or malformed cold-loads as open', async () => {
  await settings.update({ shows: [{ id: 's_set', name: 'Set', personaId: host(), closeRequests: true }] } as never);
  setCache(null);
  await settings.load();
  assert.equal(settings.get().shows[0].closeRequests, true);

  const personaId = host();
  // Shows live in schedule.json, which wins over settings.json on load.
  writeFileSync(join(STATE_DIR, 'schedule.json'), JSON.stringify({
    shows: [
      { id: 's_old', name: 'Old', personaId },
      { id: 's_bad', name: 'Bad', personaId, closeRequests: 'yes' },
      { id: 's_on', name: 'On', personaId, closeRequests: true },
    ],
    schedule: {},
    override: null,
  }));
  setCache(null);
  await settings.load();
  assert.deepEqual(settings.get().shows.map((s: any) => [s.id, s.closeRequests]), [['s_old', false], ['s_bad', false], ['s_on', true]]);
});

test('setting: the resolved show carries it, which is the object the policy reads', async () => {
  await onAir({ closeRequests: true });
  assert.equal(settings.resolveActiveShow()?.closeRequests, true);
});

// ── the routes ───────────────────────────────────────────────────────────────

test('a closing show on air: POST /request is a 503 with the line, before any lookup', async (t) => {
  stubNetwork(t);
  await onAir({ closeRequests: true });
  const res = await ask();
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), {
    success: false,
    message: 'Requests are closed during Harbour Session. They reopen when the show ends.',
  });
  assert.equal(outside, 0, 'no resolution and no model call');
});

test('GET /state publishes the same decision, and nothing else of the show', async () => {
  await onAir({ closeRequests: true, topic: 'a private brief' });
  const closed = (await state()).requests;
  assert.deepEqual(closed, {
    open: false, reason: 'show', message: 'Requests are closed during Harbour Session. They reopen when the show ends.',
  });
  assert.deepEqual(Object.keys(closed).sort(), ['message', 'open', 'reason']);

  await settings.update({ scheduleOverride: null } as never);
  assert.deepEqual((await state()).requests, { open: true });
});

// A player (the web skins, the desktop app's "line closed" slip) shows /state's
// answer before anyone types, so both routes must give one answer at any
// moment, line included. The zero-listener pause is the one deliberate
// difference and is out of /state on purpose (util/requests-open.ts).
test('GET /state and POST /request agree, line included, in every state', async (t) => {
  stubNetwork(t);
  const cases: Array<[string, () => Promise<void>]> = [
    ['station off', async () => { await onAir({ closeRequests: true }); await settings.update({ requests: { enabled: false } } as never); }],
    ['closing show', async () => { await onAir({ closeRequests: true }); }],
    ['open show', async () => { await onAir({ closeRequests: false }); }],
    ['no show', async () => { await settings.update({ scheduleOverride: null } as never); }],
  ];
  for (const [label, arrange] of cases) {
    await settings.update({ requests: REQUESTS_OPEN } as never);
    await arrange();
    const published = (await state()).requests;
    const res = await ask();
    if (published.open === false) {
      assert.equal(res.status, 503, label);
      assert.deepEqual(await res.json(), { success: false, message: published.message }, label);
    } else {
      assert.deepEqual(published, { open: true }, label);
      assert.equal(res.status, 202, `${label}: ${await res.clone().text()}`);
      await settled(((await res.json()) as { requestId: string }).requestId);
    }
  }
});

// No restart, no settings write: a closing show on the weekly grid closes the
// line when its hour starts and opens it again when its hour ends, on the next
// read. Only Date is mocked, so the server's own timers still run.
test('a scheduled closing show closes requests at its hour and reopens them after, on the next read', async (t) => {
  const { zonedParts } = await import('../src/time.js');
  const HOUR = 3_600_000;
  const inShow = Date.UTC(2026, 0, 3, 19, 30); // a January Saturday: no DST edge an hour either side
  const p = zonedParts(new Date(inShow));
  const schedule: (string | null)[][] = Array.from({ length: 7 }, () => Array(24).fill(null));
  schedule[p.dow][p.hour] = 's_live';
  await settings.update({
    shows: [{ id: 's_live', name: 'Harbour Session', personaId: host(), closeRequests: true }],
    schedule,
    scheduleOverride: null,
  } as never);

  const closed = { open: false, reason: 'show', message: 'Requests are closed during Harbour Session. They reopen when the show ends.' };
  t.mock.timers.enable({ apis: ['Date'], now: inShow - HOUR });
  assert.deepEqual((await state()).requests, { open: true }, 'the hour before the show');

  t.mock.timers.setTime(inShow);
  assert.deepEqual((await state()).requests, closed, 'the show has started');
  const res = await ask();
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { success: false, message: closed.message });

  t.mock.timers.setTime(inShow + HOUR);
  assert.deepEqual((await state()).requests, { open: true }, 'the show has ended');
  t.mock.timers.reset();
  await settings.update({ schedule: {} } as never);
});

test('two closing shows back to back: the first does not promise requests reopen at its end', async (t) => {
  const { zonedParts } = await import('../src/time.js');
  const HOUR = 3_600_000;
  const inShow = Date.UTC(2026, 0, 3, 19, 30);
  const p = zonedParts(new Date(inShow));
  const q = zonedParts(new Date(inShow + HOUR));
  const schedule: (string | null)[][] = Array.from({ length: 7 }, () => Array(24).fill(null));
  schedule[p.dow][p.hour] = 's_live';
  schedule[q.dow][q.hour] = 's_next';
  const shows = (nextCloses: boolean) => [
    { id: 's_live', name: 'Harbour Session', personaId: host(), closeRequests: true },
    { id: 's_next', name: 'Late Set', personaId: host(), closeRequests: nextCloses },
  ];
  await settings.update({ shows: shows(true), schedule, scheduleOverride: null } as never);
  t.mock.timers.enable({ apis: ['Date'], now: inShow });

  const kept = 'Requests are closed during Harbour Session, and the show after it keeps them closed.';
  assert.deepEqual((await state()).requests, { open: false, reason: 'show', message: kept });
  const res = await ask();
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { success: false, message: kept });

  // The next show reopens them: the line goes back to its promise.
  await settings.update({ shows: shows(false), schedule } as never);
  assert.equal((await state()).requests.message, 'Requests are closed during Harbour Session. They reopen when the show ends.');
  t.mock.timers.reset();
  await settings.update({ schedule: {} } as never);
});

test('station switch off: the old 503 and line, on POST and in /state, whatever the show', async () => {
  await onAir({ closeRequests: true });
  await settings.update({ requests: { enabled: false } } as never);
  const res = await ask();
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { success: false, message: 'Requests are temporarily closed.' });
  assert.deepEqual((await state()).requests, { open: false, reason: 'station', message: 'Requests are temporarily closed.' });
});

test('a show without the switch takes requests as before', async (t) => {
  stubNetwork(t);
  await onAir({});
  assert.deepEqual((await state()).requests, { open: true });
  const res = await ask();
  assert.equal(res.status, 202, await res.clone().text());
  const { requestId } = await res.json() as { requestId: string };
  await settled(requestId);
});

test('an operator push on a closing show still queues', async (t) => {
  stubNetwork(t);
  await onAir({ closeRequests: true });
  const res = await realFetch(`${base}/dj/queue-track`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-subwave-console': '1' },
    body: JSON.stringify(SONG),
  });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(queue.upcoming.at(-1)?.track?.id, 'song-1');
});

test('the MCP request tool reports the closed line, not a generic failure', async () => {
  await onAir({ closeRequests: true });
  const client = new SubwaveClient({ baseUrl: base });
  await assert.rejects(client.requestSong('anything'), (err: unknown) => {
    assert.ok(err instanceof SubwaveError);
    assert.equal(err.message, 'Requests are closed during Harbour Session. They reopen when the show ends.');
    return true;
  });
});
