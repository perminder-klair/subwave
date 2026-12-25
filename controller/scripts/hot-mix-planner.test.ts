// The DJ Hot Mix planner end to end, on the queue: a show's `hotMix` switch,
// the mixer file it drives (liquidsoap_hotmix.txt), the mixer probes, the
// fitted whole-track grids it reads, the stamps it arms and what the handoff
// annotation writes. The pure planner is pinned by hot-mix-seam.test.ts, the
// forecast by hot-mix-airtime.test.ts.
//
// The station here is a multi-station install (stations/active.json points at
// `second`), so every state file must land in stations/second/, never in the
// root the other stations share.
//
// Run: `npm test -- hot-mix-planner`.
import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { barsOf, storeBarsOf } from './test-utils/hot-mix-track.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-planner-'));
mkdirSync(join(root, 'stations', 'second'), { recursive: true });
writeFileSync(join(root, 'stations', 'active.json'), JSON.stringify({ activeId: 'second' }));
process.env.STATE_DIR = root;
const stationDir = join(root, 'stations', 'second');

const { STATE_DIR } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const db = await import('../src/music/library-db.js');
const { queue } = await import('../src/broadcast/queue.js');
const { hotMixAnnotation } = await import('../src/broadcast/queue/pure.js');
const { getAnnotatedUri } = await import('../src/music/subsonic.js');
const { incomingStamps } = await import('../src/music/hot-mix-seam.js');
const liq = await import('../src/settings/liquidsoap.js');
const { normalizeShows } = await import('../src/settings/normalize.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });

after(async () => {
  db.close();
  await removeTempDir(root);
});

const HOTMIX_FILE = join(stationDir, 'liquidsoap_hotmix.txt');

// A whole-track grid as the analyzer stores it: a beat every period from
// `anchorMs`, a downbeat every fourth (or, `halfBar`, on beat 1 and beat 3 of
// alternate bars, which the fit folds into two-beat bars: a bar line it
// cannot place).
function storedGrid(bpm: number, anchorMs: number, { durationMs = 300_000, halfBar = false, beats = Infinity } = {}) {
  const period = 60_000 / bpm;
  const beatsMs: number[] = [];
  for (let k = 0; anchorMs + k * period <= durationMs - 1 && k < beats; k++) beatsMs.push(Math.round(anchorMs + k * period));
  const downbeatsMs = beatsMs.filter((_, k) => (halfBar ? k % 4 === (Math.floor(k / 4) % 2 ? 2 : 0) : k % 4 === 0));
  return {
    status: beatsMs.length >= 4 && downbeatsMs.length >= 2 ? 'ready' : 'sparse',
    version: 1, backend: 'beat-this-onnx', model: 'small0',
    modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
    preprocessingVersion: 1, durationMs, source: { sha256: 'd'.repeat(64), bytes: 123, complete: true },
    beatsMs, downbeatsMs,
  };
}

let revision = 0;
function track(id: string, bpm: number, anchorMs: number, opts: Parameters<typeof storedGrid>[2] = {}) {
  db.upsertTrackMeta(id, { title: id, artist: 'A', album: id, duration: 300, fileSize: 123 } as never);
  db.requireDb().prepare('INSERT OR REPLACE INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)')
    .run(id, `r${++revision}`, JSON.stringify(storedGrid(bpm, anchorMs, opts)));
  return { id, title: id, artist: 'A', album: id, duration: 300 };
}
const A = track('out-120', 120, 500);
const B = track('in-121', 121, 200);
const FAR = track('far-131', 131, 200);
const HALF = track('half-121', 121, 200, { halfBar: true });
const NOGRID = { id: 'nogrid', title: 'nogrid', artist: 'A', album: 'n', duration: 300 };
db.upsertTrackMeta(NOGRID.id, { title: NOGRID.title, artist: 'A', album: 'n', duration: 300, fileSize: 123 } as never);

async function showsWith(hotMix: Record<string, unknown> | undefined) {
  await settings.load();
  const personaId = settings.get().personas[0].id;
  const week: Record<number, (string | null)[]> = {};
  for (let d = 0; d < 7; d++) week[d] = Array(24).fill('mix');
  return settings.update({
    shows: [{ id: 'mix', name: 'Late Mix', topic: 'techno', personaId, ...(hotMix ? { hotMix } : {}) }],
    schedule: week,
    audio: { wholeTrackBeatGrids: true },
  });
}

type Item = Parameters<typeof queue.planHotMixSeam>[0];
const pairOf = (a: object, b: object) => {
  const item = { track: { ...a } } as never as Item;
  const successor = { track: { ...b } } as never as Item;
  queue.current = null;
  queue.upcoming = [item, successor];
  return { item, successor };
};
const plan = (item: Item, successor: Item, boundaryCueSec: number | null = null) =>
  queue.planHotMixSeam(item, successor, { trim: { cueInSec: null, cueOutSec: null }, endSecs: [300], boundaryCueSec });
const booth = () => queue.djLog.map((l) => l.message).join('\n');

beforeEach(() => {
  queue._hotMixStretchBuilt = async () => true;
  queue._hotMixSafeBuilt = async () => true;
  queue._hotMixPotsBuilt = async () => false;
  queue._hotMixSource = () => null;
  queue.djLog.length = 0;
});

// ── The switch and the mixer file (liquidsoap_hotmix.txt) ────────────────────

test('a station with no Hot Mix show writes no mixer file, and its shows keep no hotMix key', async () => {
  assert.equal(STATE_DIR, stationDir, 'the active station resolves to its own directory');
  const saved = await showsWith(undefined);
  assert.equal(saved.requiresRestart, false);
  assert.equal(existsSync(HOTMIX_FILE), false, 'absent reads as off in radio.liq: nothing written');
  assert.equal(existsSync(join(root, 'liquidsoap_hotmix.txt')), false);
  const schedule = JSON.parse(readFileSync(join(stationDir, 'schedule.json'), 'utf8'));
  assert.equal('hotMix' in schedule.shows[0], false, 'an untouched show gains no key');
  assert.equal(await liq.reconcileHotMixFile(settings.get()), false, 'boot finds nothing to change');
  assert.equal(existsSync(HOTMIX_FILE), false);
  // Through the load path too (a boot, then any other save): still no key.
  assert.deepEqual(normalizeShows(schedule.shows, [settings.get().personas[0].id])[0].hotMix, undefined);
  await settings.load();
  await settings.update({ jingleRatio: settings.get().jingleRatio === 3 ? 4 : 3 });
  const after = JSON.parse(readFileSync(join(stationDir, 'schedule.json'), 'utf8'));
  assert.equal('hotMix' in after.shows[0], false, 'a load and a save add no key');
  assert.equal(existsSync(HOTMIX_FILE), false);
});

test('turning Hot Mix on writes "true" in the ACTIVE station dir and asks for a mixer restart, never twice', async () => {
  const on = await showsWith({ enabled: true });
  assert.equal(on.requiresRestart, true, 'the stretch is built only at the mixer start');
  assert.equal(liq.LIQ_HOTMIX_PATH, HOTMIX_FILE);
  assert.equal(readFileSync(HOTMIX_FILE, 'utf8'), 'true');
  assert.equal(existsSync(join(root, 'liquidsoap_hotmix.txt')), false, 'never in the shared root');
  assert.deepEqual(settings.get().shows[0].hotMix, {
    enabled: true, maxStepPct: 3, curve: [], closeRequests: true, phraseBars: 16, phraseMix: true, preferPhraseReady: true,
  }, 'the whole feature, at a 3 % step');
  const again = await showsWith({ enabled: true, maxStepPct: 4 });
  assert.equal(again.requiresRestart, false, 'a step change needs no restart');
  const off = await showsWith({ enabled: false, maxStepPct: 4 });
  assert.equal(off.requiresRestart, true);
  assert.equal(readFileSync(HOTMIX_FILE, 'utf8'), 'false', 'off is written over a file that said on');
});

test('boot reconciles a file the saved shows disagree with, and says so', async () => {
  await showsWith({ enabled: true });
  writeFileSync(HOTMIX_FILE, 'false');
  const { rewroteHotMix } = await settings.ensureLiquidsoapSettingsFile();
  assert.equal(rewroteHotMix, true);
  assert.equal(readFileSync(HOTMIX_FILE, 'utf8'), 'true');
  assert.equal((await settings.ensureLiquidsoapSettingsFile()).rewroteHotMix, false);
});

test('a malformed block loads as off; a bad step is refused on save and repaired on load', async () => {
  await assert.rejects(showsWith({ enabled: true, maxStepPct: 40 }), /step must be between 1 and 20/);
  const repaired = normalizeShows([{ id: 'x', name: 'X', topic: '', personaId: settings.get().personas[0].id,
    hotMix: { enabled: 'yes', maxStepPct: 99 } }], [settings.get().personas[0].id]);
  assert.deepEqual(repaired[0].hotMix, { enabled: false, maxStepPct: 3, curve: [], closeRequests: true, phraseBars: 16, phraseMix: true, preferPhraseReady: true });
});

// ── The planner at the pair drain ─────────────────────────────────────────────

test('a show without Hot Mix: no stamp, no booth line', async () => {
  await showsWith(undefined);
  const { item, successor } = pairOf(A, B);
  await plan(item, successor);
  assert.equal(item.mixOut, undefined);
  assert.equal(item.safeOut, undefined);
  assert.equal(successor.mixIn, undefined);
  assert.equal(item.crossSecBeforeSeam, undefined, 'no new key on a plain station');
  assert.equal(queue.djLog.length, 0);
});

test('a mixer that did not build the stretch or the safe transition: no plan at all, the plain crossfade', async () => {
  await showsWith({ enabled: true });
  for (const [stretch, safe] of [[false, true], [true, false], [false, false]]) {
    queue._hotMixStretchBuilt = async () => stretch;
    queue._hotMixSafeBuilt = async () => safe;
    const { item, successor } = pairOf(A, B);
    await plan(item, successor);
    assert.equal(item.mixOut, undefined, `stretch ${stretch}, safe ${safe}`);
    assert.equal(item.safeOut, undefined);
    assert.equal(successor.mixIn, undefined);
    assert.equal(successor.safeIn, undefined);
    assert.equal(item.track.crossSec, undefined, 'the cross stamp untouched');
  }
  assert.match(booth(), /plain crossfade .*the mixer has not built the tempo stretch/);
  assert.match(booth(), /plain crossfade .*the mixer has not built the safe transition/);
});

test('trusted grids within the step: a beat-matched seam, armed with its safe fallback, on the annotation too', async () => {
  await showsWith({ enabled: true, phraseBars: 8 });
  const { item, successor } = pairOf(A, B);
  await plan(item, successor);
  assert.ok(item.mixOut && successor.mixIn, booth());
  assert.equal(successor.mixIn.id, item.mixOut.id);
  // Eight bars of A at 120 BPM.
  assert.equal(item.mixOut.leadSec, 16);
  assert.ok(Math.abs(successor.mixIn.tempo - 120 / 121) < 1e-5);
  assert.equal(item.track.crossSec, 16);
  // Every planned outgoing carries the late partner's safe transition.
  assert.deepEqual(item.mixOut.safeFallback, { barSec: 2, leadSec: 2 });
  assert.match(booth(), /safe fallback armed for a late partner: bar 2s, incoming 2s before the cut/);
  const stamps = hotMixAnnotation(item, incomingStamps(null, null, null), null);
  assert.equal(stamps.safeOut, item.mixOut.safeFallback);
  const local = { localPath: '/music/x.flac' };
  const out = getAnnotatedUri(item.track, { ...stamps, ...local, cueOutSec: item.mixOut.outCueSec });
  assert.match(out, new RegExp(`liq_mix_out="${item.mixOut.id}"`));
  assert.match(out, /liq_mix_lead="16\.0000"/);
  assert.match(out, /liq_safe_out="2\.0000",liq_safe_lead="2\.0000"/);
  const inn = getAnnotatedUri(successor.track, { ...local, mixIn: successor.mixIn, cueInSec: successor.mixIn.inCueSec });
  assert.match(inn, new RegExp(`liq_mix_in="${item.mixOut.id}"`));
});

test('the booth line and the booth.mix event report the drift as incoming minus outgoing (B - A)', async () => {
  await showsWith({ enabled: true });
  queue._hotMixSource = (t) => `/music/${t.id}.flac`;
  // A's percussion on its grid, B's 12 ms after its own: B lands late.
  queue._measureBeatOffset = async (src: string, beats: readonly number[]) => ({
    offset: { offsetSec: src.includes('in-121') ? 0.012 : 0, share: 0.9, beats: beats.length }, reason: 'ok',
  });
  const { item, successor } = pairOf(A, B);
  await plan(item, successor);
  assert.ok(item.mixOut && successor.mixIn, booth());
  assert.match(booth(), /drift \+12 ms \(B - A\) on the grids, cue-in moved/);
  // A late B starts later in its file (by drift × its tempo), so it plays sooner.
  const r = successor.mixIn.tempo;
  assert.ok(Math.abs(successor.mixIn.inCueSec - (0.2 + 0.012 * r)) < 1e-4, `${successor.mixIn.inCueSec}`);
  await new Promise((res) => setTimeout(res, 50));
  const day = new Date().toISOString().slice(0, 10);
  const events = readFileSync(join(stationDir, 'logs', `events-${day}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const seam = events.filter((e) => e.type === 'booth.mix' && e.seam === 'beat').at(-1);
  assert.equal(seam?.driftMs, 12);
  assert.equal(seam?.outId, A.id);
  assert.equal(seam?.inId, B.id);
});

test('anything the fitted grids do not trust, or a gap past twice the step, takes the safe transition, never a beat mix', async () => {
  await showsWith({ enabled: true });
  for (const [b, why] of [
    [HALF, /incoming track: bar line not trusted/],
    [NOGRID, /incoming track: no beat grid measured/],
    [FAR, /past twice the 3 % sync limit/],
  ] as const) {
    queue.djLog.length = 0;
    const { item, successor } = pairOf(A, b);
    await plan(item, successor);
    assert.equal(item.mixOut, undefined, booth());
    assert.equal(successor.mixIn, undefined);
    assert.ok(item.safeOut, booth());
    assert.equal(item.track.crossSec! > item.safeOut.leadSec, true, 'the cross stamp is the buffer, two bars more');
    assert.match(booth(), new RegExp(`safe transition .*${why.source}`));
  }
  // The same pair with the whole-track grid switch off: no grid is read.
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  const { item, successor } = pairOf(A, B);
  await plan(item, successor);
  assert.equal(item.mixOut, undefined);
  assert.ok(item.safeOut);
  assert.match(booth(), /whole-track beat grids are off/);
});

test('the phrase mix places the seam on both tracks\' measured kicks, and says why when it searches instead', async () => {
  await showsWith({ enabled: true });
  // Bars of 2 s: A's full section on bars 20-100; B's first hard kick on bar 33.
  const a = track('phrase-120', 120, 500);
  const b = track('phrase-121', 121, 200);
  await storeBarsOf(a.id, 120, barsOf(120, 149, 20, 100, 500));
  queue._hotMixPotsBuilt = async () => true;
  const run = async (hotMix: Record<string, unknown> = {}) => {
    await showsWith({ enabled: true, ...hotMix });
    queue.djLog.length = 0;
    const { item, successor } = pairOf(a, b);
    await plan(item, successor);
    assert.ok(item.mixOut && successor.mixIn, booth());
    return { out: item.mixOut, inn: successor.mixIn, cross: item.track.crossSec };
  };
  // One side unmeasured: searched for, over the show's 16 bars, near A's end.
  const searched = await run();
  assert.match(booth(), /phrase mix not used for .*\(incoming track: bar structure not measured\): searching for the seam instead/);
  assert.equal(searched.out.leadSec, 32);
  assert.equal(searched.out.outCueSec, 298.5);
  assert.equal(searched.inn.inCueSec, 0.2);

  await storeBarsOf(b.id, 121, barsOf(121, 148, 33, 140, 200));
  const placed = await run();
  assert.match(booth(), /phrase mix: out after bar 100 \(last hard kick\) \+16 bars, in at bar 17, first hard kick bar 33 at \+32s/);
  assert.equal(placed.out.outCueSec, 232.5, 'cut 16 bars after bar 100');
  assert.ok(Math.abs(placed.inn.inCueSec - (0.2 + 16 * 4 * 60 / 121)) < 1e-3, `${placed.inn.inCueSec}`);
  assert.equal(placed.cross, 32);
  // B's bass swaps in on its first hard kick, where A is cut, after A's was tamed for 8 bars.
  assert.equal(placed.inn.punchSec, 32);
  assert.equal(placed.out.bassBuild?.buildSec, 16);
  assert.deepEqual(placed.out.safeFallback, { barSec: 2, leadSec: 2 }, 'the late partner\'s fallback is measured to this cut');
  // The show's length, up to what the intro holds.
  assert.equal((await run({ phraseBars: 32 })).out.leadSec, 64);
  assert.equal((await run({ phraseBars: 8 })).out.outCueSec, 216.5);

  await storeBarsOf(b.id, 121, barsOf(121, 148, 9, 140, 200));
  const short = await run();
  assert.equal(short.out.leadSec, 16, 'an 8-bar intro takes 8 bars, so its kick still lands on the cut');
  assert.equal(short.inn.punchSec, 16);
  await storeBarsOf(b.id, 121, barsOf(121, 148, 33, 140, 200));

  // Switched off, nothing is said; without the bass pots, the seam is searched for.
  assert.equal((await run({ phraseMix: false })).out.outCueSec, 298.5);
  assert.doesNotMatch(booth(), /phrase mix/);
  queue._hotMixPotsBuilt = async () => false;
  assert.equal((await run()).out.outCueSec, 298.5);
  assert.match(booth(), /phrase mix not used for .*the mixer has not built the bass pots/);
  // Bars measured on a grid measured again since are not read.
  queue._hotMixPotsBuilt = async () => true;
  track('phrase-121', 121, 200);
  assert.equal((await run()).out.outCueSec, 298.5);
});

test('where the live check refuses, the phase stored with both tracks\' bars moves the cue-in; a clear live check stands', async () => {
  await showsWith({ enabled: true });
  const a = track('perc-120', 120, 500);
  const b = track('perc-121', 121, 200);
  await storeBarsOf(a.id, 120, barsOf(120, 149, 20, 100, 500));
  await storeBarsOf(b.id, 121, barsOf(121, 148, 33, 140, 200));
  const win = (offsetMs: number) => ({ fromSec: 0, toSec: 300, offsetMs, spreadMs: 1, kept: 4, subs: 4 });
  const phaseOn = (id: string, p: object) => assert.equal(
    db.writePercussionPhase(id, db.barStructureRow(id)!.stamp, JSON.stringify({ v: 1, entry: null, open: null, exit: null, ...p })), true);
  queue._hotMixPotsBuilt = async () => true;
  const saved = { source: queue._hotMixSource, offset: queue._measureBeatOffset, needed: queue.remainingUntilItemNeeded };
  queue._hotMixSource = (t) => t.id ?? null;
  queue.remainingUntilItemNeeded = () => 600;
  // A clear at 0, B clear at +4 ms or too smeared to trust.
  let share = 0.1;
  queue._measureBeatOffset = async (src: string) => ({ offset: { offsetSec: src === b.id ? 0.004 : 0, share: src === b.id ? share : 0.9, beats: 64 }, reason: 'ok' });
  const run = async () => {
    queue.djLog.length = 0;
    const { item, successor } = pairOf(a, b);
    await plan(item, successor);
    assert.ok(item.mixOut && successor.mixIn, booth());
    return successor.mixIn;
  };
  try {
    const grid = await run();
    assert.match(booth(), /beat phase unknown \(no clear on-beat percussion in the incoming track\): grid on grid/);
    phaseOn(a.id, { exit: win(-10) });
    phaseOn(b.id, { entry: win(11) });
    const moved = await run();
    assert.match(booth(), /drift \+21 ms \(B - A\) on the stored phases \(exit → entry\), cue-in moved/);
    const shift = moved.inCueSec - grid.inCueSec;
    assert.ok(Math.abs(shift - 0.021) < 0.001, `cue-in moved ${shift}`);
    assert.ok(Math.abs(grid.punchSec! - moved.punchSec! - 0.021) < 0.001, 'the bass swap follows the kick');
    phaseOn(b.id, { entry: win(-8) });
    assert.equal((await run()).inCueSec, grid.inCueSec, 'under the noise floor');
    assert.match(booth(), /drift \+2 ms .*under 5 ms: grid on grid/);
    phaseOn(b.id, { entry: win(40) });
    assert.equal((await run()).inCueSec, grid.inCueSec);
    assert.match(booth(), /grid on grid; stored drift 50 ms, past the 45 ms cap/);
    share = 0.9;
    assert.ok(Math.abs((await run()).inCueSec - grid.inCueSec - 0.004) < 0.001);
    assert.match(booth(), /drift \+4 ms \(B - A\) on the grids/);
  } finally {
    Object.assign(queue, { _hotMixSource: saved.source, _measureBeatOffset: saved.offset, remainingUntilItemNeeded: saved.needed });
  }
});

test('a held bar line still times the safe transition: cut and entry on the fitted line, never a beat mix', async () => {
  await showsWith({ enabled: true });
  const held = JSON.parse(readFileSync(new URL('./fixtures/held-bar-grids.json', import.meta.url), 'utf8')) as Record<string, { headBpm: number; durationMs: number; encoding: number; blob: string }>;
  const real = (name: string) => {
    const g = held[name];
    const duration = g.durationMs / 1000;
    db.upsertTrackMeta(name, { title: name, artist: 'A', album: name, duration, fileSize: 123 } as never);
    db.upsertTrackAnalysis(name, { bpm: g.headBpm, musicalKey: '8A', loudnessLufs: -9, source: 'full' } as never);
    db.requireDb().prepare(`INSERT OR REPLACE INTO whole_track_beat_grids (track_id, revision, grid_json, grid_blob, encoding_version) VALUES (?, ?, '{}', ?, ?)`)
      .run(name, `r${++revision}`, Buffer.from(g.blob, 'base64'), g.encoding);
    return { id: name, title: name, artist: 'A', album: name, duration, bpm: g.headBpm };
  };
  // [outgoing, a line of its last fitted segment, one bar], seconds.
  for (const [name, line, bar] of [['held127', 1.904, 4 * 0.472435], ['twoBeat122', 362.306, 4 * 0.491716]] as const) {
    const a = real(name);
    const { item, successor } = pairOf(a, real('held123'));
    await queue.planHotMixSeam(item, successor, { trim: { cueInSec: null, cueOutSec: null }, endSecs: [a.duration - 7.3], boundaryCueSec: null });
    assert.equal(item.mixOut, undefined, booth());
    assert.equal(successor.mixIn, undefined);
    assert.ok(item.safeOut, booth());
    assert.ok(Math.abs(item.safeOut.barSec - bar) < 1e-3, `${name}: a bar of four beats, ${item.safeOut.barSec}`);
    const bars = (item.safeOut.outCueSec - line) / bar;
    assert.ok(Math.abs(bars - Math.round(bars)) < 1e-3, `${name}: cut ${item.safeOut.outCueSec} is ${bars} bars from the fitted line`);
    assert.equal(successor.safeIn?.inCueSec, 2.898, 'the incoming enters 0.1 s before its fitted downbeat at 2.998');
    assert.match(booth(), /bar line not trusted .*\(from the grid\)/);
  }
  // A held TEMPO (past 200 BPM, possible double time) times nothing: the bar is the track's own.
  const fast = { ...track('fast-230', 230, 500), bpm: 115 };
  const { item, successor } = pairOf(fast, B);
  await plan(item, successor);
  assert.equal(item.safeOut?.barSec, Math.round((240 / 115) * 1e4) / 1e4);
  assert.equal(item.safeOut?.outCueSec, 300);
  assert.match(booth(), /tempo not trusted .*\(from the tempo\)/);
});

test('a show change at the seam keeps the plain show fade', async () => {
  await showsWith({ enabled: true });
  const { item, successor } = pairOf(A, B);
  await plan(item, successor, 250);
  assert.equal(item.mixOut, undefined);
  assert.equal(item.safeOut, undefined);
  assert.match(booth(), /plain crossfade .*the show changes at this seam/);
});
