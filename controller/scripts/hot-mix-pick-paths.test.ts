// DJ Hot Mix through the real pick paths, with only HTTP stubbed: the Agentic
// discovery tools (and so the Track Shortlist, which runs its searches through
// them), the stateless pool behind them, a steer, the request route, the show
// editor's count and the saved show across a cold load. The show is a real
// takeover, so what reaches each path is what settings.resolveActiveShow says,
// and every tempo comes from a real stored whole-track grid, fitted on read.
//
// The rules pinned here: off is unchanged; the tools are HARD on the window;
// the pool never starves, it takes the nearest tempos; every tempo is the Hot
// Mix resolver's (the fitted grid's when the policy trusts it for Hot Mix,
// the one the seam planner reads; never the quick head estimate nor a grid
// held on a metrical disagreement), and the model reads only that; a show
// with a curve anchors on the curve's tempo, not on the track before; requests
// close by default and the toggle opens them.
// Run: `npm test -- hot-mix-pick-paths`.

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-hot-mix-picks-'));
process.env.STATE_DIR = stateRoot;
process.env.NAVIDROME_URL = 'http://hot-mix-picks.invalid';
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const blocklist = await import('../src/music/blocklist.js');
const { queue } = await import('../src/broadcast/queue.js');
const { pickViaPool, clearPoolCache } = await import('../src/music/picker.js');
const { clearPlaylistCache } = await import('../src/music/show-playlist.js');
const { livePickerScope } = await import('../src/broadcast/dj-agent.js');
const { buildPickerTools } = await import('../src/llm/internal/tools/picker/index.js');
const { steeredShow } = await import('../src/music/steer.js');
const { hotMixOf, mixTempoOf } = await import('../src/music/hot-mix-policy.js');
const { clearHotMixTempoMemo, hotMixGridFor, hotMixTempoCensus } = await import('../src/music/hot-mix-grid.js');
const { router: requestRouter } = await import('../src/routes/request.js');
const { router: publicRouter } = await import('../src/routes/public.js');
const { requestsClosure } = await import('../src/util/requests-open.js');
const { predecessorContext } = await import('../src/broadcast/dj-agent/pick-context.js');
const { hotMixTempoNote } = await import('../src/music/show-candidates.js');

type Song = { id: string; title: string; artist: string; duration: number; genre: string; genres: Array<{ name: string }>; bpm?: number };
let seq = 0;
const song = (id: string, bpm?: number): Song => ({
  id, title: id, artist: `Act ${++seq}`, duration: 300, genre: 'House', genres: [{ name: 'House' }],
  ...(bpm === undefined ? {} : { bpm }),
});

// A whole-track grid as the analyzer stores it: a beat every period over 300 s,
// a downbeat every fourth. `noisyFrom`: from that share of the track on, an
// extra off-beat detection after every beat, which pulls the fit's coverage
// under the gate (0.77 from 0.7) without moving its tempo. `steady`: from that
// share on, the tempo drops by a fifth.
function storedGrid(bpm: number, { noisyFrom = 1, steady = 1 } = {}) {
  const beatsMs: number[] = [];
  const p = 60_000 / bpm;
  for (let t = 200; t < 299_999; t += t / 300_000 < steady ? p : p * 1.25) {
    beatsMs.push(Math.round(t));
    if (t / 300_000 >= noisyFrom) beatsMs.push(Math.round(t + p * 0.37));
  }
  beatsMs.sort((a, b) => a - b);
  return {
    status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
    modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
    preprocessingVersion: 1, durationMs: 300_000, source: { sha256: 'd'.repeat(64), bytes: 123, complete: true },
    beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
  };
}

// A library row for `id`: the head analysis's quick tempo (`stored`), and a
// stored whole-track grid at `grid` BPM (none when absent).
let revision = 0;
function measure(id: string, { stored, grid, noisyFrom, steady }: { stored: number; grid?: number; noisyFrom?: number; steady?: number }) {
  db.upsertTrackMeta(id, { title: id, artist: `Act ${id}`, album: 'Album', duration: 300, fileSize: 123 } as never);
  db.upsertTrackAnalysis(id, { bpm: stored, musicalKey: '8A', loudnessLufs: -9, source: 'full' } as never);
  if (grid == null) return;
  db.requireDb().prepare('INSERT OR REPLACE INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)')
    .run(id, `r${++revision}`, JSON.stringify(storedGrid(grid, { noisyFrom, steady })));
}

// The fixtures' library rows, written once the library is open (before()).
const seeds: Array<() => void> = [];

let random: Song[] = [];
let offered: Array<Array<{ id: string }>> = [];

const realFetch = globalThis.fetch;
const app = express();
app.use(express.json());
app.use(requestRouter);
app.use(publicRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

before(async () => {
  await settings.load();
  await settings.update({
    tts: { enabled: false },
    audio: { wholeTrackBeatGrids: true },
    llm: { provider: 'openai-compatible', model: 'hot-mix-test', baseUrl: 'http://hot-mix-model.invalid/v1', apiKey: 'test' },
  } as never);
  await blocklist.load();
  await library.load();
  for (const seed of seeds) seed();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const raw = String(input instanceof Request ? input.url : input);
    if (raw.startsWith(base)) return realFetch(input, init);
    const url = new URL(raw);
    if (url.hostname === 'hot-mix-model.invalid') {
      // The pool's model call: record what it was offered and take the first.
      const body = JSON.parse(String(init?.body));
      let payload: any = null;
      try { payload = JSON.parse(body.messages.find((m: any) => m.role === 'user').content.split('\n\n')[0]); } catch { /* not a pool pick */ }
      if (!Array.isArray(payload?.candidates)) return new Response('offline', { status: 503 });
      offered.push(payload.candidates);
      return chatCompletionResponse({
        id: 'c', created: 0, model: 'hot-mix-test',
        message: {
          role: 'assistant', content: null, tool_calls: [{
            id: 't', type: 'function',
            function: { name: body.tools[0].function.name, arguments: JSON.stringify({ id: payload.candidates[0].id, reason: 'Fixture' }) },
          }],
        },
      });
    }
    // Anything else (an opened request resolving in the background) is refused,
    // not asserted: it runs after its test has already answered.
    if (url.hostname !== 'hot-mix-picks.invalid') return new Response('offline', { status: 503 });
    const endpoint = url.pathname.split('/').at(-1);
    const data = endpoint === 'getRandomSongs' ? { randomSongs: { song: random } }
      : endpoint === 'getSongsByGenre' ? { songsByGenre: { song: random } }
        : endpoint === 'getGenres' ? { genres: { genre: [{ value: 'House', songCount: 10 }] } }
          : {};
    return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } });
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  library.shutdown();
  await removeTempDir(stateRoot);
});

beforeEach(() => {
  random = [];
  offered = [];
  clearPoolCache();
  clearPlaylistCache();
});

async function onAir(show: Record<string, unknown>) {
  const now = Date.now();
  await settings.update({
    shows: [{ id: 's_mix', name: 'Future Frequencies', personaId: settings.get().personas[0].id, ...show }],
    scheduleOverride: { showId: 's_mix', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  } as never);
  return settings.resolveActiveShow();
}

// The track on air, measured with a trusted grid at `onAirBpm` (null: no
// library row at all, its tempo unknown).
function stubQueue(onAirBpm: number | null = 124) {
  const q = Object.create(queue);
  const id = onAirBpm == null ? 'on-air-unknown' : `on-air-${onAirBpm}`;
  if (onAirBpm != null) measure(id, { stored: onAirBpm, grid: onAirBpm });
  q.current = { track: { id, title: 'On Air', artist: 'On Air Act', ...(onAirBpm == null ? {} : { bpm: onAirBpm }) } };
  q.upcoming = [];
  q.history = [];
  q._recentPlays = [];
  const logs: string[] = [];
  q.log = (_kind: string, line: string) => { logs.push(line); };
  return { q, logs };
}

const MIX = { hotMix: { enabled: true, maxStepPct: 6 } };
const IN = song('in-window', 128);
const HALF = song('half-time', 62);
const FAR = song('far', 140);
const UNKNOWN = song('unknown');
// A quick head estimate inside the window and no grid: unknown to Hot Mix.
const ESTIMATE_ONLY = song('estimate-only', 126);
seeds.push(() => {
  measure('in-window', { stored: 128, grid: 128 });
  measure('half-time', { stored: 62, grid: 62 });
  measure('far', { stored: 140, grid: 140 });
  measure('estimate-only', { stored: 126 });
});

// ─── Agentic discovery tools ────────────────────────────────────────────────

test('agentic: the live scope measures the window from the track on air, and every tool is hard on it', async () => {
  await onAir(MIX);
  random = [IN, HALF, FAR, UNKNOWN, ESTIMATE_ONLY];
  const { q } = stubQueue(124);
  const { scope } = await livePickerScope(q);
  assert.deepEqual(scope.tempoWindow, { anchorBpm: 124, maxStepPct: 6, targetBpm: null, anchoredOn: 'predecessor' });
  const { tools, seen } = buildPickerTools(scope) as any;
  await tools.randomSongs.execute({}, {});
  assert.deepEqual([...seen.keys()].sort(), ['half-time', 'in-window']);
});

test('agentic: an explicit pick anchor, not the track on air, is what the step is measured from', async () => {
  await onAir(MIX);
  measure('queued', { stored: 137, grid: 140 });
  const { q } = stubQueue(124);
  const { scope } = await livePickerScope(q, { pickAnchor: { id: 'queued', title: 'Queued', artist: 'Q', bpm: 137 } });
  assert.equal(scope.tempoWindow?.anchorBpm, 140, "the grid's tempo, not the head's");
});

test('agentic: without a curve, an anchor known only by its quick estimate cannot anchor a step', async () => {
  await onAir(MIX);
  const { q } = stubQueue(124);
  const { scope } = await livePickerScope(q, { pickAnchor: { id: 'estimate-only', title: 'E', artist: 'E', bpm: 126 } });
  assert.equal(scope.tempoWindow, null);
});

test('agentic: a show without Hot Mix has no window and sees every track', async () => {
  await onAir({});
  random = [IN, FAR, UNKNOWN];
  const { q } = stubQueue(124);
  const { scope } = await livePickerScope(q);
  assert.equal(scope.tempoWindow, null);
  const { tools, seen } = buildPickerTools(scope) as any;
  await tools.randomSongs.execute({}, {});
  assert.deepEqual([...seen.keys()].sort(), ['far', 'in-window', 'unknown']);
});

test('agentic: an anchor with no tempo and no curve leaves the pick unconstrained', async () => {
  await onAir(MIX);
  const { q } = stubQueue(null);
  const { scope } = await livePickerScope(q);
  assert.equal(scope.tempoWindow, null);
});

test('agentic: a tool left with nothing names the tempo window', async () => {
  await onAir(MIX);
  random = [FAR];
  const { q } = stubQueue(124);
  const { scope } = await livePickerScope(q);
  const { tools } = buildPickerTools(scope) as any;
  const answer = await tools.randomSongs.execute({}, {});
  assert.deepEqual(answer.tracks ?? answer, []);
  if (answer.note) assert.match(answer.note, /Hot Mix tempo window/);
});

// ─── The stateless pool ─────────────────────────────────────────────────────

const pool = (q: any, activeShow: unknown) =>
  pickViaPool(q, { dominantMood: null, activeShow, time: { period: 'night' } }, null, null, {});

test('pool: only tracks inside the window are offered, and the booth log names it', async () => {
  const show = await onAir(MIX);
  random = [IN, FAR, UNKNOWN, ESTIMATE_ONLY];
  const { q, logs } = stubQueue(124);
  const picked = await pool(q, show);
  assert.ok(picked);
  assert.deepEqual(offered[0].map((c) => c.id), ['in-window']);
  assert.ok(logs.some((l) => /Hot Mix "Future Frequencies": tempo window 117-131 BPM around 124/.test(l)), logs.join('\n'));
});

test('pool: with nothing inside the window it never starves, it takes the nearest tempo', async () => {
  const show = await onAir(MIX);
  measure('very-far', { stored: 170, grid: 170 });
  measure('nearest', { stored: 140, grid: 140 });
  random = [song('very-far', 170), song('nearest', 140), UNKNOWN, ESTIMATE_ONLY];
  const { q, logs } = stubQueue(124);
  const picked = await pool(q, show);
  assert.ok(picked);
  // 140 is the nearest (13 %); 170 reads as 85, 31 % away, past one step
  // beyond it, so only the nearest reaches the model.
  assert.deepEqual(offered[0].map((c) => c.id), ['nearest']);
  assert.ok(logs.some((l) => /nothing inside .* taking the nearest tempos/.test(l)), logs.join('\n'));
});

// ─── A show with a curve: the set sits at its target ────────────────────────

// The reproduction: a Hot Mix show with a curve opens after a show that ended
// at 96 BPM. Its picks must sit on the curve's 122, not crawl up from 96, and a
// track must pass on the tempo the seam planner trusts, never on the quick
// head estimate nor on a grid the policy holds.
const CURVED = { hotMix: { enabled: true, maxStepPct: 3, curve: [{ at: 0, bpm: 122 }, { at: 50, bpm: 124 }, { at: 75, bpm: 123 }, { at: 90, bpm: 122 }] } };
// Stored 99.4 by the head estimate, 125 on a steady grid under the coverage
// gate: a metrical disagreement, so neither tempo is trusted and the track is out.
const GRID_HELD = song('grid-held', 99.38);
// Stored 123.05 by the head estimate, 124 on a steady grid under the same
// coverage: a refinement of the head's tempo, so the grid is trusted and 124 is
// the tempo Hot Mix reads.
const REFINED = song('refined', 123.05);
// Stored 123.05 by the head estimate, never gridded.
const NO_GRID = song('no-grid', 123.05);
// Stored 99.4, its grid 125 but steady on only 40 % of the track.
const UNSTEADY = song('unsteady', 99.38);
// Within one step of the predecessor, far from the curve.
const NEAR_PREDECESSOR = song('near-predecessor', 98);
seeds.push(() => {
  measure('grid-held', { stored: 99.38, grid: 125, noisyFrom: 0.7 });
  measure('refined', { stored: 123.05, grid: 124, noisyFrom: 0.7 });
  measure('no-grid', { stored: 123.05 });
  measure('unsteady', { stored: 99.38, grid: 125, steady: 0.4 });
  measure('near-predecessor', { stored: 98, grid: 98 });
  measure('beyond-curve', { stored: 131, grid: 131 });
});

test('the picks and the seams read one tempo: the side the planner reads', () => {
  for (const id of ['in-window', 'half-time', 'far', 'estimate-only', 'grid-held', 'refined', 'no-grid', 'unsteady', 'near-predecessor', 'beyond-curve']) {
    const head = library.get(id)?.bpm ?? null;
    assert.equal(library.mixTempoFor({ id }), mixTempoOf(hotMixGridFor(id, head)), id);
  }
  assert.equal(library.mixTempoFor({ id: 'refined' }), 124);
  assert.equal(library.mixTempoFor({ id: 'grid-held' }), null);
  assert.equal(library.mixTempoFor({ id: 'no-grid' }), null);
  assert.equal(library.mixTempoFor({ id: 'unsteady' }), null);
});

test('curve: the agent\'s window is the step around the curve\'s tempo, whatever the previous show ended on', async () => {
  await onAir(CURVED);
  random = [GRID_HELD, REFINED, NO_GRID, UNSTEADY, NEAR_PREDECESSOR, UNKNOWN];
  const { q } = stubQueue(96);
  const { scope } = await livePickerScope(q);
  const w = scope.tempoWindow!;
  assert.equal(w.anchoredOn, 'curve');
  assert.equal(Math.round(w.anchorBpm), 122);
  assert.equal(w.targetBpm, w.anchorBpm);
  assert.equal(w.maxStepPct, 3);
  const { tools, seen } = buildPickerTools(scope) as any;
  await tools.randomSongs.execute({}, {});
  // The grid held on a metrical disagreement (125 against a stored 99.4) is
  // out: only the trusted grid's track is in, at the grid's own tempo.
  assert.deepEqual([...seen.keys()], ['refined']);
  assert.equal(seen.get('refined').bpm, 124);
});

test('curve: the pool offers the same window and shows the model the resolved tempos', async () => {
  const show = await onAir(CURVED);
  random = [GRID_HELD, REFINED, NO_GRID, UNSTEADY, NEAR_PREDECESSOR, UNKNOWN];
  const { q, logs } = stubQueue(96);
  assert.ok(await pool(q, show));
  assert.deepEqual(offered[0].map((c: any) => [c.id, c.bpm]), [['refined', 124]]);
  assert.ok(logs.some((l) => /tempo window 118-126 BPM around 122 \(±3%, the curve's tempo\)/.test(l)), logs.join('\n'));
});

test('curve: with nothing inside, the pool keeps the known tempos nearest the target', async () => {
  const show = await onAir(CURVED);
  // 98 sits a step from the predecessor (96) but 20 % from the curve; 131 is 7 %
  // from it; the stored-only, unsteady and held tracks have no tempo Hot Mix
  // trusts (the held grid's 125 would sit inside the window).
  random = [NEAR_PREDECESSOR, GRID_HELD, song('beyond-curve', 131), NO_GRID, UNSTEADY];
  const { q, logs } = stubQueue(96);
  await pool(q, show);
  assert.deepEqual(offered[0].map((c: any) => [c.id, c.bpm]), [['beyond-curve', 131]]);
  assert.ok(logs.some((l) => /nothing inside 118-126 BPM around 122 .* taking the nearest tempos/.test(l)), logs.join('\n'));
});

test('curve: with no known tempo at all the pool still plays, and shows the model no tempo', async () => {
  const show = await onAir(CURVED);
  random = [GRID_HELD, NO_GRID, UNSTEADY];
  const { q } = stubQueue(96);
  const picked = await pool(q, show);
  assert.ok(picked);
  assert.deepEqual(offered[0].map((c: any) => c.id).sort(), ['grid-held', 'no-grid', 'unsteady']);
  assert.ok(offered[0].every((c: any) => c.bpm === undefined), JSON.stringify(offered[0]));
});

test('a show without Hot Mix is untouched: every track offered, each with its stored tempo', async () => {
  const show = await onAir({});
  random = [GRID_HELD, NO_GRID, UNSTEADY, UNKNOWN];
  const { q } = stubQueue(96);
  await pool(q, show);
  const bpm = Object.fromEntries(offered[0].map((c: any) => [c.id, c.bpm]));
  assert.deepEqual(bpm, { 'grid-held': 99.38, 'no-grid': 123.05, 'unsteady': 99.38, unknown: undefined });
});

test('the predecessor the model reads carries the resolved tempo in a Hot Mix pick, the stored one otherwise', () => {
  const anchor = { id: 'refined', title: 'R', artist: 'A', bpm: 123.05 };
  assert.equal(predecessorContext(anchor, { hotMix: true })?.bpm, 124);
  // A grid held on a metrical disagreement: no tempo shown in a Hot Mix pick,
  // the stored one otherwise.
  const held = { id: 'grid-held', title: 'G', artist: 'A', bpm: 99.38 };
  assert.equal(predecessorContext(held, { hotMix: true })?.bpm, undefined);
  assert.equal(predecessorContext(held)?.bpm, 99.38);
  // No tempo Hot Mix trusts: none shown (the key still is).
  const stored = predecessorContext({ id: 'no-grid', title: 'N', artist: 'A', bpm: 123.05 }, { hotMix: true });
  assert.equal(stored?.bpm, undefined);
  assert.equal(stored?.key, '8A');
});

test('the show editor counts what Hot Mix can judge, and what reaches the curve', async () => {
  clearHotMixTempoMemo();
  const { tempos } = await hotMixTempoCensus();
  assert.equal(tempos.get('refined'), 124);
  assert.equal(tempos.has('grid-held'), false);
  const rows = ['grid-held', 'refined', 'no-grid', 'unsteady', 'near-predecessor', 'beyond-curve'].map((id) => ({ id }));
  assert.equal(hotMixTempoNote(CURVED, rows, tempos),
    'Hot Mix judges tempo on the whole-track beat grid only: 3 of 6 library tracks have a tempo it trusts, and the rest are left out of its picks. 1 of them sit within ±3% of the curve (122-124 BPM).');
  assert.match(hotMixTempoNote(MIX, rows, tempos)!, /3 of 6 library tracks have a tempo it trusts, and the rest are left out of its picks\.$/);
  assert.match(hotMixTempoNote(MIX, rows, null)!, /whole-track beat grids, which are off/);
  assert.equal(hotMixTempoNote({}, rows, tempos), null);
});

// ─── A steer ────────────────────────────────────────────────────────────────

test('a playlist steer is the operator\'s own choice: the window stands aside', async () => {
  const show = await onAir(MIX);
  assert.ok(hotMixOf(show));
  assert.equal(hotMixOf(steeredShow(show, { playlistId: 'pl' } as never)), null);
  // A prompt-only steer changes no field, Hot Mix included.
  assert.ok(hotMixOf(steeredShow(show, { prompt: 'warmer' } as never)));
});

// ─── Requests ───────────────────────────────────────────────────────────────

const ask = () => realFetch(`${base}/request`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Some Song by Some Act', name: 'Listener' }),
});
const MIXED_LIVE = 'Future Frequencies is mixed live, track into track, so requests are closed until the set ends.';

test('requests: a Hot Mix show refuses them by default, naming the show', async () => {
  await onAir(MIX);
  const res = await ask();
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as any).message, MIXED_LIVE);
});

test('requests: the toggle opens them, and a show without Hot Mix is untouched', async () => {
  for (const show of [{ hotMix: { enabled: true, closeRequests: false } }, {}]) {
    await onAir(show);
    const res = await ask();
    // Past this gate the route goes on to its own checks; whatever it answers,
    // it is not the Hot Mix refusal.
    const body: any = await res.json().catch(() => ({}));
    assert.doesNotMatch(String(body.message ?? ''), /mixed live/);
  }
});

const stateRequests = async () => ((await (await realFetch(`${base}/state`)).json()) as any).requests;

test('/state publishes the closure before anyone sends, with the same line the route refuses with', async () => {
  await onAir(MIX);
  assert.deepEqual(await stateRequests(), { open: false, reason: 'show', message: MIXED_LIVE });
  await onAir({ hotMix: { enabled: true, closeRequests: false } });
  assert.deepEqual(await stateRequests(), { open: true });
  await onAir({});
  assert.deepEqual(await stateRequests(), { open: true });
});

test('requestsClosure: show.closeRequests and the Hot Mix rule, either one closes', () => {
  const on = (show: Record<string, unknown>) => requestsClosure({ disabledByEnv: false, stationEnabled: true, show: { name: 'Late Mix', ...show } });
  assert.deepEqual(on({ closeRequests: true, hotMix: { enabled: true, closeRequests: false } }), {
    open: false, reason: 'show', message: 'Requests are closed during Late Mix. They reopen when the show ends.',
  });
  assert.match((on({ closeRequests: true, hotMix: { enabled: true } }) as any).message, /^Late Mix is mixed live/);
  assert.match((on({ closeRequests: false, hotMix: { enabled: true } }) as any).message, /^Late Mix is mixed live/);
  assert.deepEqual(on({ closeRequests: false, hotMix: { enabled: true, closeRequests: false } }), { open: true });
  assert.deepEqual(on({ hotMix: { enabled: false, closeRequests: true } }), { open: true });
  assert.match((requestsClosure({ disabledByEnv: false, stationEnabled: true, show: { hotMix: { enabled: true } } }) as any).message, /^This show is mixed live/);
  assert.equal((requestsClosure({ disabledByEnv: false, stationEnabled: false, show: { hotMix: { enabled: true } } }) as any).reason, 'station');
});

test('a listener request already queued is dropped at the drain when it would air inside a Hot Mix show', async () => {
  await onAir(MIX);
  const item: any = { track: { id: 'x' }, requestedBy: 'Listener', source: 'request', sent: false };
  // The drain's own rule (queue.closedShowHolding) reads the same decision.
  assert.equal(queue.closedShowHolding({ ...item, selectionShowAt: Date.now() }, true)?.name, 'Future Frequencies');
  await onAir({ hotMix: { enabled: true, closeRequests: false } });
  assert.equal(queue.closedShowHolding({ ...item, selectionShowAt: Date.now() }, true), null);
  // An operator push is never a listener request.
  await onAir(MIX);
  assert.equal(queue.closedShowHolding({ ...item, operator: true, selectionShowAt: Date.now() }, true), null);
});

// ─── The saved show ─────────────────────────────────────────────────────────

test('the block survives a cold load, and reaches the resolved show the pick paths read', async () => {
  await onAir({ hotMix: { enabled: true, maxStepPct: 4, curve: [{ at: 100, bpm: 130 }, { at: 0, bpm: 120 }], closeRequests: false } });
  setCache(null);
  await settings.load();
  const stored = settings.get().shows.find((s: any) => s.id === 's_mix');
  assert.deepEqual(stored.hotMix, {
    enabled: true, maxStepPct: 4, curve: [{ at: 0, bpm: 120 }, { at: 100, bpm: 130 }], closeRequests: false,
    phraseBars: 16, phraseMix: true, preferPhraseReady: true,
  });
  assert.deepEqual(settings.resolveActiveShow()?.hotMix, stored.hotMix);
});
