// A normal library run ends by measuring what DJ Hot Mix reads, for its new
// tracks (music/beat-grid-run.ts), against a stub analyzer.
//
// Pinned here:
//   - only new tracks: grid, drop, bars and phase in one pass, and what is
//     settled is not asked for again; the older ones are counted in the log;
//   - what is new (library-db/new-tracks.ts): added while a saved show has Hot
//     Mix on, until measured, however the run that added it ended; never a
//     library that was there before, a replaced file or an adopted id;
//   - nothing is asked of the analyzer without a Hot Mix show, with whole-track
//     grids off (never switched on here) or with preparation paused;
//   - turning Hot Mix off during the step ends it, and a stopped run keeps every
//     track measured so far;
//   - three failures leave a track out, a long run of them ends the step without
//     blaming the tracks;
//   - the shipped CLIs, `analyze-library.ts` and its --re-analyze.
// Run: npm test -- beat-grid-run
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { hats, wavOf } from './test-utils/hats.js';
import { listen } from './test-utils/http.js';
import { beatThisModelSha256, BAR_STRUCTURE_VERSION } from '../src/schemas/beat-grid.js';

const state = createTempDir(join(tmpdir(), 'subwave-grid-run-'));
const BYTES = 123;
const beatsMs = Array.from({ length: 256 }, (_, i) => i * 500);
const agreeing = Array.from({ length: 64 }, (_, j) => (j * 4 + 1) * 500);
const recording = wavOf(hats(beatsMs.map((ms) => ms / 1000 + 0.012), 128));
const level = (n: number, v: number) => Array(n).fill(v) as number[];
const structureOf = (startMs: number, n = 63) => ({
  structure_version: BAR_STRUCTURE_VERSION, runs: [[startMs, 2_000_000, n]], kick: level(n, -0.5), kicks: level(n, 4), beatKicks: level(n, 15),
  bass: level(n, -3), mid: level(n, -2), high: level(n, -1), level: level(n, 0), melody: level(n, 12.5),
});

// Every facet asked for, with the track it was asked for.
const asked: Array<{ facet: string; id: string }> = [];
const broken = new Set<string>();
// What the music server lists.
let served: string[] = [];
let allBroken = false;
// Runs before a grid is answered; `false` leaves the request unanswered.
let onGrid: ((id: string) => void | false) | null = null;
const idIn = (s: string) => /(?:new|old|bad|live|walk)-\d+/.exec(decodeURIComponent(s))?.[0] ?? '?';
const server = await listen(async (req, res) => {
  const url = req.url ?? '/';
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const send = (value: object) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
  if (url.includes('/rest/stream')) { res.setHeader('Content-Length', recording.length); return void res.end(recording); }
  if (url.includes('/rest/getAlbumList2')) {
    const more = !Number(new URL(url, 'http://x').searchParams.get('offset') ?? 0) && served.length;
    return send({ 'subsonic-response': { status: 'ok', albumList2: { album: more ? [{ id: 'album', name: 'Album', artist: 'Fixture' }] : [] } } });
  }
  if (url.includes('/rest/getAlbum')) {
    const song = served.map((id) => ({ id, title: id, artist: 'Fixture', album: 'Album', duration: 128, size: BYTES }));
    return send({ 'subsonic-response': { status: 'ok', album: { id: 'album', name: 'Album', artist: 'Fixture', song } } });
  }
  if (url.includes('/rest/')) return send({ 'subsonic-response': { status: 'failed', error: { code: 0, message: 'fixture' } } });
  if (url === '/health') return send({ ok: true, engines: ['analyze'], analyze_bar_structure_capable: true });
  const payload = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  const id = idIn(String(payload.url ?? payload.path ?? ''));
  const facet = payload.facets?.[0] as string | undefined;
  // The whole-track tempo pass is a request of its own, and optional.
  if (payload.compare_librosa_tempos) {
    asked.push({ facet: 'tempo', id });
    return send({ ok: false, error: 'not in this fixture' });
  }
  if (!facet) {
    asked.push({ facet: 'analysis', id });
    return send({ ok: true, bpm: 120, key: '8A', intro_ms: 1000, confidence: 0.9, loudness_lufs: -10, peak_db: -1 });
  }
  asked.push({ facet, id });
  const answer = (data: object) => send({ ok: true, facets: { [facet]: { status: 'ok', data } } });
  if (facet === 'bar_structure') return answer({ bar_structure: structureOf(payload.bar_structure_grid.segments[0].downbeatMs) });
  if (facet === 'half_bar_drop') return answer({ half_bar_drop: { beatMs: 129 * 500, jumpDb: 20 } });
  if (onGrid?.(id) === false) return;
  if (allBroken || broken.has(id)) return send({ ok: true, facets: { [facet]: { status: 'failed', reason: 'cannot decode' } } });
  return answer({ beat_grid_device: 'cpu', whole_beat_grid: {
    status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0', modelSha256: beatThisModelSha256.small0[0],
    preprocessingVersion: 1, durationMs: 128_000, beatsMs, downbeatsMs: agreeing, source: { sha256: 'a'.repeat(64), bytes: BYTES, complete: true },
  } });
});
Object.assign(process.env, {
  STATE_DIR: state, ANALYZE_URL: server.url, NAVIDROME_URL: server.url, NAVIDROME_USER: 'fixture', NAVIDROME_PASS: 'fixture',
  LIQUIDSOAP_HOST: '127.0.0.1', LIQUIDSOAP_PORT: '1',
});
for (const k of ['ANALYZE_DOWNBEATS', 'ANALYZE_AUDIO_EMBEDDING', 'ANALYZE_VOCAL_ACTIVITY', 'ANALYZE_QUIET_ONLY']) delete process.env[k];
process.env.ANALYZE_WHOLE_FILE = '0';

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const { canonicalId } = await import('../src/music/id-canonical.js');
const { SOURCE_SWITCH_PATH } = await import('../src/setup/music-source.js');
const { MAX_FAILURE_RUN, markTracksThisWalkAdds, measureForHotMix } = await import('../src/music/beat-grid-run.js');
await settings.load();
await db.open({ embeddingDim: 8 });

const file = join(state, 'settings.json');
const saved = () => JSON.parse(readFileSync(file, 'utf8'));
// The show as the station saves it, in schedule.json: the step reads the files as saved.
const showsFile = join(state, 'schedule.json');
const hotMix = (enabled: boolean) => writeFileSync(showsFile, JSON.stringify({ shows: [{ id: 's_mix', name: 'Mix', hotMix: { enabled } }], schedule: {}, override: null }));
async function audio(patch: object, mix = true) {
  await settings.update({ audio: patch } as never);
  hotMix(mix);
}
const add = (...ids: string[]) => { for (const id of ids) db.upsertTrackMeta(id, { title: id, artist: 'Fixture', duration: 128, fileSize: BYTES }); };
// Tracks added by a walk that began with the Hot Mix switch as saved now.
const walkIn = async (...ids: string[]) => { await markTracksThisWalkAdds(); add(...ids); };
// What a step logged.
async function logged<T>(run: () => Promise<T>): Promise<{ result: T; log: string }> {
  const real = console.log;
  let log = '';
  console.log = (...args: unknown[]) => { log += `${args.join(' ')}\n`; };
  try { return { result: await run(), log }; } finally { console.log = real; }
}
const gridIds = () => (db.requireDb().prepare('SELECT track_id AS id FROM whole_track_beat_grids ORDER BY track_id').all() as Array<{ id: string }>).map((r) => r.id);
const measuredFor = (facet: string) => asked.filter((a) => a.facet === facet).map((a) => a.id);
const wipe = () => { for (const t of ['tracks', 'whole_track_beat_grids', 'beat_grid_run_failures', 'beat_grid_new_track_switch']) db.requireDb().prepare(`DELETE FROM ${t}`).run(); };
test.beforeEach(async () => {
  wipe();
  asked.length = 0;
  broken.clear();
  served = [];
  allBroken = false;
  onGrid = null;
  await audio({ wholeTrackBeatGrids: true, beatGridBackgroundPaused: false });
});
test.after(async () => {
  db.close();
  server.server.closeAllConnections();
  await server.close();
  await removeTempDir(state);
});

test('only new tracks are measured, each with its grid, bars and phase; the older ones are counted and named', async () => {
  add('old-1', 'old-2');
  await walkIn('new-9');
  const { result: r, log } = await logged(() => measureForHotMix());
  assert.deepEqual([r?.scope, r?.measured, r?.failed, r?.stopped], [1, 1, 0, null]);
  assert.deepEqual([gridIds(), db.newTrackIds()], [['new-9'], []]);
  assert.match(log, /2 older tracks have no beat grid.*use “Prepare beat grids” on the Library page/);
  assert.match(log, /Measuring for Hot Mix \(beat grid, bar lines, bar structure\): 1 new track\./);
  const bars = db.barStructureRow('new-9');
  assert.equal(bars?.status, 'ok');
  assert.ok(bars?.phase, 'percussion phase');
  asked.length = 0;
  const again = await logged(() => measureForHotMix());
  assert.equal(again.result, null);
  assert.deepEqual(asked, []);
  assert.match(again.log, /2 older tracks have no beat grid/, 'said again while it is true');
});

test('a show saved by the station itself is seen, and one left in settings.json is not', async () => {
  await audio({ wholeTrackBeatGrids: true }, false);
  writeFileSync(file, JSON.stringify({ ...saved(), shows: [{ id: 's_old', name: 'Old', hotMix: { enabled: true } }] }));
  await walkIn('old-1');
  assert.deepEqual(db.newTrackIds(), []);
  await settings.update({ shows: [{ id: 's_mix', name: 'Mix', personaId: settings.get().personas[0].id, hotMix: { enabled: true } }] } as never);
  assert.equal(saved().shows, undefined, 'the station keeps shows out of settings.json');
  await walkIn('new-1');
  assert.deepEqual(db.newTrackIds(), ['new-1']);
  assert.equal((await measureForHotMix())?.measured, 1);
});

test('turning Hot Mix on makes no existing track new', async () => {
  await audio({ wholeTrackBeatGrids: true }, false);
  await walkIn('old-1', 'old-2');
  hotMix(true);
  await walkIn('old-1', 'old-2');
  assert.deepEqual(db.newTrackIds(), [], 'a walk that sees them again adds nothing');
  assert.equal(await measureForHotMix(), null);
  assert.deepEqual(asked, []);
});

test('a new track a run did not reach is measured by a later one: limit, pause', async () => {
  await walkIn('new-1', 'new-2', 'new-3');
  // Tempo and key landed: only the mark still says it is new.
  for (const id of ['new-1', 'new-2', 'new-3']) db.upsertTrackAnalysis(id, { bpm: 120, musicalKey: '8A', source: 'full' });
  assert.match((await logged(() => measureForHotMix({ limit: 1 }))).log, /1 new track, 2 more on later runs/);
  assert.deepEqual(gridIds(), ['new-1']);
  await audio({ beatGridBackgroundPaused: true });
  assert.match((await logged(() => measureForHotMix())).log, /preparation is paused.*2 new tracks wait for a later run/);
  await audio({ beatGridBackgroundPaused: false });
  await walkIn();
  assert.equal((await measureForHotMix())?.scope, 2);
  assert.deepEqual([gridIds(), db.newTrackIds()], [['new-1', 'new-2', 'new-3'], []]);
});

test('a replaced file or an adopted id is no new track, and a new track keeps its mark across an adoption', async () => {
  await walkIn('new-1');
  await measureForHotMix();
  db.clearTrackAudio('new-1', 456);
  await walkIn('new-1');
  assert.deepEqual([gridIds(), db.newTrackIds()], [[], []]);

  const [oldId, unreached] = ['0123456789abcdef0123456789abcdef', 'fedcba9876543210fedcba9876543210'];
  add(oldId);
  db.setNewTrackMarking(false);
  db.requireDb().prepare('DELETE FROM beat_grid_new_tracks').run();
  db.setNewTrackMarking(true);
  add(unreached);
  await walkIn(canonicalId(oldId), canonicalId(unreached));
  assert.deepEqual(db.newTrackIds(), [unreached], 'a walk cut short before the adoption');
  db.adoptRotatedIds(new Set([canonicalId(oldId), canonicalId(unreached)]));
  assert.deepEqual(db.newTrackIds(), [canonicalId(unreached)]);
  db.pruneMissingTracks(new Set(['new-1']));
  assert.equal(db.requireDb().prepare('SELECT count(*) FROM beat_grid_new_tracks').pluck().get(), 0, 'a mark goes with its track');
});

test('nothing is new to measure while a change of music source is open', async () => {
  await walkIn('new-1');
  const marker = join(state, 'music-source-switch.json');
  assert.equal(marker, SOURCE_SWITCH_PATH);
  writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), from: 'a', to: 'b' }));
  try {
    assert.match((await logged(() => measureForHotMix())).log, /change of music source is not finished. 1 new track waits/);
  } finally {
    rmSync(marker);
  }
  assert.deepEqual(asked, []);
});

test('nothing is asked without a Hot Mix show, with grids off, or paused, and the switch is left alone', async () => {
  await walkIn('new-1');
  await audio({ wholeTrackBeatGrids: true }, false);
  assert.equal(await measureForHotMix(), null);
  await audio({ wholeTrackBeatGrids: false });
  assert.equal(await measureForHotMix(), null);
  assert.equal(saved().audio.wholeTrackBeatGrids, false);
  await audio({ wholeTrackBeatGrids: true, beatGridBackgroundPaused: true });
  assert.equal(await measureForHotMix(), null);
  assert.deepEqual(asked, []);
});

test('turning Hot Mix off ends the step after the track in hand, which is kept', async () => {
  await walkIn('new-1', 'new-2', 'new-3');
  onGrid = () => hotMix(false);
  const r = await measureForHotMix();
  assert.match(r!.stopped!, /no show has Hot Mix on/);
  assert.deepEqual(gridIds(), ['new-1']);
});

test('a track that fails is tried on three runs, then left out until its file changes', async () => {
  await walkIn('bad-1', 'new-1');
  broken.add('bad-1');
  for (let run = 1; run <= 3; run++) {
    asked.length = 0;
    const r = await measureForHotMix();
    assert.equal(r?.failed, 1, `run ${run}`);
    assert.ok(measuredFor('beat_grid').includes('bad-1'));
  }
  asked.length = 0;
  assert.equal(await measureForHotMix(), null);
  assert.deepEqual(asked, []);
  assert.equal(db.gridRunFailures().get('bad-1')?.attempts, 3);
  db.requireDb().prepare('UPDATE tracks SET file_size = 456 WHERE id = ?').run('bad-1');
  await measureForHotMix();
  assert.ok(measuredFor('beat_grid').includes('bad-1'), 'a replaced file is tried again');
});

test('a long run of failures ends the step and counts against no track', async () => {
  await walkIn(...Array.from({ length: MAX_FAILURE_RUN + 10 }, (_, i) => `bad-${100 + i}`));
  allBroken = true;
  const r = await measureForHotMix();
  assert.equal(r?.failed, MAX_FAILURE_RUN);
  assert.match(r!.stopped!, /in a row failed/);
  assert.equal(db.gridRunFailures().size, 0);
});

// The shipped entry point, in its own process, as the controller spawns it.
function cli(...flags: string[]) { return spawnCli(['--skip-walk', ...flags]); }
function spawnCli(flags: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/music/analyze-library.ts', ...flags],
    { cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  return { child, done: new Promise<string>((resolve) => child.once('close', () => resolve(out))) };
}

test('analyze-library measures only the new tracks, shows progress, and is unchanged without Hot Mix', async () => {
  add('old-1');
  db.upsertTrackAnalysis('old-1', { bpm: 120, musicalKey: '8A', source: 'full' });
  await audio({ wholeTrackBeatGrids: true }, false);
  await walkIn('new-8');
  const without = await cli('--limit', '5').done;
  assert.doesNotMatch(without, /Hot Mix/);
  assert.deepEqual([measuredFor('analysis'), gridIds()], [['new-8'], []], without);

  hotMix(true);
  await walkIn('new-9');
  const out = await cli().done;
  assert.match(out, /2 older tracks have no beat grid/, out);
  assert.match(out, /bar structure\): 1 new track\./, out);
  assert.deepEqual(gridIds(), ['new-9'], out);
  assert.match(out, /"label":"Measuring for Hot Mix","done":1,"total":1/, out);
  assert.match(out, /1 of 1 measured/, out);

  // A re-analysis redoes the analysis and measures nothing.
  await walkIn('new-7');
  await cli('--re-analyze').done;
  assert.deepEqual(gridIds(), ['new-9']);
});

test('a first import makes every track new: counted before it starts, held to the limit, and the rest kept through a run without the analyzer', async () => {
  served = ['walk-1', 'walk-2', 'walk-3'];
  const first = await spawnCli(['--limit', '1']).done;
  assert.match(first, /bar structure\): 1 new track, 2 more on later runs\. /, first);
  assert.ok(first.indexOf('2 more on later runs') < first.indexOf('"label":"Measuring for Hot Mix"'), first);
  assert.doesNotMatch(first, /older track/);
  assert.deepEqual(gridIds(), ['walk-1']);

  const down = await spawnCli(['--walk'], { ANALYZE_URL: 'http://127.0.0.1:1', ANALYZE_PYTHON: '' }).done;
  assert.match(down, /the analyzer does not answer\. 2 new tracks wait for a later run/, down);
  await spawnCli(['--walk']).done;
  assert.deepEqual(gridIds(), ['walk-1', 'walk-2', 'walk-3']);
});

test('stopping the run ends the step at once, and the next run goes on from there', async () => {
  await walkIn('live-1', 'live-2', 'live-3');
  for (const id of ['live-1', 'live-2', 'live-3']) db.upsertTrackAnalysis(id, { bpm: 120, musicalKey: '8A', source: 'full' });
  const run = cli();
  onGrid = (id) => {
    if (id !== 'live-2') return;
    run.child.kill('SIGTERM');
    return false;
  };
  await run.done;
  assert.deepEqual(gridIds(), ['live-1']);
  assert.ok(!measuredFor('beat_grid').includes('live-3'));
  onGrid = null;
  const r = await measureForHotMix();
  assert.equal(r?.scope, 2);
  assert.deepEqual(gridIds(), ['live-1', 'live-2', 'live-3']);
});
