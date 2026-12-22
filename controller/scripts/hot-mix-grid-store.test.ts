// The Hot Mix grid reader on a stored row (src/music/hot-mix-grid.ts
// hotMixGridFor): it reads the row through fitted-grid.ts fittedGridForRow,
// whose memo checks the stored bytes, so a half-bar drop or kicks written
// onto a row WITHOUT a new revision (whole-beat-grid.ts prepareHalfBarDrop
// keeps it) change the planner's decision at once.
//
// Run: `npm test -- hot-mix-grid-store`.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { failingMusicServer } from './test-utils/http.js';
import { encodeWholeBeatGrid } from '../src/music/beat-grid-codec.js';
import { beatThisModelSha256 } from '../src/schemas/beat-grid.js';

const state = createTempDir(join(tmpdir(), 'subwave-hot-mix-grid-store-'));
process.env.STATE_DIR = state;
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';
process.env.ANALYZE_URL = 'http://127.0.0.1:1';
delete process.env.ANALYZE_DOWNBEATS;

const db = await import('../src/music/library-db.js');
const settings = await import('../src/settings.js');
const { hotMixGridFor } = await import('../src/music/hot-mix-grid.js');
const fitted = await import('../src/music/fitted-grid.js');
await db.open({ embeddingDim: 8 });
await settings.update({ audio: { wholeTrackBeatGrids: true, beatGridBackgroundPaused: true } });

test.after(async () => {
  db.close();
  await removeTempDir(state);
});

const BYTES = 123;
const source = { sha256: 'b'.repeat(64), bytes: BYTES, complete: true as const };
// 120 BPM, 256 beats; downbeats on phase 0 in five bars of eight, phase 2 in
// the rest: the half-bar case (half-bar-drop.test.ts's fixture).
const beatsMs = Array.from({ length: 256 }, (_, i) => i * 500);
const downbeatsMs = Array.from({ length: 64 }, (_, j) => (j * 4 + (j % 8 < 5 ? 0 : 2)) * 500);
const grid = {
  status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
  modelSha256: beatThisModelSha256.small0[0], preprocessingVersion: 1,
  durationMs: 128_000, beatsMs, downbeatsMs, source,
};
const sql = () => db.requireDb();
function store(id: string, g: typeof grid & Record<string, unknown>, revision: string) {
  const { blob, encoding } = encodeWholeBeatGrid(g, 2);
  sql().prepare(`INSERT OR REPLACE INTO whole_track_beat_grids
    (track_id, revision, grid_json, grid_blob, encoding_version, status, source_bytes, model, model_sha256, measured_at)
    VALUES (?, ?, '{}', ?, ?, 'ready', ?, 'small0', ?, '2026-01-01T00:00:00.000Z')`)
    .run(id, revision, blob, encoding, BYTES, beatThisModelSha256.small0[0]);
}

test('a drop written onto a row under the same revision changes the Hot Mix decision at once', () => {
  fitted.clearFittedGridMemo();
  db.upsertTrackMeta('half', { title: 'half', artist: 'Fixture', fileSize: BYTES });
  store('half', grid, 'rev-1');
  const before = hotMixGridFor('half', 120);
  assert.ok(before.ok, JSON.stringify(before));
  assert.equal(before.bars, false, 'no drop, no kicks: the bars are held');
  assert.equal(before.side.segments[0].downbeatMs, null);
  assert.equal(fitted.fittedGridMemoSize(), 1, 'the fit went into the memo');

  // What prepareHalfBarDrop writes: the same row and revision, the drop added.
  store('half', { ...grid, halfBarDrop: { beatMs: 129 * 500, jumpDb: 20.25 } }, 'rev-1');
  const after = hotMixGridFor('half', 120);
  assert.ok(after.ok);
  assert.equal(after.bars, true, 'the memo missed on the stored bytes, and the drop placed the line');
  const s = after.side.segments[0];
  assert.equal(Math.round((s.downbeatMs! - s.anchorMs) / (s.periodUs / 1000)) % 4, 2, 'the drop moved the line two beats');
  assert.equal(fitted.fittedGridMemoSize(), 1, 'one entry per track, replaced');
});

test('no stored grid, or grids switched off: no side', async () => {
  db.upsertTrackMeta('none', { title: 'none', artist: 'Fixture', fileSize: BYTES });
  assert.deepEqual(hotMixGridFor('none', 120), { ok: false, reason: 'no beat grid measured' });
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  try {
    const off = hotMixGridFor('half', 120);
    assert.equal(off.ok, false);
    assert.match((off as { reason: string }).reason, /whole-track beat grids are off/);
  } finally {
    await settings.update({ audio: { wholeTrackBeatGrids: true } });
  }
});
