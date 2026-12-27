// The station mode (subwave-pro#25, broadcast/station-mode.ts). What regresses
// here does so on air, silently:
//
//  - A station that never sets it is in Auto, with no change record, and the
//    gates read exactly as before: absent or unreadable state is Auto.
//  - It survives a restart: the file is the mode, and a fresh read finds it.
//  - Manual closes both of the controller's own gates (the pick gate and the
//    autonomous-talk gate) whatever the auto-pick / auto-link / voice switches
//    hold, and /state reports the switches as they act on air.
//  - Assist is stored as asked and runs as Manual, and says so.
//  - Setting the mode it already has stamps nothing, so a console's "the mode
//    changed without you" banner never fires for a change that did not happen.
//  - The route is admin only, and records which surface switched it. That
//    record stays on the admin read: the public /state carries the mode alone.
//  - A pick the AI was still choosing when the station left Auto never reaches
//    the queue; an operator's own pick does.
//  - Outside Auto a write to the auto-pick or auto-link switch is refused and
//    the stored switch is untouched, so it comes back as the operator left it.
//
// Run: `npm test -- station-mode`.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-station-mode-'));
process.env.STATE_DIR = root;
process.env.ADMIN_USER = 'mode-admin';
process.env.ADMIN_PASS = 'mode-pass';

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const mode = await import('../src/broadcast/station-mode.js');
const { autoVoiceAllowed } = await import('../src/broadcast/voice-policy.js');
const { shouldFire } = await import('../src/broadcast/dj-gate.js');
const { queue } = await import('../src/broadcast/queue.js');
const { publicQueueState } = await import('../src/util/public-feed.js');
const { stationModeViewSchema } = await import('../src/schemas/station-mode.js');
const { enqueuePick } = await import('../src/broadcast/dj-agent/enqueue.js');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: stationRouter } = await import('../src/routes/settings/station.js');
const { requestsClosureNow } = await import('../src/util/requests-open.js');
const { scheduledTalkAir, withTalkAir } = await import('../src/broadcast/talk-air.js');
const { talkTickPlan, TALK_SLOTS } = await import('../src/broadcast/talk-scheduler.js');

await settings.load();

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};

const app = express();
app.use(express.json());
app.use(djRouter);
app.use(stationRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const auth = { authorization: `Basic ${Buffer.from('mode-admin:mode-pass').toString('base64')}` };

after(async () => {
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  await new Promise((resolve) => server.close(resolve));
  await removeTempDir(root);
});

// The mode without its auto-return clock, whose deadline is wall-clock time
// (auto-return.test.ts pins the clock itself).
const bare = ({ autoReturn: _clock, ...rest }: any) => rest;

// Each test starts from a station that never set its mode.
beforeEach(() => {
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  queue.upcoming = [];
  queue.autoPick = true;
  queue.autoLink = true;
});

test('never set: Auto, no change record, and every gate as before', () => {
  // The only new thing an Auto station reads is the auto-return minutes, so a
  // console can state the rule before a switch: no deadline, no clock.
  assert.deepEqual(mode.stationModeView(), { mode: 'auto', runsAs: 'auto', assistAvailable: false, autoReturn: { minutes: 10 } });
  assert.equal(mode.aiOnAir(), true);
  assert.equal(autoVoiceAllowed(), true);
  assert.notEqual(queue.pickGateClosed(), 'manual-mode');
  const snap = queue.snapshot() as any;
  assert.equal(snap.autoPick, true);
  assert.equal(snap.autoLink, true);
  // Auto-pick off still reads as it always did.
  queue.autoPick = false;
  assert.equal(queue.pickGateClosed(), 'auto-pick-off');
  assert.equal((queue.snapshot() as any).autoPick, false);
});

test('an unreadable or unknown file is Auto, not a guess', () => {
  writeFileSync(mode.STATION_MODE_FILE, '{not json');
  mode._reloadStationModeForTests();
  assert.equal(mode.stationModeView().mode, 'auto');

  writeFileSync(mode.STATION_MODE_FILE, JSON.stringify({ mode: 'live', changedAt: 'x' }));
  mode._reloadStationModeForTests();
  assert.deepEqual(bare(mode.stationModeView()), { mode: 'auto', runsAs: 'auto', assistAvailable: false });

  // A known mode keeps, an unknown reason or surface is dropped.
  writeFileSync(mode.STATION_MODE_FILE, JSON.stringify({ mode: 'manual', changedAt: '2026-12-02T21:06:00.000Z', reason: 'magic', via: 'fax' }));
  mode._reloadStationModeForTests();
  assert.deepEqual(bare(mode.stationModeView()), {
    mode: 'manual', runsAs: 'manual', assistAvailable: false, changedAt: '2026-12-02T21:06:00.000Z',
  });
});

test('Show only forbids music and requests while keeping scheduled speech', async () => {
  const at = new Date('2026-12-27T20:04:27.431Z');
  const { changed, view } = await mode.setStationMode('show-only', { reason: 'operator', via: 'api' }, at);
  assert.equal(changed, true);
  assert.equal(view.mode, 'show-only');
  assert.equal(view.runsAs, 'manual');
  assert.equal(mode.aiOnAir(), false);
  assert.equal(mode.showOnlyOnAir(), true);
  assert.equal(mode.musicPlaybackAllowed(), false);
  assert.equal(autoVoiceAllowed(), true);
  assert.equal(queue.pickGateClosed(), 'show-only-mode');
  assert.equal(queue.stationHoldsPicks(), true);
  assert.equal((queue.snapshot() as any).autoPick, false);
  assert.equal((queue.snapshot() as any).autoLink, false);
  assert.deepEqual(await queue.playJingle('test.wav'), { ok: false, reason: 'show-only' });
  const stationId = await fetch(`${base}/dj/segment`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'station-id' }),
  });
  assert.equal(stationId.status, 409);
  assert.equal(scheduledTalkAir(), 'immediate');
  assert.equal(await withTalkAir('next-track', async () => (await import('../src/broadcast/talk-air.js')).currentTalkAir()), 'immediate');
  const plan = talkTickPlan({
    now: new Date('2026-12-27T20:15:00.000Z'),
    lastTalkBreakAt: 0,
    pendingTalk: null,
    eligible: kind => kind === 'station-id',
    externalSlot: () => null,
    noTrackBoundaries: mode.showOnlyOnAir(),
    fired: {},
    logged: {},
    slots: TALK_SLOTS.filter(slot => slot.kind === 'station-id'),
  });
  assert.equal(plan[0]?.act, 'fire');
  if (plan[0]?.act === 'fire') assert.equal(plan[0].air, 'immediate');
  assert.equal(requestsClosureNow().open, false);
  assert.equal(await queue.push({ track: { id: 'show-only-track', title: 'Forbidden', artist: 'Nobody', duration: 180 } as any }), -3);
  assert.equal(queue.autoReturnView(at.getTime()).at, undefined);

  mode._reloadStationModeForTests();
  assert.equal(mode.stationModeView().mode, 'show-only');
});

test('Manual survives a restart and closes both gates, whatever the switches say', async () => {
  const at = new Date('2026-12-02T21:06:00.000Z');
  const { changed, view } = await mode.setStationMode('manual', { reason: 'operator', via: 'api' }, at);
  assert.equal(changed, true);
  assert.deepEqual(bare(view), {
    mode: 'manual', runsAs: 'manual', assistAvailable: false,
    changedAt: at.toISOString(), reason: 'operator', via: 'api',
  });

  // A controller restart reads the file back.
  mode._reloadStationModeForTests();
  assert.deepEqual(mode.stationModeView(), view);
  assert.equal(JSON.parse(readFileSync(mode.STATION_MODE_FILE, 'utf8')).mode, 'manual');

  // The switches still hold on, and nothing acts on them.
  assert.equal(queue.autoPick, true);
  assert.equal(queue.pickGateClosed(), 'manual-mode');
  assert.equal(autoVoiceAllowed(), false);
  assert.equal(shouldFire('hourly'), false, 'no scheduled talk row fires');
  const snap = publicQueueState(queue.snapshot() as any) as any;
  assert.equal(snap.autoPick, false);
  assert.equal(snap.autoLink, false);
  // The public feed says what the station is doing, never when, why or from
  // where it last changed: that is operator activity.
  // Nor the auto-return clock: its deadline moves with every press, so it
  // would say when the operator last pressed something. The admin read has it.
  assert.deepEqual(snap.mode, { mode: 'manual', runsAs: 'manual', assistAvailable: false });
  assert.ok(Date.parse(mode.stationModeView().autoReturn.at!) > Date.now());

  // Back to Auto: the switches act again, as they were.
  await mode.setStationMode('auto', { reason: 'operator' });
  assert.equal((queue.snapshot() as any).autoPick, true);
  assert.notEqual(queue.pickGateClosed(), 'manual-mode');
  assert.equal(autoVoiceAllowed(), true);
});

test('the voice switch still silences Auto on its own', async () => {
  await settings.update({ tts: { ...settings.get().tts, enabled: false } });
  try {
    assert.equal(mode.aiOnAir(), true);
    assert.equal(autoVoiceAllowed(), false);
  } finally {
    await settings.update({ tts: { ...settings.get().tts, enabled: true } });
  }
});

test('Assist is stored as asked and runs as Manual until it exists', async () => {
  await mode.setStationMode('assist', { reason: 'operator' });
  const view = mode.stationModeView();
  assert.equal(view.mode, 'assist');
  assert.equal(view.runsAs, 'manual');
  assert.equal(view.assistAvailable, false);
  assert.equal(mode.aiOnAir(), false);
  assert.equal(queue.pickGateClosed(), 'manual-mode');
});

test('setting the mode it already has changes and stamps nothing', async () => {
  const first = await mode.setStationMode('manual', { reason: 'operator', via: 'web-admin' }, new Date('2026-12-02T20:00:00Z'));
  const again = await mode.setStationMode('manual', { reason: 'operator', via: 'api' }, new Date('2026-12-02T22:00:00Z'));
  assert.equal(again.changed, false);
  assert.deepEqual(again.view, first.view);
});

test('leaving Auto with nothing queued hands the air to the coast at once', async () => {
  const reasons: string[] = [];
  const original = q.handOverToCoast;
  q.handOverToCoast = (r: string) => reasons.push(r);
  try {
    await mode.setStationMode('manual', { reason: 'operator' });
    assert.deepEqual(reasons, ['manual-mode']);
    // Manual to Assist is not leaving Auto: nothing more to report.
    await mode.setStationMode('assist', { reason: 'operator' });
    assert.deepEqual(reasons, ['manual-mode']);
  } finally {
    q.handOverToCoast = original;
  }
});

test('GET/POST /dj/mode: admin only, validated, and it names the surface', async () => {
  assert.equal((await fetch(`${base}/dj/mode`)).status, 401);
  assert.equal((await fetch(`${base}/dj/mode`, { method: 'POST' })).status, 401);

  const bad = await fetch(`${base}/dj/mode`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'live' }),
  });
  assert.equal(bad.status, 400);
  assert.equal(mode.stationModeView().mode, 'auto');

  const web = await fetch(`${base}/dj/mode`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json', 'X-Subwave-Console': '1' },
    body: JSON.stringify({ mode: 'manual' }),
  });
  assert.equal(web.status, 200);
  const body = await web.json() as any;
  assert.equal(body.changed, true);
  assert.equal(body.mode, 'manual');
  assert.equal(body.via, 'web-admin');
  assert.equal(body.reason, 'operator');

  const api = await fetch(`${base}/dj/mode`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'auto' }),
  });
  assert.equal((await api.json() as any).via, 'api');

  const read = await fetch(`${base}/dj/mode`, { headers: auth });
  assert.deepEqual(stationModeViewSchema.parse(await read.json()), mode.stationModeView());
});

test('a pick still being chosen when the station leaves Auto never reaches the queue', async () => {
  const pushed: unknown[] = [];
  const lines: string[] = [];
  const held = Object.create(queue, {
    push: { value: async (item: unknown) => { pushed.push(item); return 0; } },
    log: { value: (_kind: string, text: string) => { lines.push(text); } },
  });
  const song = { id: 'mode-1', title: 'Late Pick', artist: 'The Model', duration: 200 };

  await mode.setStationMode('manual', { reason: 'operator' });
  assert.equal(queue.stationHoldsPicks(), true);
  assert.equal(await enqueuePick(held, song, 'a pick', 'agent'), -1);
  assert.equal(pushed.length, 0, 'withdrawn before push()');
  assert.match(lines.join('\n'), /Late Pick.*the station left Auto/);

  // An operator's own pick (a steer's opening track) is not the AI acting by itself.
  assert.equal(await enqueuePick(held, song, 'steer opening list', 'steer', null, null, {}, { byOperator: true }), 0);
  assert.equal(pushed.length, 1);

  // Auto-pick off is not the station mode: a pick in flight lands as it always did.
  await mode.setStationMode('auto', { reason: 'operator' });
  queue.autoPick = false;
  assert.equal(queue.stationHoldsPicks(), false);
  assert.equal(await enqueuePick(held, song, 'a pick', 'agent'), 0);
});

test('outside Auto a write to either switch is refused and the stored switch keeps', async () => {
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as any };
  };
  queue.autoPick = false;
  queue.autoLink = false;
  await mode.setStationMode('manual', { reason: 'operator' });

  // What an older client sends: it reads "off" and asks for the opposite.
  const pick = await post('/auto-pick', { on: true });
  assert.equal(pick.status, 409);
  assert.match(pick.body.error, /in Manual.*auto-pick/);
  assert.equal(pick.body.autoPick, false);
  assert.equal(pick.body.mode.mode, 'manual');
  assert.equal(queue.autoPick, false, 'the stored switch is untouched');

  const link = await post('/dj/auto-link', { on: true });
  assert.equal(link.status, 409);
  assert.match(link.body.error, /in Manual.*auto-link/);
  assert.equal(queue.autoLink, false, 'the stored switch is untouched');

  // No `on` is a read, in any mode.
  assert.equal((await post('/auto-pick', {})).status, 200);

  // Back in Auto both switches are as the operator left them, and writable.
  await mode.setStationMode('auto', { reason: 'operator' });
  assert.equal((queue.snapshot() as any).autoPick, false);
  const on = await post('/dj/auto-link', { on: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.autoLink, true);
  assert.equal(queue.autoLink, true);
});
