// Admin desk reads must be scoped to the live desk and use stored waveforms.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after } from 'node:test';

process.env.ADMIN_USER = 'desk-test';
process.env.ADMIN_PASS = 'desk-test-password';
const express = (await import('express')).default;
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const { fineLevelsBlob } = await import('../src/music/fine-levels.js');
await library.load();
const { queue } = await import('../src/broadcast/queue.js');
const { router } = await import('../src/routes/mixing-desk.js');
const app = express();
app.use(router);
const server = createServer(app);
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/now-playing`;
const auth = { Authorization: 'Basic ' + Buffer.from('desk-test:desk-test-password').toString('base64') };
const routes = ['waveform-peaks?id=a', 'visual-events?id=a', 'stem-mix-peaks?clip=x',
  ...['stem-beats-preview', 'stem-beats-preview-peaks', 'stem-blend-preview', 'stem-blend-preview-peaks']
    .map(r => r + '?outgoingId=a&incomingId=b&role=outgoing&stem=drums')];
const get = (route: string, authorized = true) => fetch(base + '/' + route, { headers: authorized ? auth : {} });
after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  db.close();
});

test('every desk route requires admin authentication', async () => {
  for (const route of [...routes, 'queue-status', 'beat-grid?id=a']) assert.equal((await get(route, false)).status, 401, route);
});

test('absent tracks and unprepared pairs cannot expose audio', async () => {
  for (const route of [...routes, 'beat-grid?id=a']) assert.equal((await get(route)).status, 404, route);
  for (const route of routes.slice(3)) {
    assert.equal((await get(route.replace('role=outgoing', 'role=invalid'))).status, 400);
  }
});

test('the desk overlaps two tracks by the seam the queue forecasts', async () => {
  const current = queue.current;
  const upcoming = queue.upcoming;
  // The on-air track's exit, as visual-events reports it for the desk.
  const overlap = async (outgoing: Record<string, unknown>, incoming: Record<string, unknown> = {}) => {
    queue.current = { track: { id: 'a', crossSec: 6 }, ...outgoing } as unknown as typeof queue.current;
    queue.upcoming = [{ track: { id: 'b' }, ...incoming }] as unknown as typeof queue.upcoming;
    const response = await get('visual-events?id=a');
    assert.equal(response.status, 200);
    const body = await response.json() as { deckAudio: { id: string; crossSec: number }[] };
    return body.deckAudio.find(row => row.id === 'a')?.crossSec;
  };
  try {
    assert.equal(await overlap({ gridCrossSec: 4 }), 4, 'a grid cross shorter than the stamp');
    assert.equal(await overlap({ gridCrossSec: 9 }), 6, 'the mixer takes the shorter of grid and stamp');
    assert.equal(await overlap({ gridCrossSec: 0 }), 6, 'a grid cross of 0 is no grid cross');
    assert.equal(await overlap({}, { bedded: true, bedDelaySec: 3 }), 0, 'a bed before the next track');
    assert.equal(await overlap({}, { pauseDelaySec: 12 }), 0, 'a pause-and-talk break before it');
  } finally {
    queue.current = current;
    queue.upcoming = upcoming;
  }
});

test('the desk draws a Stem Beats mix with the handover it was rendered with', async () => {
  const { current, upcoming } = queue;
  const timing = { sampleRate: 1000, incomingEntryFrame: 33_000, handoverFrame: 43_000, outgoingEndFrame: 43_000 };
  const drawn = async (handoverSec?: number) => {
    queue.current = { track: { id: 'a', crossSec: 6 }, stemBlend: { kind: 'stem-beats', incomingTrackId: 'b', clipSec: 72,
      clipPath: '/x.wav', beatsPlayback: { timing, style: 'short-exchange', handoverSec } } } as unknown as typeof queue.current;
    queue.upcoming = [{ track: { id: 'b' }, stemSeam: true }] as unknown as typeof queue.upcoming;
    const body = await (await get('visual-events?id=a')).json() as { stemTransition: { timing: typeof timing } };
    return body.stemTransition.timing;
  };
  try {
    assert.deepEqual(await drawn(), timing);
    assert.deepEqual(await drawn(38.42), { ...timing, handoverFrame: 38_420 });
  } finally {
    queue.current = current;
    queue.upcoming = upcoming;
  }
});

test('the desk draws a Stem Blend handover from where the last line ends to where the next singer arrives', async () => {
  const { current, upcoming } = queue;
  const handover = { beats: 16, lineEndsSec: 8, voiceInSec: 15.5, arrivesSec: 16, outgoingRate: 1, outgoingFrom: [[0, 100]], incomingFrom: [[8, 4]] };
  const drawn = async (regular: object) => {
    queue.current = { track: { id: 'a', crossSec: 0.3 }, stemBlend: { kind: 'stem-blend', incomingTrackId: 'b', clipSec: 18,
      clipPath: '/x.wav', leadPath: '/x-lead.wav', entryPath: '/x-entry.wav', regular } } as unknown as typeof queue.current;
    queue.upcoming = [{ track: { id: 'b' }, stemSeam: true }] as unknown as typeof queue.upcoming;
    const { stemTransition: made } = await (await get('visual-events?id=a')).json() as { stemTransition: Record<string, unknown> };
    return [made.incomingAtSec, made.outgoingUntilSec, made.forecastOffsetSec];
  };
  try {
    assert.deepEqual(await drawn({ style: 'drums-late', handover }), [8, 16, 8]);
    assert.deepEqual(await drawn({ style: 'drums-late' }), [0, 18, 0]);
  } finally {
    queue.current = current;
    queue.upcoming = upcoming;
  }
});

test('queue readiness answers only for pairs still adjacent, and only an armed clip stays verified', async () => {
  for (const id of ['qa', 'qb', 'qc']) db.upsertTrackMeta(id, { title: id });
  const current = queue.current;
  const upcoming = queue.upcoming;
  type Row = { id: string; outgoingId: string | null; blend: string; stemBeats: string };
  const read = async () => (await (await get('queue-status')).json() as Row[])
    .map(({ id, outgoingId, blend, stemBeats }) => ({ id, outgoingId, blend, stemBeats }));
  try {
    const a = { track: { id: 'qa' }, stemBlend: { kind: 'stem-blend', incomingTrackId: 'qb' } };
    const b = { track: { id: 'qb' }, stemSeam: true };
    const c = { track: { id: 'qc' } };
    queue.current = a as unknown as typeof queue.current;
    queue.upcoming = [b, c] as unknown as typeof queue.upcoming;
    // The first read starts the background measurement and answers what it had.
    await read();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.deepEqual(await read(), [
      { id: 'qb', outgoingId: 'qa', blend: 'verified', stemBeats: 'unavailable' },
      { id: 'qc', outgoingId: 'qb', blend: 'unavailable', stemBeats: 'unavailable' },
    ]);
    // The clip is pulled: the cached row no longer says verified.
    delete (b as { stemSeam?: boolean }).stemSeam;
    assert.equal((await read())[0]?.blend, 'unknown');
    // The order changes: neither measured pair is adjacent now.
    queue.upcoming = [c, b] as unknown as typeof queue.upcoming;
    assert.deepEqual(await read(), []);
  } finally {
    queue.current = current;
    queue.upcoming = upcoming;
  }
});

test('a track with stored 25 ms levels draws them, so its kicks show', async () => {
  db.upsertTrackMeta('fa', { title: 'FA' });
  // 10 s: a kick every 500 ms (frame 0, 20, 40, …) 25 dB over the body.
  const levels = new Uint8Array(400).map((_, frame) => frame % 20 === 0 ? 230 : 150);
  db.requireDb().prepare('UPDATE tracks SET loudness_curve_json = ?, decoded_duration_ms = ?, fine_levels = ? WHERE id = ?')
    .run(JSON.stringify({ whole: { startMs: 3000, stepMs: 1000, lufs: Array(8).fill(-100) } }), 10_000,
      fineLevelsBlob({ frameMs: 25, floorDb: -80, levels }), 'fa');
  const current = queue.current;
  try {
    queue.current = { track: { id: 'fa' } } as typeof queue.current;
    const result = await (await get('waveform-peaks?id=fa')).json() as { peaks: number[]; scale: string; durationSec: number };
    assert.equal(result.scale, 'rms');
    assert.equal(result.durationSec, 10);
    assert.equal(result.peaks.length, 2000);
    // 5 ms a bar: the kick at 0 ms, and the body 250 ms later.
    assert.ok(result.peaks[0]! > 0.9, `kick ${result.peaks[0]}`);
    assert.ok(result.peaks[50]! < 0.2, `body ${result.peaks[50]}`);
  } finally {
    queue.current = current;
  }
});

test('waveforms use the stored curve and report missing measurements', async () => {
  db.upsertTrackMeta('a', { title: 'A' });
  db.upsertTrackMeta('b', { title: 'B' });
  const current = queue.current;
  const upcoming = queue.upcoming;
  try {
    queue.current = { track: { id: 'a' } } as typeof queue.current;
    queue.upcoming = [{ track: { id: 'b' } }] as typeof queue.upcoming;
    let response = await get('waveform-peaks?id=a');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { peaks: null, reason: 'not-measured', beatsMs: [], downbeatsMs: [] });
    const curve = JSON.stringify({ whole: { startMs: 3000, stepMs: 1000, lufs: [-300, -240, -200] } });
    db.requireDb().prepare('UPDATE tracks SET loudness_curve_json = ? WHERE id = ?').run(curve, 'a');
    response = await get('waveform-peaks?id=a');
    const result = await response.json() as { peaks: number[]; scale: string };
    assert.equal(result.scale, 'loudness');
    assert.ok(result.peaks.length > 0);
    assert.ok(result.peaks.every(n => Number.isFinite(n)));
    for (const route of routes.slice(3)) assert.equal((await get(route)).status, 404);
  } finally {
    queue.current = current;
    queue.upcoming = upcoming;
  }
});

test('desk grid reads follow late preparation and subsequent revisions', async () => {
  const settings = await import('../src/settings.js');
  const { beatThisModelSha256 } = await import('../src/schemas/beat-grid.js');
  const wasEnabled = settings.get().audio.wholeTrackBeatGrids;
  const current = queue.current;
  const sql = db.requireDb();
  const id = 'desk-late-grid';
  db.upsertTrackMeta(id, { title: id });
  try {
    await settings.update({ audio: { wholeTrackBeatGrids: true } });
    queue.current = { track: { id } } as typeof queue.current;
    assert.deepEqual(await (await get(`beat-grid?id=${id}`)).json(),
      { revision: null, beatsMs: [], downbeatsMs: [] });
    const grid = {
      status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
      modelSha256: beatThisModelSha256.small0[0], preprocessingVersion: 1,
      durationMs: 2000, beatsMs: [0, 500, 1000, 1500], downbeatsMs: [0, 1000],
      source: { sha256: 'a'.repeat(64), bytes: 123, complete: true },
    };
    sql.prepare(`INSERT INTO whole_track_beat_grids
      (track_id, revision, grid_json, encoding_version, status, source_bytes, model, model_sha256)
      VALUES (?, ?, ?, 0, 'ready', 123, 'small0', ?)`)
      .run(id, 'first', JSON.stringify(grid), grid.modelSha256);
    assert.deepEqual(await (await get(`beat-grid?id=${id}`)).json(),
      { revision: 'first', beatsMs: grid.beatsMs, downbeatsMs: grid.downbeatsMs });
    assert.deepEqual(await (await get(`beat-grid?id=${id}&revision=first`)).json(),
      { revision: 'first', unchanged: true });
    sql.prepare('UPDATE whole_track_beat_grids SET revision = ?, grid_json = ? WHERE track_id = ?')
      .run('second', JSON.stringify({ ...grid, beatsMs: [10, 510, 1010, 1510], downbeatsMs: [10, 1010] }), id);
    assert.deepEqual(await (await get(`beat-grid?id=${id}&revision=first`)).json(),
      { revision: 'second', beatsMs: [10, 510, 1010, 1510], downbeatsMs: [10, 1010] });
    // The row's columns still name revision 'second', but the grid no longer reads.
    sql.prepare('UPDATE whole_track_beat_grids SET grid_json = ? WHERE track_id = ?')
      .run(JSON.stringify({ ...grid, beatsMs: [1000, 0] }), id);
    assert.deepEqual(await (await get(`beat-grid?id=${id}&revision=second`)).json(),
      { revision: null, beatsMs: [], downbeatsMs: [] });
  } finally {
    queue.current = current;
    sql.prepare('DELETE FROM whole_track_beat_grids WHERE track_id = ?').run(id);
    await settings.update({ audio: { wholeTrackBeatGrids: wasEnabled } });
  }
});
