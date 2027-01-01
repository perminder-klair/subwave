// A station with no DJ Hot Mix show is exactly what it was: on a library full
// of whole-track grids, with the grid switch on,
//   - a pick has no tempo window, answers collect() in the call itself, offers
//     tracks at any tempo, and neither it nor the coast reads a grid;
//   - the drain never plans a seam, never asks the mixer for a Hot Mix
//     capability, stamps no key and measures every clock to the end of the track;
//   - the DJ is asked for the same transition field and prompt as before.
// The same show with the block injected turns each one round, so none of these
// passes for want of a reader.
// Run: npm test -- hot-mix-off
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import Database from 'better-sqlite3';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { failingMusicServer } from './test-utils/http.js';

const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-off-'));
process.env.STATE_DIR = root;
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';

const { config } = await import('../src/config.js');
const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const { queue } = await import('../src/broadcast/queue.js');
const { livePickerScope, effectEventClause } = await import('../src/broadcast/dj-agent.js');
const { PICK_SCHEMA, PICK_SCHEMA_HOT_MIX, pickSchemaBase } = await import('../src/broadcast/dj-agent/schemas.js');
const { effectsGuidance } = await import('../src/llm/internal/prompts/picker.js');
const { buildPickerContext, pickerScope } = await import('../src/llm/internal/tools/picker/scope.js');
const { successorPickLeadSec } = await import('../src/broadcast/drain-policy.js');
const { clearHotMixFactsMemo } = await import('../src/music/hot-mix-grid.js');
const { updateWithHotMix } = await import('./test-utils/hot-mix-show.js');
const { storeSteadyTrack } = await import('./test-utils/hot-mix-track.js');

const q = queue as any;
q.persist = () => {};
q.persistNow = async () => {};
q.verifyPushResolved = async () => {};

await settings.load();
await settings.update({
  audio: { wholeTrackBeatGrids: true }, transitions: { pairDrain: true, stemMixes: false },
  personas: settings.get().personas.map((p: object) => ({ ...p, djMode: true })),
} as never);
await library.load();
const TEMPOS = [90, 110, 124, 125, 140, 170];
for (const bpm of TEMPOS) await storeSteadyTrack(`t${bpm}`, bpm);
const TRACKS = TEMPOS.map((bpm) => ({ id: `t${bpm}`, title: `t${bpm}`, artist: `Act ${bpm}`, duration: 300 }));

// Every statement prepared that names the grid table, but for the library's own
// background compaction of it, a walk by rowid.
const gridReads: string[] = [];
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (this: Database.Database, sql: string) {
  if (/whole_track_beat_grids|bar_structure/.test(sql) && !/t\.rowid > \?/.test(sql)) gridReads.push(sql);
  return prepare.call(this, sql);
} as never;

// The mixer's side of next.txt.
const sent: string[] = [];
const poll = setInterval(() => {
  if (!existsSync(config.liquidsoap.queueFile)) return;
  sent.push(readFileSync(config.liquidsoap.queueFile, 'utf8'));
  rmSync(config.liquidsoap.queueFile, { force: true });
}, 5);
after(async () => {
  Database.prototype.prepare = prepare;
  clearInterval(poll);
  queue.upcoming = [];
  queue.current = null;
  library.shutdown();
  await removeTempDir(root);
});
beforeEach(() => { gridReads.length = 0; sent.length = 0; clearHotMixFactsMemo(); });

async function onAir(hotMix?: object) {
  const now = Date.now();
  await updateWithHotMix({
    shows: [{ id: 's_mix', name: 'Night Mix', personaId: settings.get().personas[0].id, ...(hotMix ? { hotMix } : {}) }],
    scheduleOverride: { showId: 's_mix', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  });
}
const HOT = { enabled: true, maxStepPct: 3 };
const ids = (list: Array<{ id: string }>) => list.map((t) => t.id).sort();

async function pick() {
  queue.current = { track: TRACKS[2] } as never;
  queue.upcoming = [];
  const { scope } = await livePickerScope(queue, { pickAnchor: TRACKS[2] });
  const answer = buildPickerContext(pickerScope(scope)).collect(TRACKS, 8);
  return { scope, sync: !(answer instanceof Promise), rows: await answer };
}

test('a pick has no window, answers in the call, offers every tempo and reads no grid', async () => {
  await onAir();
  const off = await pick();
  assert.equal(off.scope.tempoWindow ?? null, null);
  assert.equal(off.scope.phraseReadyBars ?? null, null);
  assert.equal(off.sync, true, 'no turn of the event loop between the read and the answer');
  assert.deepEqual(ids(off.rows), ids(TRACKS.filter((t) => t.id !== 't124')), 'all but the track on air');
  assert.deepEqual(gridReads, []);

  await onAir(HOT);
  const on = await pick();
  assert.equal(on.sync, false);
  assert.deepEqual(ids(on.rows), ['t125']);
});

const row = (id: string) => ({
  qid: `q-${id}`, track: { ...TRACKS.find((t) => t.id === id)! }, requestedBy: null, sent: false,
  confirmedInLiquidsoap: false, queuedAt: new Date().toISOString(),
}) as any;

async function drain() {
  let asked = 0;
  const no = async () => { asked++; return false; };
  Object.assign(q, { _hotMixStretchBuilt: no, _hotMixSafeBuilt: no, _hotMixPotsBuilt: no });
  queue.current = { ...row('t124'), sent: true, startedAt: new Date(Date.now() - 200_000).toISOString() };
  queue.upcoming = [row('t124'), row('t125')];
  queue.senderBusy = false;
  const [item] = queue.upcoming;
  const clocks = [queue.remainingUntilItemNeeded(item), queue.remainingUntilItemAirs(item)] as number[];
  await queue.drainToLiquidsoap();
  await new Promise((r) => setTimeout(r, 30));
  return { item: item as unknown as Record<string, unknown>, asked, clocks };
}

test('the drain plans nothing, asks the mixer nothing and stamps nothing', async () => {
  await onAir();
  const off = await drain();
  assert.equal(off.asked, 0);
  assert.ok(Math.abs(off.clocks[0] - off.clocks[1]) < 0.05, 'the mixer needs it when the track ahead ends');
  for (const key of ['mixOut', 'mixIn', 'safeOut', 'safeIn', 'crossSecBeforeSeam', 'phraseReadyTier']) assert.equal(key in off.item, false, key);
  assert.equal(sent.length > 0, true, 'the track went to the mixer');
  assert.doesNotMatch(sent.join('\n'), /liq_mix_|liq_safe_/);

  await onAir(HOT);
  assert.ok((await drain()).asked > 0, 'the same pair on a Hot Mix show asks');
  assert.equal(successorPickLeadSec({ stemMixes: false, hotMix: false }), undefined, 'the ordinary pick window');
});

test('the DJ is asked for the same transition field and guidance', async () => {
  await onAir();
  assert.equal(pickSchemaBase(), PICK_SCHEMA);
  assert.match(effectsGuidance(), /TRANSITION EFFECTS/);
  assert.match(effectEventClause(), /"transition"/);

  await onAir(HOT);
  assert.equal(pickSchemaBase(), PICK_SCHEMA_HOT_MIX);
  assert.equal(effectsGuidance(), '');
  assert.equal(effectEventClause(), '');
});
