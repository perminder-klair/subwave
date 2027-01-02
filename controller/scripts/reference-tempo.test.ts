// The tempo a whole-track grid is judged against (library-db/reference-tempo.ts)
// never comes from a grid. A saved Hybrid tempo puts the grid's own tempo in
// tracks.bpm: read as the reference, it would vouch for the very grid it came
// from, and a grid refused for covering too little of its track would pass.
//
// Pinned here, through the real save and undo of a Hybrid tempo and every reader
// (the shared bars, the picks): the verdict on one low-coverage grid is the same
// before, after and after the undo; without a Librosa opening tempo there is no
// reference, which never turns a refusal into a pass; and an accepted BPM review
// is judged on what its row says of where the tempo came from.
// Run: npm test -- reference-tempo
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-reference-tempo-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const { headBpmOf } = await import('../src/music/whole-beat-grid.js');
const { gridSideFor, trackBarsFor } = await import('../src/music/track-bars.js');
const { hotMixPickFactsFor } = await import('../src/music/hot-mix-grid.js');
const { commitHybridChoice, undoHybridIncreases } = await import('../src/music/hybrid-upgrade.js');
const { HYBRID_POLICY, saveHybridObservation } = await import('../src/music/library-db/hybrid-observations.js');
const { referenceTempoOf } = await import('../src/music/library-db/reference-tempo.js');
const { beatThisModelSha256 } = await import('../src/schemas/beat-grid.js');

await settings.load();
await settings.update({ audio: { wholeTrackBeatGrids: true } } as never);
await library.load();
const sql = db.requireDb();
after(async () => {
  library.shutdown();
  await removeTempDir(root);
});

const SHA = 'a'.repeat(64);
const MODEL = beatThisModelSha256.small0[0];
const GRID_BPM = 125;
const BYTES = 1234;

// 125 BPM over 300 s with a spurious detection after every beat of its last
// third: a clean fit on too little of the track.
function lowCoverageGrid() {
  const p = 60_000 / GRID_BPM;
  const beatsMs: number[] = [];
  for (let t = 200; t < 299_999; t += p) {
    beatsMs.push(Math.round(t));
    if (t >= 210_000) beatsMs.push(Math.round(t + p * 0.37));
  }
  return {
    status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0', modelSha256: MODEL, preprocessingVersion: 1,
    durationMs: 300_000, beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0), source: { sha256: SHA, bytes: BYTES, complete: true },
  };
}

function add(id: string, basic: number, head: number | null) {
  db.upsertTrackMeta(id, { title: id, artist: 'A', duration: 300, fileSize: BYTES } as never);
  sql.prepare(`UPDATE tracks SET file_path=?, decoded_duration_ms=300000, bpm=?, track_bpm=?, head_bpm=?, track_bpm_estimate='legacy-head' WHERE id=?`)
    .run(`${id}.mp3`, basic, basic, head, id);
  sql.prepare(`INSERT INTO whole_track_beat_grids (track_id, revision, grid_json, status, source_bytes, model, model_sha256)
    VALUES (?, ?, ?, 'ready', ?, 'small0', ?)`).run(id, `rev-${id}`, JSON.stringify(lowCoverageGrid()), BYTES, MODEL);
}

const keyOf = (id: string, control: number) => ({ trackId: id, sourceSha: SHA, revision: `rev-${id}`, control, policy: HYBRID_POLICY });
function saveHybrid(id: string, control: number) {
  const key = keyOf(id, control);
  saveHybridObservation(sql, key, { decision: { token: 'tok', bpm: GRID_BPM, reason: 'observed' } });
  sql.transaction(() => commitHybridChoice(key, GRID_BPM, 'tok', MODEL)).immediate();
  assert.deepEqual(sql.prepare('SELECT bpm, track_bpm_estimate AS estimate FROM tracks WHERE id=?').get(id), { bpm: GRID_BPM, estimate: 'hybrid' });
}
const undoHybrid = (id: string) => assert.equal(sql.transaction(() => undoHybridIncreases({ id })).immediate(), 1);

// What every reader makes of the track's grid now.
const verdict = (id: string) => ({ side: gridSideFor(id), bars: trackBarsFor(id).side, pick: hotMixPickFactsFor(id), mix: library.mixTempoFor({ id }) });

test('a grid at odds with the Librosa tempo stays refused when that grid\'s own tempo is saved', () => {
  add('odd', 99.38, 99.38);
  const before = verdict('odd');
  assert.equal(before.side.ok, false);
  assert.match((before.side as { reason: string }).reason, /coverage 0\.\d+, grid 125 vs head 99\.38/);
  assert.equal(before.mix, null);
  saveHybrid('odd', 99.38);
  assert.equal(headBpmOf('odd'), 99.38, 'the opening tempo, not the 125 the grid wrote');
  assert.deepEqual(verdict('odd'), before);
  undoHybrid('odd');
  assert.deepEqual(verdict('odd'), before);
});

test('a grid that refines the Librosa tempo stays accepted through the same save and undo', () => {
  add('refined', 123.05, 123.05);
  const before = verdict('refined');
  assert.equal(before.side.ok, true, JSON.stringify(before.side));
  assert.equal(before.mix, GRID_BPM);
  saveHybrid('refined', 123.05);
  assert.deepEqual(verdict('refined'), before);
  undoHybrid('refined');
  assert.deepEqual(verdict('refined'), before);
});

test('with no opening tempo stored, a saved Hybrid tempo leaves no reference, and a refusal stays one', () => {
  add('no-head', 99.38, null);
  assert.equal(headBpmOf('no-head'), 99.38);
  assert.equal(verdict('no-head').side.ok, false);
  saveHybrid('no-head', 99.38);
  assert.equal(headBpmOf('no-head'), null);
  assert.equal(verdict('no-head').side.ok, false);
  undoHybrid('no-head');
  assert.equal(headBpmOf('no-head'), 99.38);
});

test('an accepted review counts as grid-derived when its row says so, whatever the estimate reads', () => {
  const review = (id: string, origin: string, preview: object | null, chosen: number, replaced: number, decision = 'accept') =>
    sql.prepare(`INSERT OR REPLACE INTO bpm_review (track_id, stamp, original_bpm, proposed_bpm, origin, decision, chosen_bpm, preview_json)
      VALUES (?, 's', ?, ?, ?, ?, ?, ?)`).run(id, replaced, chosen, origin, decision, chosen, preview && JSON.stringify(preview));
  add('reviewed', GRID_BPM, 99.38);
  const now = () => headBpmOf('reviewed');
  assert.equal(now(), GRID_BPM, 'no review: the stored tempo');
  review('reviewed', 'grid', null, GRID_BPM, 99.38);
  assert.equal(now(), 99.38, 'a suggestion read off a grid');
  assert.equal(verdict('reviewed').side.ok, false);
  review('reviewed', 'librosa', { fallback: { version: 1, source: 'hybrid' } }, GRID_BPM, 62.5);
  assert.equal(now(), 99.38, 'a double of a saved Hybrid tempo');
  review('reviewed', 'librosa', { fallback: { version: 1, source: 'legacy-head' } }, GRID_BPM, 99.38);
  assert.equal(now(), GRID_BPM, 'a Librosa review is a reference');
  review('reviewed', 'grid', null, GRID_BPM, GRID_BPM, 'keep');
  assert.equal(now(), GRID_BPM, 'a refused suggestion wrote nothing');
  review('reviewed', 'grid', null, 130, 99.38);
  assert.equal(now(), GRID_BPM, 'the tempo has been measured again since');
  sql.prepare("UPDATE bpm_review SET preview_json='{' WHERE track_id='reviewed'").run();
  assert.equal(now(), GRID_BPM, 'an unreadable preview says nothing, and throws nothing');
});

test('on a Hybrid-based review a head that is the replaced tempo, or its half or double, is no reference', () => {
  const row = { bpm: 125, estimate: 'hybrid', reviewOrigin: 'librosa', reviewSource: 'hybrid', reviewReplaced: 62.5 };
  for (const headBpm of [62.5, 31.25, 125, null, 0]) assert.equal(referenceTempoOf({ ...row, headBpm }), null, String(headBpm));
  assert.equal(referenceTempoOf({ ...row, headBpm: 99.38 }), 99.38);
  assert.equal(referenceTempoOf(null), null);
  assert.equal(referenceTempoOf({ bpm: 0, headBpm: 120, estimate: null }), null, 'no tempo stored is no reference, as before');
});
