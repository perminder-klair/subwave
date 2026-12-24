// The DJ's lean towards a close tempo while New Style Stem Blend runs
// (src/music/tempo-lean.ts). Run: `npm test -- pick-tempo-lean`.

import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-tempo-lean-'));
process.env.STATE_DIR = root;
const settings = await import('../src/settings.js');
const library = await import('../src/music/library.js');
const db = await import('../src/music/library-db.js');
const { EMPTY_AIRED_INDEX } = await import('../src/music/airing.js');
const { leanBpmOf, leanTowardsTempo, TEMPO_LEAN_DRAW } = await import('../src/music/tempo-lean.js');
const { beatThisModelSha256 } = await import('../src/schemas/beat-grid.js');
const { pickTempoLeanEnabled } = await import('../src/broadcast/regular-stem-mode.js');
const { livePickerScope } = await import('../src/broadcast/dj-agent.js');
const { buildPickerContext, pickerScope } = await import('../src/llm/internal/tools/picker/scope.js');
await settings.load();
await library.load();
after(async () => { library.shutdown(); await removeTempDir(root); });

const ANCHOR = 100;
// A quarter of the songs sit at the anchor's tempo, about what a search finds.
const songs = Array.from({ length: 60 }, (_, i) => ({
  id: `s${i}`, title: `Song ${i}`, artist: `Artist ${i}`, bpm: i % 4 === 0 ? ANCHOR : 135,
}));
const bpmOf = (song: { bpm: number }) => song.bpm;
const close = (list: Array<{ bpm?: number }>) => list.filter(song => song.bpm === ANCHOR).length;
const average = (runs: number, draw: () => number) => {
  let sum = 0;
  for (let i = 0; i < runs; i++) sum += draw();
  return sum / runs;
};

test('close tempos reach the first eight more often, and never fill them every time', () => {
  const counts = Array.from({ length: 2000 }, () =>
    close(leanTowardsTempo(songs, ANCHOR, bpmOf, EMPTY_AIRED_INDEX, 0).slice(0, 8)));
  const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
  // A plain shuffle gives 2 of 8.
  // The mean is about 6.45 and moves by 0.08 between runs.
  assert.ok(mean > 4 && mean < 7, `expected a lean, got ${mean.toFixed(2)} of 8`);
  assert.ok(counts.some(count => count < 8 && count <= mean - 2), 'other tempos must still get in');
});

test('it reorders and never drops, and a list past the draw keeps its tail in place', () => {
  const long = Array.from({ length: 500 }, (_, i) => ({ ...songs[i % 60], id: `l${i}` }));
  const out = leanTowardsTempo(long, ANCHOR, bpmOf, EMPTY_AIRED_INDEX, 0);
  assert.deepEqual(out.map(s => s.id).sort(), long.map(s => s.id).sort());
  assert.deepEqual(out.slice(TEMPO_LEAN_DRAW), long.slice(TEMPO_LEAN_DRAW),
    'the cap is what stops a big mood becoming one tempo');
});

test('no known anchor tempo returns the list untouched', () => {
  for (const anchor of [null, 0, NaN]) {
    assert.equal(leanTowardsTempo(songs, anchor, bpmOf, EMPTY_AIRED_INDEX, 0), songs);
  }
});

test('half and double time count as close; an unknown tempo is ranked, not dropped', () => {
  const pair = [{ id: 'far', bpm: 135 }, { id: 'half', bpm: 50 }, { id: 'none', bpm: 0 }];
  const first = { far: 0, half: 0, none: 0 } as Record<string, number>;
  for (let i = 0; i < 3000; i++) {
    const out = leanTowardsTempo(pair, ANCHOR, s => s.bpm || null, EMPTY_AIRED_INDEX, 0);
    assert.equal(out.length, 3);
    first[out[0].id]++;
  }
  assert.ok(first.half > first.far * 1.5 && first.half > first.none * 1.5, JSON.stringify(first));
});

for (const song of songs) {
  db.upsertTrackMeta(song.id, { title: song.title, artist: song.artist, duration: 240 });
  db.upsertTrackTags(song.id, { moods: ['calm'], energy: Number(song.id.slice(1)) % 3 ? 'low' : 'high', source: 'manual' });
  db.upsertTrackAnalysis(song.id, { bpm: song.bpm } as any);
}
// Rows as a server source hands them over: no tempo, so the library's is read.
const rows = songs.map(({ bpm: _bpm, ...row }) => row);

test('a tool leans only when the scope carries a tempo, and reads the library’s measurement', () => {
  const shown = (scope: object) => average(150, () =>
    buildPickerContext(pickerScope(scope)).collect(rows).filter((s: any) => s.bpm === ANCHOR).length);
  const plain = shown({});
  const leaned = shown({ tempoAnchorBpm: ANCHOR });
  assert.ok(plain > 1.4 && plain < 2.6, `off must stay a plain shuffle: ${plain}`);
  assert.ok(leaned > 4, `on must lean: ${leaned}`);
});

test('the show and recency rules still decide what may be shown', () => {
  const banned = new Set(songs.filter(s => s.bpm === ANCHOR).map(s => s.id));
  for (const scope of [{ excludedIds: banned }, { hardRecentIds: banned }]) {
    const out = buildPickerContext(pickerScope({ ...scope, tempoAnchorBpm: ANCHOR })).collect(rows);
    assert.equal(out.length, 8);
    assert.ok(out.every((s: any) => !banned.has(s.id)));
  }
  const low = buildPickerContext(pickerScope({ energyLock: ['low'], tempoAnchorBpm: ANCHOR })).collect(rows);
  assert.ok(low.length === 8 && low.every((s: any) => s.energy === 'low'));
  const mood = buildPickerContext(pickerScope({ tempoAnchorBpm: ANCHOR })).collect(rows, 8, { preferredEnergy: 'high' });
  assert.ok(mood.every((s: any) => s.energy === 'high'), 'the asked energy still leads the tempo');
});

test('a source-ordered answer keeps its order', () => {
  const out = buildPickerContext(pickerScope({ tempoAnchorBpm: ANCHOR })).collect(rows, 8, { order: 'source' });
  assert.deepEqual(out.map((s: any) => s.id), rows.slice(0, 8).map(s => s.id));
});

test('the measured beat grid outranks the library’s tempo, for the anchor and the candidates', async () => {
  const putGrid = (id: string, beatMs: number) => {
    const beatsMs = Array.from({ length: 200 }, (_, i) => i * beatMs);
    db.requireDb().prepare('INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)')
      .run(id, id, JSON.stringify({
        version: 1, backend: 'beat-this-onnx', model: 'small0', preprocessingVersion: 1,
        modelSha256: beatThisModelSha256.small0[0], status: 'ready', durationMs: 200 * beatMs,
        beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
        source: { complete: true, sha256: 'a'.repeat(64), bytes: 100 },
      }));
  };
  // Every song the library puts at the anchor's tempo is really at 80, and as
  // many it puts at 135 are really at the anchor's.
  const wrongClose = songs.filter(s => s.bpm === ANCHOR).map(s => s.id);
  const reallyClose = songs.filter((_, i) => i % 4 === 1).map(s => s.id);
  for (const id of wrongClose) putGrid(id, 750);
  for (const id of reallyClose) putGrid(id, 600);

  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  assert.equal(leanBpmOf({ id: 's0' }), ANCHOR, 'grids off: the library’s tempo');
  await settings.update({ audio: { wholeTrackBeatGrids: true } });
  assert.ok(Math.abs(leanBpmOf({ id: 's0' })! - 80) < 0.01);
  assert.equal(leanBpmOf({ id: 's2' }), 135, 'no grid: the library’s tempo');
  assert.equal(leanBpmOf({ id: 'not-in-library' }), null);

  const shown = (ids: string[]) => average(150, () =>
    buildPickerContext(pickerScope({ tempoAnchorBpm: ANCHOR })).collect(rows).filter((s: any) => ids.includes(s.id)).length);
  assert.ok(shown(reallyClose) > 4 && shown(wrongClose) < 2, 'the lean follows the measured tempo');

  db.requireDb().prepare('DELETE FROM whole_track_beat_grids').run();
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
});

test('a live pick carries the tempo only while New Style Stem Blend can run', async () => {
  const queue = { history: [], log: () => {}, queuedIds: () => new Set(), recentlyPlayed: () => ({ ids: new Set(), keys: new Set() }),
    recentlyPlayedByCount: () => ({ ids: new Set(), keys: new Set() }) };
  const anchorFor = async (pickAnchor: any) =>
    (await livePickerScope(queue, { pickAnchor })).scope.tempoAnchorBpm;
  const on = { stemsEnabled: true, stemsStyle: 'new-style', newStyleStemBlends: true, pairDrain: true };
  assert.equal(pickTempoLeanEnabled(), false, 'a fresh station does not lean');
  assert.equal(await anchorFor({ id: 's0' }), null);
  await settings.update({ audio: { wholeTrackBeatGrids: true }, transitions: on });
  assert.equal(pickTempoLeanEnabled(), true);
  assert.equal(await anchorFor({ id: 's0' }), ANCHOR);
  assert.equal(await anchorFor(null), null);
  assert.equal(await anchorFor({ id: 'not-in-library' }), null);
  for (const off of [{ stemsEnabled: false }, { newStyleStemBlends: false }, { pairDrain: false },
    { stemsStyle: 'legacy', stemBlends: true }]) {
    await settings.update({ transitions: { ...on, ...off } });
    assert.equal(pickTempoLeanEnabled(), false, JSON.stringify(off));
  }
});
