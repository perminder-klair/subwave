// A library track as DJ Hot Mix reads one: a steady whole-track grid and, for
// the phrase tests, the bars measured on its own trusted line. The library
// modules are imported on call, after the test has set its STATE_DIR.

import { barsOf } from './bars.js';
export { barsOf };

const BYTES = 123;
let revision = 0;

/** Store `id` with a beat every period from `anchorMs` over 300 s, a downbeat every fourth. */
export async function storeSteadyTrack(id: string, bpm: number, { anchorMs = 500, artist = `Act ${id}`, unsureBars = false } = {}): Promise<void> {
  const db = await import('../../src/music/library-db.js');
  const beatsMs: number[] = [];
  for (let t = anchorMs; t < 299_999; t += 60_000 / bpm) beatsMs.push(Math.round(t));
  const grid = {
    status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0',
    modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
    preprocessingVersion: 1, durationMs: 300_000, source: { sha256: 'd'.repeat(64), bytes: BYTES, complete: true },
    beatsMs, // Unsure: the bar line moves by a beat every ten bars, so no phase holds.
    downbeatsMs: beatsMs.filter((_, i) => i % 4 === (unsureBars ? Math.floor(i / 40) % 4 : 0)),
  };
  db.upsertTrackMeta(id, { title: id, artist, album: 'Album', duration: 300, fileSize: BYTES } as never);
  db.upsertTrackAnalysis(id, { bpm, musicalKey: '8A', loudnessLufs: -9, source: 'full' } as never);
  db.requireDb().prepare('INSERT OR REPLACE INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)')
    .run(id, `steady-${++revision}`, JSON.stringify(grid));
}

/** Store bars for a track, stamped with the line trusted on it now. */
export async function storeBarsOf(id: string, _bpm: number, bars: ReturnType<typeof barsOf>): Promise<void> {
  const db = await import('../../src/music/library-db.js');
  const { gridSideFor } = await import('../../src/music/track-bars.js');
  const { storeBarStructure, trustedBarLine } = await import('../../src/music/bar-structure.js');
  const rev = db.requireDb().prepare('SELECT revision FROM whole_track_beat_grids WHERE track_id = ?').pluck().get(id) as string;
  const line = trustedBarLine(rev, gridSideFor(id));
  if (!line || !storeBarStructure(id, rev, line.stamp, { status: 'ok', bars })) throw new Error(`no trusted bar line on ${id}`);
}
