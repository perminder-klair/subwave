// The fine levels (loudness v3, the `fine_levels` column, #2691): the RMS of
// every 25 ms of a track, both channels together, out of the same ffmpeg decode
// as the whole-file loudness (analyze_worker.py FineLevels). They draw a
// waveform that shows its hits; the loudness curve beside them averages 3 s.
//
// Stored as one BLOB that names its own shape, so the frame length or the
// encoding can change later without a second column:
//   byte 0   format: 1 = 'rms-u8', 0 = none to give (the rest is the reason);
//   byte 1   frame length, ms;
//   byte 2   the floor, dB under full scale (80 = -80 dBFS);
//   then     one byte a frame: 1-255 = the floor to 0 dBFS in equal dB steps
//            (0.314 dB), 0 = silence.
// 40 bytes a second: 7 KB for a 3 min song, 864 KB for a 6 h set. That is why no
// wide row read carries the column (handle.ts wideTrackColumns); it is read by
// id, on its own (tracks.ts getFineLevels).

export interface FineLevels {
  frameMs: number;
  floorDb: number;
  levels: Uint8Array;
}

const FORMAT_NONE = 0;
const FORMAT_RMS_U8 = 1;
const HEADER = 3;
// A day, like the loudness curve's cap (whole-loudness-curve.ts MAX_POINTS).
const MAX_MS = 86_400_000;

const byteInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 255;

/** The analyzer's `fine_levels` answer, or null when this controller cannot
 *  read it (malformed, another encoding, longer than a day). */
export function parseFineLevels(v: unknown): FineLevels | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.encoding !== 'rms-u8' || !byteInt(o.frameMs)) return null;
  if (typeof o.floorDb !== 'number' || !byteInt(-o.floorDb)) return null;
  if (typeof o.data !== 'string' || o.data.length === 0 || o.data.length % 4 !== 0) return null;
  const levels = Buffer.from(o.data, 'base64');
  // Buffer skips what is not base64, so a damaged string decodes short.
  const padding = o.data.endsWith('==') ? 2 : o.data.endsWith('=') ? 1 : 0;
  if (levels.length !== (o.data.length / 4) * 3 - padding) return null;
  if (levels.length * o.frameMs > MAX_MS) return null;
  return { frameMs: o.frameMs, floorDb: o.floorDb, levels };
}

export function fineLevelsBlob(f: FineLevels): Buffer {
  return Buffer.concat([Buffer.from([FORMAT_RMS_U8, f.frameMs, -f.floorDb]), f.levels]);
}

// A pass that ran and had no levels to give stores this rather than NULL, for
// the reason unavailableCurveJson gives: NULL means the figure predates the
// levels and is planned for them, and this file would be re-read in full on
// every run for the same answer.
export function unavailableFineLevelsBlob(reason: string): Buffer {
  return Buffer.concat([Buffer.from([FORMAT_NONE]), Buffer.from(reason.slice(0, 40) || 'unknown', 'utf8')]);
}

/** The stored column; null when unset, the unavailable marker, or a format
 *  this version does not know. */
export function readFineLevels(blob: Uint8Array | null | undefined): FineLevels | null {
  if (!blob || blob.length <= HEADER || blob[0] !== FORMAT_RMS_U8 || !blob[1] || !blob[2]) return null;
  return { frameMs: blob[1], floorDb: -blob[2], levels: blob.subarray(HEADER) };
}
