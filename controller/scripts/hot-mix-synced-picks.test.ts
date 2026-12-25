// A track with a trusted tempo whose bars the seam planner cannot match is a
// Hot Mix pick's last resort (music/hot-mix-policy.ts chooseSyncedFirst): it
// airs a safe transition on both its sides. Pinned on stored grids, through the
// discovery tools' collect(), the Shortlist and the pool.
// Run: npm test -- hot-mix-synced-picks
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const state = createTempDir(join(tmpdir(), 'subwave-synced-picks-'));
process.env.STATE_DIR = state;
const { storeSteadyTrack } = await import('./test-utils/hot-mix-track.js');
const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const { chooseSyncedFirst } = await import('../src/music/hot-mix-policy.js');
const { hotMixGridFor } = await import('../src/music/hot-mix-grid.js');
const { planHotMixSeam } = await import('../src/music/hot-mix-seam.js');
const { buildPickerContext, pickerScope } = await import('../src/llm/internal/tools/picker/scope.js');

await settings.load();
await settings.update({ audio: { wholeTrackBeatGrids: true } } as never);
await library.load();
test.after(async () => { library.shutdown(); await removeTempDir(state); });

const WINDOW = { anchorBpm: 124, maxStepPct: 3, targetBpm: null, anchoredOn: 'predecessor' as const };
const track = (id: string) => ({ id, title: id, artist: `Act ${id}` });
const SURE = ['s1', 's2', 's3'].map(track);
const UNSURE = ['u1', 'u2', 'u3'].map(track);
for (const t of SURE) await storeSteadyTrack(t.id, 125);
for (const t of UNSURE) await storeSteadyTrack(t.id, 124, { unsureBars: true });

const ids = (list: ReadonlyArray<{ id: string }>) => list.map((t) => t.id).sort();
const ctx = (scope: object = {}) => buildPickerContext(pickerScope({ tempoWindow: WINDOW, ...scope } as never));

test('the fixture: a tempo Hot Mix trusts, and a seam the planner refuses', () => {
  assert.equal(Math.round(library.mixTempoFor(UNSURE[0])!), 124);
  assert.deepEqual([library.mixPickFactsFor(UNSURE[0]).synced, library.mixPickFactsFor(SURE[0]).synced], [false, true]);
  const side = (id: string) => { const g = hotMixGridFor(id, 124); assert.ok(g.ok); return { ...g.side, cueInSec: 0, endSec: 299, start: null, durationSec: 300 }; };
  const seam = (a: string, b: string) => planHotMixSeam({ a: side(a), b: side(b), stepPct: 3 });
  assert.equal(seam('s1', 's2').ok, true);
  assert.match((seam('s1', 'u1') as { reason: string }).reason, /no trusted beat grid on the incoming track/);
  assert.match((seam('u1', 's1') as { reason: string }).reason, /no trusted beat grid on the outgoing track/);
});

test('a tool offers unsure tracks only when it finds nothing else', async () => {
  assert.deepEqual(ids(await ctx().collect([...UNSURE, ...SURE])), ids(SURE));
  assert.deepEqual(ids(await ctx().collect(UNSURE)), ids(UNSURE), 'never an empty answer');
});

test('a fresh unsure track comes before a repeat', async () => {
  const recentIds = new Set(ids(SURE));
  assert.deepEqual(ids(await ctx({ recentIds }).collect([...SURE, ...UNSURE])), ids(UNSURE));
});

test('once the pick holds a matchable track, a source with none adds nothing', async () => {
  const c = ctx();
  assert.deepEqual(ids(await c.collect([SURE[0]])), ['s1']);
  assert.deepEqual(await c.collect(UNSURE), []);
  assert.deepEqual([...c.seen.keys()], ['s1']);
});

test('outside Hot Mix nothing changes', async () => {
  assert.deepEqual(ids(await buildPickerContext(pickerScope({})).collect([...UNSURE, ...SURE])), ids([...SURE, ...UNSURE]));
});

test('the rule on its own: fresh first, then everything, always a fresh array', () => {
  const all = ['a', 'B', 'c'];
  const upper = (s: string) => s === s.toUpperCase();
  const same = (l: string[]) => l;
  assert.deepEqual(chooseSyncedFirst(all, upper, same, same), ['B']);
  assert.deepEqual(chooseSyncedFirst(all, upper, () => [], same), all);
  assert.deepEqual(chooseSyncedFirst(all, upper, () => [], same, true), []);
  assert.deepEqual(chooseSyncedFirst(['a'], upper, same, same), ['a']);
  assert.notEqual(chooseSyncedFirst(all, () => true, same, same), all);
});
