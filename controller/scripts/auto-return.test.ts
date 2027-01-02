// Auto-return (S19, getsubwave/desktop#20; broadcast/auto-return-policy.ts).
// What regresses here does so on air, silently:
//
//  - The clock runs only while the mode runs as Manual AND no DJ track is
//    queued or on air. A DJ with a track queued is driving however long ago
//    they last pressed, and a DJ's track still playing holds the desk however
//    long it is: the clock starts when it ENDS and the fallback takes over. A
//    listener request alone, queued or on air, does not hold the desk.
//  - When it runs out the mode goes back to Auto through setStationMode,
//    persisted, with reason auto-return and no surface.
//  - Any operator on-air write resets it, refused or not; a read never does.
//  - There is no off: the minutes may change, never to 0, and a stored 0 is
//    repaired to the default.
//  - A station in Auto reads the minutes and nothing else, and nothing fires.
//  - The admin GET /dj/mode carries the deadline while the clock runs; the
//    public /state never carries the clock, which would date the last press.
//  - A press that lands while the return waits its turn keeps the desk.
//
// Run: `npm test -- auto-return`.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { coldLoadSettings } from './test-utils/settings.js';

const root = createTempDir(join(tmpdir(), 'subwave-auto-return-'));
process.env.STATE_DIR = root;
process.env.ADMIN_USER = 'return-admin';
process.env.ADMIN_PASS = 'return-pass';

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const mode = await import('../src/broadcast/station-mode.js');
const policy = await import('../src/broadcast/auto-return-policy.js');
const { queue } = await import('../src/broadcast/queue.js');
const { publicQueueState } = await import('../src/util/public-feed.js');
const { stationModeViewSchema, stationModePublicSchema } = await import('../src/schemas/station-mode.js');
const { operatorOnAir } = await import('../src/middleware/operator-on-air.js');
const { router: djRouter } = await import('../src/routes/dj.js');
const { router: djOnAirRouter } = await import('../src/routes/dj/on-air.js');
const { router: djQueueRouter } = await import('../src/routes/dj/queue.js');
const { router: djSkillsRouter } = await import('../src/routes/dj/skills.js');
const { router: jinglesRouter } = await import('../src/routes/jingles.js');
const { router: sfxRouter } = await import('../src/routes/sfx.js');
const { router: steerRouter } = await import('../src/routes/steer.js');
const { router: showsRouter } = await import('../src/routes/shows.js');
const { router: subFlowRouter } = await import('../src/routes/library/sub-flow.js');

await settings.load();

const q = queue as any;
q.persist = () => {};
q.drainToLiquidsoap = async () => {};

const app = express();
app.use(express.json());
app.use(djRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const auth = { authorization: `Basic ${Buffer.from('return-admin:return-pass').toString('base64')}` };

after(async () => {
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  await new Promise((resolve) => server.close(resolve));
  await removeTempDir(root);
});

beforeEach(async () => {
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  queue.upcoming = [];
  queue.current = null;
  q._autoReturn = policy.STOPPED_CLOCK;
  await settings.update({ autoReturn: { minutes: 10 } } as never);
});

const track = (id: string) => ({ id, title: id, artist: 'A', album: 'B', duration: 200 });
const djItem = (id: string) => ({ track: track(id), requestedBy: 'studio', operator: true });
const requestItem = (id: string) => ({ track: track(id), requestedBy: 'Sam' });
const MIN = 60_000;

// ── the policy, pure ────────────────────────────────────────────────────────

test('the clock runs only in Manual with no DJ track queued or on air', () => {
  assert.equal(policy.clockRuns('manual', [], null), true);
  assert.equal(policy.clockRuns('auto', [], null), false);
  assert.equal(policy.clockRuns('manual', [djItem('a')], null), false);
  assert.equal(policy.clockRuns('manual', [{ track: track('s'), steer: 'night drive' }] as any, null), false, 'a steer is the DJ driving');
  assert.equal(policy.clockRuns('manual', [requestItem('r')] as any, null), true, 'a listener request does not hold the desk');
  // On air: the DJ's own track holds it; a request or a fallback play does not.
  assert.equal(policy.clockRuns('manual', [], djItem('on')), false);
  assert.equal(policy.clockRuns('manual', [], { track: track('s'), steer: 'night drive' } as any), false);
  assert.equal(policy.clockRuns('manual', [], requestItem('r') as any), true);
  assert.equal(policy.clockRuns('manual', [], { track: track('f'), source: 'auto' } as any), true);
});

test('the deadline is the later of emptied and last press, plus the minutes', () => {
  let c = policy.observe(policy.STOPPED_CLOCK, true, 1_000);
  assert.equal(policy.deadline(c, true, 10), 1_000 + 10 * MIN);
  // Looking again never resets a running clock.
  c = policy.observe(c, true, 5_000);
  assert.equal(policy.deadline(c, true, 10), 1_000 + 10 * MIN);
  // A press does.
  c = policy.press(c, 7_000);
  assert.equal(policy.deadline(c, true, 10), 7_000 + 10 * MIN);
  // An old press never pulls a later emptying back.
  const late = policy.observe(policy.press(policy.STOPPED_CLOCK, 0), true, 9 * MIN);
  assert.equal(policy.deadline(late, true, 10), 19 * MIN);
  // A DJ track queued stops it; emptying again starts it from then.
  c = policy.observe(c, false, 8_000);
  assert.equal(policy.deadline(c, false, 10), null);
  c = policy.observe(c, true, 20_000);
  assert.equal(policy.deadline(c, true, 10), 20_000 + 10 * MIN);
  assert.equal(policy.due(c, true, 10, 20_000 + 10 * MIN - 1), false);
  assert.equal(policy.due(c, true, 10, 20_000 + 10 * MIN), true);
});

// ── the setting ─────────────────────────────────────────────────────────────

test('the minutes change, but never to off', async () => {
  assert.equal(policy.autoReturnMinutes(), 10, 'default 10');
  await settings.update({ autoReturn: { minutes: 25 } } as never);
  assert.equal(policy.autoReturnMinutes(), 25);
  for (const bad of [0, -5, 121, 'off', null]) {
    await assert.rejects(settings.update({ autoReturn: { minutes: bad } } as never), /autoReturn\.minutes/);
  }
  assert.equal(policy.autoReturnMinutes(), 25, 'a refused write leaves it as it was');

  // Survives a cold load (controller/CLAUDE.md: load() composes explicitly).
  const { STATE_DIR } = await import('../src/config.js');
  const stored = JSON.parse(readFileSync(join(STATE_DIR, 'settings.json'), 'utf8'));
  assert.equal((await coldLoadSettings(stored)).autoReturn.minutes, 25);

  // A hand-edited 0 is repaired to the default, never read as off.
  assert.equal((await coldLoadSettings({ ...stored, autoReturn: { minutes: 0 } })).autoReturn.minutes, 10);
  assert.equal(policy.autoReturnMinutes(), 10);
});

// ── the station ─────────────────────────────────────────────────────────────

test('an Auto station reads the minutes and nothing else, and nothing fires', async () => {
  assert.deepEqual(mode.stationModeView().autoReturn, { minutes: 10 });
  q._autoReturn = { emptySince: 0, lastPress: 0 };
  queue.maybeAutoReturn(Date.now() + 999 * MIN);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mode.stationModeView().mode, 'auto');
  assert.equal(mode.stationModeView().changedAt, undefined, 'nothing was stamped');
});

test('in Manual with an empty queue, the admin read carries the deadline and /state does not', async () => {
  const before = Date.now();
  await mode.setStationMode('manual', { reason: 'operator', via: 'api' });
  const parsed = stationModeViewSchema.parse(mode.stationModeView());
  assert.equal(parsed.autoReturn.minutes, 10);
  const at = Date.parse(parsed.autoReturn.at!);
  assert.ok(at >= before + 10 * MIN && at <= Date.now() + 10 * MIN, `deadline ${parsed.autoReturn.at}`);
  // The public feed: the mode and what it runs as, nothing that dates a press.
  const snap = publicQueueState(queue.snapshot() as any) as any;
  assert.deepEqual(Object.keys(stationModePublicSchema.parse(snap.mode)).sort(), ['assistAvailable', 'mode', 'runsAs']);
  assert.deepEqual(Object.keys(snap.mode).sort(), ['assistAvailable', 'mode', 'runsAs']);
});

test('a DJ track queued stops the clock; a request alone does not', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  queue.upcoming = [djItem('a')] as any;
  assert.equal(queue.autoReturnView().at, undefined);
  queue.maybeAutoReturn(Date.now() + 999 * MIN);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mode.stationModeView().mode, 'manual', 'a DJ with a track queued is driving');

  queue.upcoming = [requestItem('r')] as any;
  const t0 = Date.now();
  const at = Date.parse(queue.autoReturnView(t0).at!);
  assert.equal(at, t0 + 10 * MIN, 'starts once no DJ track is queued or on air');
});

test('a DJ track longer than the setting plays out first; the clock starts when it ends', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  // A 12-minute mix on air under a 10-minute setting, nothing queued behind it.
  queue.current = { ...djItem('mix'), track: { ...track('mix'), duration: 12 * 60 } } as any;
  const t0 = Date.now();
  assert.equal(queue.autoReturnView(t0).at, undefined, 'no deadline while the DJ\'s track plays');
  queue.maybeAutoReturn(t0 + 11 * MIN);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mode.stationModeView().mode, 'manual', 'eleven minutes in, still the DJ\'s');
  assert.deepEqual(mode.stationModeView().autoReturn, { minutes: 10 }, 'no deadline while it plays');

  // The mix ends and the fallback takes over: the clock starts from that moment.
  queue.current = { track: track('fallback'), source: 'auto', requestedBy: null } as any;
  const ended = t0 + 12 * MIN;
  assert.equal(Date.parse(queue.autoReturnView(ended).at!), ended + 10 * MIN);
  queue.maybeAutoReturn(ended + 10 * MIN - 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mode.stationModeView().mode, 'manual', 'not before ten minutes of fallback');
  queue.maybeAutoReturn(ended + 10 * MIN);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(mode.stationModeView().reason, 'auto-return');
});

test('a listener request on air does not hold the desk', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  queue.current = requestItem('r') as any;
  assert.ok(queue.autoReturnView().at, 'the clock runs under a request');
});

test('when it runs out, the station goes back to Auto, persisted, reason auto-return', async () => {
  await mode.setStationMode('manual', { reason: 'operator', via: 'web-admin' });
  const at = Date.parse(queue.autoReturnView().at!);
  queue.maybeAutoReturn(at - 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mode.stationModeView().mode, 'manual', 'not before its time');

  queue.maybeAutoReturn(at);
  await new Promise((r) => setTimeout(r, 50));
  const view = mode.stationModeView();
  assert.equal(view.mode, 'auto');
  assert.equal(view.reason, 'auto-return');
  assert.equal(view.via, undefined, 'the station did it, not a surface');
  assert.deepEqual(view.autoReturn, { minutes: 10 }, 'the clock stops in Auto');
  mode._reloadStationModeForTests();
  const disk = JSON.parse(readFileSync(mode.STATION_MODE_FILE, 'utf8'));
  assert.equal(disk.mode, 'auto');
  assert.equal(disk.reason, 'auto-return');
  assert.equal(queue.pickGateClosed() === 'manual-mode', false, 'the AI may pick again');
});

test('a press that lands while the return waits its turn keeps the desk', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  const now = Date.now();
  q._autoReturn = { emptySince: now - 11 * MIN, lastPress: now - 11 * MIN };
  // Another mode write is in flight, so the return queues behind it.
  const ahead = mode.setStationMode('manual', { reason: 'operator' });
  queue.maybeAutoReturn(now);
  queue.noteOperatorOnAir(now + 1);
  await ahead;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(mode.stationModeView().mode, 'manual', 'the press came first');
  assert.equal(q._autoReturnFiring, false, 'free to fire on a later tick');
});

test('a changed setting moves a running deadline', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  const t = Date.now();
  const first = Date.parse(queue.autoReturnView(t).at!);
  await settings.update({ autoReturn: { minutes: 30 } } as never);
  assert.equal(Date.parse(queue.autoReturnView(t).at!), first + 20 * MIN);
});

test('an operator on-air write resets the clock, refused or not; a read never does', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  q._autoReturn = { emptySince: Date.now() - 9 * MIN, lastPress: Date.now() - 9 * MIN };
  const old = Date.parse(queue.autoReturnView().at!);

  // Reads: the mode, the seam.
  await fetch(`${base}/dj/mode`, { headers: auth });
  await fetch(`${base}/dj/seam`, { headers: auth });
  assert.equal(Date.parse(queue.autoReturnView().at!), old, 'a read never holds the desk');

  // An unauthenticated write is not an operator.
  await fetch(`${base}/dj/queue/nope`, { method: 'DELETE' });
  assert.equal(Date.parse(queue.autoReturnView().at!), old);

  // A refused write still counts: someone is at the desk.
  const t = Date.now();
  const r = await fetch(`${base}/dj/queue/nope`, { method: 'DELETE', headers: auth });
  assert.notEqual(r.status, 200);
  assert.ok(Date.parse(queue.autoReturnView().at!) >= t + 10 * MIN);

  // Setting the mode it already has stamps nothing, but is still a press.
  q._autoReturn = { emptySince: Date.now() - 9 * MIN, lastPress: Date.now() - 9 * MIN };
  const t2 = Date.now();
  const same = await fetch(`${base}/dj/mode`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'manual' }),
  });
  const body = stationModeViewSchema.parse(await same.json());
  assert.ok(Date.parse(body.autoReturn.at!) >= t2 + 10 * MIN, 'the response carries the reset deadline');
});

test('every on-air write route carries the reset, and no read does', () => {
  const routes = (router: any) => router.stack
    .filter((l: any) => l.route)
    .map((l: any) => ({
      key: `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`,
      resets: l.route.stack.some((s: any) => s.handle === operatorOnAir),
    }));
  const all = [djOnAirRouter, djQueueRouter, djSkillsRouter, jinglesRouter, sfxRouter, steerRouter, showsRouter, subFlowRouter].flatMap(routes);
  const resetting = all.filter((r) => r.resets).map((r) => r.key).sort();
  assert.deepEqual(resetting, [
    'DELETE /dj/drop/:id',
    'DELETE /dj/queue/:trackId',
    'DELETE /dj/queue/block/:blockId',
    'DELETE /schedule/override',
    'DELETE /steer',
    'POST /dj/drop',
    'POST /dj/fade',
    'POST /dj/mode',
    'POST /dj/queue-block',
    'POST /dj/queue-track',
    'POST /dj/queue/clear',
    'POST /dj/queue/move',
    'POST /dj/say',
    'POST /dj/seam/ask',
    'POST /dj/segment',
    'POST /dj/skill',
    'POST /dj/skip',
    'POST /dj/speech/stop',
    'POST /jingles/:filename/play',
    'POST /library/sub-flow/:id/queue',
    'POST /schedule/override',
    'POST /sfx/:name/play',
    'POST /steer',
  ]);
  assert.deepEqual(all.filter((r) => r.resets && r.key.startsWith('GET')), []);
});
