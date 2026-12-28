// Reconcile is the only operation that can attest unchanged audio. A due
// flag alone can also come from migration, so it cannot grant that trust.
import { beatGridSourceSchema, type BeatGridSource } from '../../schemas/beat-grid.js';
import { decodeWholeBeatGrid } from '../beat-grid-codec.js';
import { requireDb } from './handle.js';

export function sameRecording(a: BeatGridSource, b: BeatGridSource): boolean {
  return a.bytes === b.bytes && a.sha256 === b.sha256;
}

// Keep the attestation with the measured tail so replacing or clearing
// that measurement also retires the attestation.
export function acceptBlendRetag(id: string, bytes: number): void {
  const db = requireDb();
  const row = db.prepare(`SELECT file_size, outro_json, g.grid_json, g.grid_blob, g.encoding_version
    FROM tracks LEFT JOIN whole_track_beat_grids g ON g.track_id = tracks.id
    WHERE tracks.id = ? AND outro_json IS NOT NULL`).get(id) as {
    file_size: number; outro_json: string; grid_json: string | null;
    grid_blob: Buffer | null; encoding_version: number | null;
  } | undefined;
  if (!row) return;
  let outro;
  try { outro = JSON.parse(row.outro_json); } catch { return; }
  const from = beatGridSourceSchema.safeParse(outro?.gridProvenance?.source).data;
  if (!from) return;
  const prior = beatGridSourceSchema.safeParse(outro.blendRetag?.to).data;
  const expected = prior ?? from;
  if (expected.bytes !== row.file_size) return;
  if (row.grid_blob || row.grid_json) {
    try {
      const grid = decodeWholeBeatGrid(row.grid_json, row.grid_blob, row.encoding_version) as { source?: unknown };
      const source = beatGridSourceSchema.safeParse(grid?.source).data;
      if (!source || !sameRecording(source, expected)) return;
    } catch { return; }
  }
  outro.blendRetag = { from, pendingBytes: bytes };
  db.prepare('UPDATE tracks SET outro_json = ? WHERE id = ?').run(JSON.stringify(outro), id);
}

// Called in the grid write transaction, before either cue preparation or
// clearing the maintenance marker. Only the first verified grid can bind it.
export function bindBlendRetag(id: string, source: BeatGridSource): void {
  requireDb().prepare(`UPDATE tracks SET outro_json = json_set(
      json_remove(outro_json, '$.blendRetag.pendingBytes'), '$.blendRetag.to', json(?))
    WHERE id = ? AND transition_refresh_due = 1 AND file_size = ?
      AND CASE WHEN json_valid(outro_json) THEN json_extract(outro_json, '$.blendRetag.pendingBytes') END = ?`)
    .run(JSON.stringify(source), id, source.bytes, source.bytes);
}
