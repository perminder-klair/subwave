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
//  - The route is admin only, and records which surface switched it.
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
const { router: djRouter } = await import('../src/routes/dj.js');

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
const auth = { authorization: `Basic ${Buffer.from('mode-admin:mode-pass').toString('base64')}` };

after(async () => {
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  await new Promise((resolve) => server.close(resolve));
  await removeTempDir(root);
});

// Each test starts from a station that never set its mode.
beforeEach(() => {
  rmSync(mode.STATION_MODE_FILE, { force: true });
  mode._reloadStationModeForTests();
  queue.upcoming = [];
  queue.autoPick = true;
  queue.autoLink = true;
});

test('never set: Auto, no change record, and every gate as before', () => {
  assert.deepEqual(mode.stationModeView(), { mode: 'auto', runsAs: 'auto', assistAvailable: false });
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
  assert.deepEqual(mode.stationModeView(), { mode: 'auto', runsAs: 'auto', assistAvailable: false });

  // A known mode keeps, an unknown reason or surface is dropped.
  writeFileSync(mode.STATION_MODE_FILE, JSON.stringify({ mode: 'manual', changedAt: '2026-12-02T21:06:00.000Z', reason: 'magic', via: 'fax' }));
  mode._reloadStationModeForTests();
  assert.deepEqual(mode.stationModeView(), {
    mode: 'manual', runsAs: 'manual', assistAvailable: false, changedAt: '2026-12-02T21:06:00.000Z',
  });
});

test('Manual survives a restart and closes both gates, whatever the switches say', async () => {
  const at = new Date('2026-12-02T21:06:00.000Z');
  const { changed, view } = await mode.setStationMode('manual', { reason: 'operator', via: 'api' }, at);
  assert.equal(changed, true);
  assert.deepEqual(view, {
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
  assert.deepEqual(stationModeViewSchema.parse(snap.mode), view);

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
  const body = await web.json();
  assert.equal(body.changed, true);
  assert.equal(body.mode, 'manual');
  assert.equal(body.via, 'web-admin');
  assert.equal(body.reason, 'operator');

  const api = await fetch(`${base}/dj/mode`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'auto' }),
  });
  assert.equal((await api.json()).via, 'api');

  const read = await fetch(`${base}/dj/mode`, { headers: auth });
  assert.deepEqual(stationModeViewSchema.parse(await read.json()), mode.stationModeView());
});

test('POST /dj/auto-link answers what acts on air', async () => {
  await mode.setStationMode('manual', { reason: 'operator' });
  const res = await fetch(`${base}/dj/auto-link`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ on: true }),
  });
  const body = await res.json();
  assert.equal(queue.autoLink, true, 'the switch is stored');
  assert.equal(body.autoLink, false, 'and reported off while in Manual');
  assert.equal(body.mode.mode, 'manual');
});
