// A Hot Mix pick reads its candidates in slices (music/hot-mix-facts.ts), and
// the library count yields by elapsed time (hot-mix-grid.ts countHotMixTempos).
//
// Pinned here:
//   - other work runs between the slices, in a pick and in the count;
//   - the choice and its order are those of one synchronous read;
//   - a grid measured again while the pick reads is judged on its new tempo, and
//     one that still changes after three reads is reported to the caller;
//   - two tools reading at once never offer the same track.
// Run: npm test -- hot-mix-facts
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-hot-mix-facts-'));
process.env.STATE_DIR = state;
const { barsOf, storeBarsOf, storeSteadyTrack } = await import('./test-utils/hot-mix-track.js');
const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const { setPickProbe } = await import('../src/util/slice-yielder.js');
const { chooseOnHotMix } = await import('../src/music/hot-mix-facts.js');
const { clearHotMixTempoMemo, countHotMixTempos } = await import('../src/music/hot-mix-grid.js');
const { clearFittedGridMemo } = await import('../src/music/fitted-grid.js');
const { clearPhraseReadyCache, phraseReadyTierOf } = await import('../src/music/phrase-ready.js');
const { withinTempoWindow } = await import('../src/music/hot-mix-policy.js');
const { preferPhraseReady } = await import('../src/music/phrase-ready-policy.js');
const { buildPickerContext, pickerScope } = await import('../src/llm/internal/tools/picker/scope.js');

await settings.load();
await settings.update({ audio: { wholeTrackBeatGrids: true } } as never);
await library.load();
test.after(async () => {
  library.shutdown();
  await removeTempDir(state);
});

const WINDOW = { anchorBpm: 124, maxStepPct: 3, targetBpm: 124, anchoredOn: 'curve' as const };
const tempos = [118, 122, 123.5, 124, 125.5, 127, 131];
const TRACKS: Array<{ id: string; title: string; artist: string }> = [];
for (let i = 0; i < 120; i++) {
  const id = `t${String(i).padStart(3, '0')}`;
  const bpm = tempos[i % tempos.length];
  await storeSteadyTrack(id, bpm);
  if (i % 3 === 0) await storeBarsOf(id, bpm, barsOf(bpm, 120, i % 2 ? 33 : 5, 100));
  TRACKS.push({ id, title: id, artist: `Act ${id}` });
}
// Store another track's grid on this one, in one synchronous call.
let swaps = 0;
function takeGridOf(id: string, from: string) {
  db.requireDb().prepare(`UPDATE whole_track_beat_grids SET revision = ?, grid_json =
    (SELECT grid_json FROM whole_track_beat_grids WHERE track_id = ?) WHERE track_id = ?`).run(`swap-${++swaps}`, from, id);
}
const cold = () => { clearHotMixTempoMemo(); clearFittedGridMemo(); clearPhraseReadyCache(); };
const ids = (list: ReadonlyArray<{ id: string }>) => list.map((t) => t.id);
// How often other work got a turn while `f` ran.
async function turnsDuring(f: () => Promise<unknown>): Promise<number> {
  let on = true;
  let turns = 0;
  const other = (async () => { while (on) { await turn(); turns++; } })();
  await f();
  on = false;
  await other;
  return turns;
}
const scope = () => buildPickerContext(pickerScope({ tempoWindow: WINDOW, phraseReadyBars: 16 }));

test('a cold pick and a cold count let other work run', async () => {
  cold();
  const pick = await turnsDuring(() => scope().collect(TRACKS, 8, { order: 'source' }));
  assert.ok(pick >= 4, `${pick} turns`);
  cold();
  const count = await turnsDuring(() => countHotMixTempos());
  assert.ok(count >= 4, `${count} turns`);
});

test('a count asks whether the DJ is picking, a pick never does', async () => {
  let asked = 0;
  setPickProbe(() => { asked++; return false; });
  try {
    cold();
    await scope().collect(TRACKS, 8, { order: 'source' });
    assert.equal(asked, 0, 'a pick would slow itself');
    cold();
    await countHotMixTempos();
    assert.ok(asked >= 4, `${asked} asks`);
  } finally {
    setPickProbe(() => false);
  }
});

test('the choice and its order are those of one synchronous read', async () => {
  const expected = preferPhraseReady(withinTempoWindow(TRACKS, WINDOW, library.mixTempoFor), (t) => phraseReadyTierOf(t, 16));
  assert.ok(new Set(expected.map((t) => phraseReadyTierOf(t, 16))).size >= 2, 'more than one tier in play');
  cold();
  const got = await chooseOnHotMix(TRACKS, { tempo: true, bars: 16, within: WINDOW },
    (f) => preferPhraseReady(withinTempoWindow(TRACKS, WINDOW, f.tempoOf), f.tierOf), (l) => l, (l) => l);
  assert.deepEqual(ids(got), ids(expected));
  cold();
  assert.deepEqual(ids(await scope().collect(TRACKS, 12, { order: 'source' })), ids(expected).slice(0, 12));
});

test('the Stem Blend tempo lean never reorders a Hot Mix pick', async () => {
  const order = async (scope: object) => {
    const ctx = buildPickerContext(pickerScope({ tempoWindow: WINDOW, ...scope }));
    return (await ctx.collect(TRACKS, 200, { maxPerArtist: Infinity })).map((t: any) => Math.round(library.mixTempoFor(t)! * 10) / 10);
  };
  for (const t of TRACKS) db.upsertTrackAnalysis(t.id, { bpm: Math.round(library.mixTempoFor(t)!) } as never);
  const targetFirst = (list: number[]) => {
    const last = list.lastIndexOf(124);
    return list.slice(0, last).every((bpm) => bpm !== 122 && bpm !== 127);
  };
  for (let i = 0; i < 5; i++) assert.ok(targetFirst(await order({ tempoAnchorBpm: 122 })), 'the curve target leads');
});

test('a grid measured again while the pick reads is judged on its new tempo', async () => {
  const first = TRACKS[3];
  assert.equal(Math.round(library.mixTempoFor(first)!), 124);
  cold();
  // The first turn after the first slice, when the first tracks have been read.
  const change = turn().then(() => storeSteadyTrack(first.id, 140));
  const offered = await scope().collect(TRACKS, 60, { order: 'source' });
  await change;
  assert.equal(Math.round(library.mixTempoFor(first)!), 140);
  assert.ok(offered.length > 20);
  assert.ok(!ids(offered).includes(first.id), 'offered on a tempo it no longer has');
  await storeSteadyTrack(first.id, 124);
});

test('facts that keep changing are reported after three reads', async () => {
  const t = TRACKS[3];
  let reads = 0;
  // Every choice finds the grid replaced by the time it is checked.
  const current = await chooseOnHotMix([t], { tempo: true, bars: null }, () => {
    takeGridOf(t.id, TRACKS[reads++ % 2 ? 3 + tempos.length : 6].id);
    return [t];
  }, (l) => l, (_l, ok) => ok);
  assert.deepEqual([current, reads], [false, 3]);
  await storeSteadyTrack(t.id, 124);
});

test('bars that stop counting while the pick reads send it round again', async () => {
  const t = TRACKS.find((x) => phraseReadyTierOf(x, 16) === 0)!;
  let reads = 0;
  // A new revision of the same grid: its stored bars are no longer read on it.
  const tier = await chooseOnHotMix([t], { tempo: true, bars: 16 }, (f) => {
    if (!reads++) takeGridOf(t.id, t.id);
    return f.tierOf(t);
  }, () => [t], (a) => a);
  assert.deepEqual([tier, reads], [2, 2]);
});

test('two tools reading at once never offer the same track', async () => {
  cold();
  const ctx = scope();
  const [a, b] = await Promise.all([ctx.collect(TRACKS, 8), ctx.collect(TRACKS, 8)]);
  assert.equal(a.length + b.length, 16);
  assert.equal(new Set([...ids(a), ...ids(b)]).size, 16);
});
