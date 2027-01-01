// How a whole-track beat grid is stored in whole_track_beat_grids
// (`grid_blob` + `encoding_version`), and back. The one encoder and the one
// decoder: whole-beat-grid.ts writes and reads through them, and the
// conversion command (beat-grid-encoding-cli.ts) moves stored rows between
// formats. Consumers only ever see the schema-checked WholeTrackBeatGrid.
//
// Formats:
//   0  the grid as JSON in `grid_json` (rows from before the blob);
//   1  deflateRawSync(JSON.stringify(grid)), about 2.4 KB a track: the beat
//      and downbeat times are spelled out as decimal text;
//   2  the same grid, lossless, about 0.5 KB a track (measured over 75,464
//      stored grids, every one round-tripping identical). Deflated bytes of:
//        varint  length of the header, then the header: the grid's JSON with
//                `beatsMs` and `downbeatsMs` left out (every other field,
//                whatever the schema holds, travels as it is);
//        varint  beat count, then each beat as the gap in ms from the one
//                before (the first from 0);
//        varint  downbeat count, then each downbeat as the gap in beat
//                indices from the one before (the first from index 0).
//      Varints are unsigned LEB128. It is lossless by the schema
//      (schemas/beat-grid.ts): beat and downbeat times are strictly
//      increasing non-negative integer ms, and every downbeat is a beat.
//
// encodeWholeBeatGrid writes format 2 only after decoding it back and finding
// the same grid; anything else (a downbeat that is not a beat, a value that is
// not a safe integer) is written as format 1, so no grid is ever stored in a
// form that reads back different.
//
// Rollback: code from before format 2 reads a format 2 row as no grid. Pick
// time then measures the track again, but the backfill and the coverage
// counts (beat-grid-coverage.ts CURRENT_GRID_SQL) see the row and count it as
// covered, so the backfill never re-measures it and on-air grid timing is lost
// for every track pick time does not reach. Run
// `npm run beat-grid-encoding -- --to 1` (in Docker: `docker compose exec
// controller npm run beat-grid-encoding -- --to 1`) BEFORE rolling the code
// back: only this version has the command.
import { isDeepStrictEqual } from 'node:util';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { wholeTrackBeatGridSchema, type WholeTrackBeatGrid } from '../schemas/beat-grid.js';

export type GridEncoding = 0 | 1 | 2;
export const CURRENT_GRID_ENCODING = 2 as const;

type GridLike = { beatsMs: number[]; downbeatsMs: number[] } & Record<string, unknown>;

function pushVarint(out: number[], value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`varint out of range: ${value}`);
  let v = value;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

class Reader {
  private at = 0;
  constructor(private readonly bytes: Buffer) {}
  varint(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (this.at >= this.bytes.length) throw new RangeError('truncated varint');
      const b = this.bytes[this.at++];
      value += (b & 0x7f) * scale;
      if (!Number.isSafeInteger(value)) throw new RangeError('varint overflow');
      if (b < 0x80) return value;
      scale *= 0x80;
    }
  }
  take(n: number): Buffer {
    if (n > this.bytes.length - this.at) throw new RangeError('truncated header');
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  done(): boolean {
    return this.at === this.bytes.length;
  }
}

function packV2(grid: GridLike): Buffer {
  const { beatsMs, downbeatsMs, ...rest } = grid;
  const header = Buffer.from(JSON.stringify(rest), 'utf8');
  const out: number[] = [];
  pushVarint(out, header.length);
  for (const b of header) out.push(b);
  pushVarint(out, beatsMs.length);
  let prev = 0;
  for (const t of beatsMs) {
    pushVarint(out, t - prev);
    prev = t;
  }
  const index = new Map(beatsMs.map((t, i) => [t, i]));
  pushVarint(out, downbeatsMs.length);
  let prevIndex = 0;
  for (const t of downbeatsMs) {
    const i = index.get(t);
    if (i == null) throw new RangeError('a downbeat that is not a beat');
    pushVarint(out, i - prevIndex);
    prevIndex = i;
  }
  return deflateRawSync(Buffer.from(out));
}

function unpackV2(blob: Buffer): unknown {
  const r = new Reader(inflateRawSync(blob));
  const header = JSON.parse(r.take(r.varint()).toString('utf8')) as Record<string, unknown>;
  const beatsMs: number[] = [];
  let t = 0;
  for (let n = r.varint(); n > 0; n--) beatsMs.push(t += r.varint());
  const downbeatsMs: number[] = [];
  let i = 0;
  for (let n = r.varint(); n > 0; n--) {
    i += r.varint();
    const beat = beatsMs[i];
    if (beat == null) throw new RangeError('a downbeat index past the beats');
    downbeatsMs.push(beat);
  }
  if (!r.done()) throw new RangeError('trailing bytes');
  return { ...header, beatsMs, downbeatsMs };
}

// A grid as stored: format 2 when it reads back identical, else format 1.
export function encodeWholeBeatGrid(grid: GridLike, encoding: 1 | 2 = CURRENT_GRID_ENCODING): { blob: Buffer; encoding: 1 | 2 } {
  if (encoding === 2) {
    try {
      const blob = packV2(grid);
      if (isDeepStrictEqual(unpackV2(blob), JSON.parse(JSON.stringify(grid)))) return { blob, encoding: 2 };
    } catch { /* falls back to format 1 */ }
  }
  return { blob: deflateRawSync(Buffer.from(JSON.stringify(grid))), encoding: 1 };
}

// The stored grid as a plain value, before the schema check; null when the
// row holds nothing readable. Throws on a corrupt blob (callers treat a throw
// as no grid).
export function decodeWholeBeatGrid(gridJson: string | null, blob: Buffer | null, encoding: number | null): unknown {
  if (blob && encoding === 2) return unpackV2(blob);
  if (blob && encoding === 1) return JSON.parse(inflateRawSync(blob).toString('utf8'));
  return gridJson ? JSON.parse(gridJson) : null;
}

// The stored grid through the decoder above, then the schema: what every
// reader of a stored row gets (whole-beat-grid.ts, fitted-grid.ts). Null for a
// row holding nothing readable, a corrupt blob or a grid the schema refuses.
export function parseStoredWholeBeatGrid(gridJson: string | null, blob: Buffer | null, encoding: number | null): WholeTrackBeatGrid | null {
  try {
    const raw = decodeWholeBeatGrid(gridJson, blob, encoding);
    if (raw == null) return null;
    const parsed = wholeTrackBeatGridSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
