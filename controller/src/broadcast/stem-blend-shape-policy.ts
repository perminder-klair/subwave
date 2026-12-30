// Which shape a measured pair gets (#2638). One decision, made here from what
// was measured about the two windows:
//   - the key distance between the outgoing ending and the incoming opening
//     (mix.keyCompat / endingKeyFrom / openingKeyFrom),
//   - whether each window is sung (the measured vocal ranges over the window),
//   - the incoming vocal runway (broadcast/vocal-runway.ts), how long before
//     the incoming singer enters;
//   - and, for the new shapes, their own gates (held-vocal needs no incoming
//     vocal over the hold and an outgoing sung tail; harmonic-sustain needs a
//     sparse incoming head; the rest need only the bar grid / drum stem).
//
// Variety is enforced here, at the point of choice: the third identical shape
// in a row is avoided by taking the next best candidate. Missing data never
// blocks a mix: with nothing measured the pair falls back to the old
// deterministic hash of the two ids, which still covers all three base shapes.
//
// The policy returns a named shape; its spec data lives in
// schemas/stem-blend-spec.ts. Pure (the runway lookup reads measured library
// rows only when the caller did not hand the fields in).
import type { TrackRecord } from '../music/library-db/types.js';
import { endingKeyFrom, keyCompat, openingKeyFrom } from '../music/mix.js';
import { vocalRunwayMs } from './vocal-runway.js';
import {
  STEM_BLEND_BASE_STYLES, builtinStemBlendSpec,
  type StemBlendNewShape, type StemBlendSpec, type StemBlendStyle,
} from '../schemas/stem-blend-spec.js';

/** How close two keys must be for the harmonic shapes. keyCompat >= 0.8 is the
 *  same key, a wheel neighbour or the relative major/minor (mix.stepsCompat). */
export const SHAPE_KEY_COMPAT_MIN = 0.8;
/** The incoming vocal runway below which the incoming voice is held back. */
export const INCOMING_VOICE_SOON_MS = 8_000;
/** A sparse incoming head reads this share of the track's own mean pace. */
export const SPARSE_HEAD_PACE_RATIO = 0.8;
/** How many chosen shapes the variety ledger remembers. */
export const SHAPE_LEDGER_SIZE = 4;

export type ShapeEvidence = Partial<Pick<TrackRecord,
  'id' | 'musicalKey' | 'keyRanges' | 'durationSec' | 'vocalRanges' | 'pace' | 'decodedDurationMs'
>> & {
  /** The tail vocal spans (is the ending sung) and its fade/cold ending. */
  outro?: { vocalRanges?: Array<{ startMs: number; endMs: number }> | null; ending?: 'fade' | 'cold' } | null;
};

export interface ShapeMeasurement {
  out: ShapeEvidence;
  inn: ShapeEvidence;
  /** The outgoing eight-bar window, absolute ms. */
  tail: { startMs: number; endMs: number };
  /** The incoming eight-bar window, absolute ms. */
  head: { startMs: number; endMs: number };
  /** One incoming bar, ms. */
  inBarMs: number;
  enabledShapes?: readonly StemBlendNewShape[];
  recentShapes?: readonly string[];
  /** Deterministic tie-break, the pair's two ids. */
  outId: string;
  inId: string;
}

export interface ShapeChoice {
  style: StemBlendStyle;
  spec: StemBlendSpec;
}

const rangesSung = (ranges: readonly { startMs: number; endMs: number }[] | null | undefined,
  startMs: number, endMs: number): boolean | null => {
  if (!ranges) return null;
  if (ranges.length === 0) return false;
  return ranges.some(r => r.endMs > startMs && r.startMs < endMs);
};

const keyOf = (track: ShapeEvidence, side: 'ending' | 'opening'): string | null => {
  const durMs = track.durationSec != null && track.durationSec > 0 ? track.durationSec * 1000
    : track.decodedDurationMs ?? null;
  const fallback = track.musicalKey ?? null;
  return side === 'ending'
    ? endingKeyFrom(track.keyRanges, durMs, fallback)
    : openingKeyFrom(track.keyRanges, fallback);
};

const paceMean = (spans: readonly { startMs: number; endMs: number; value: number }[] | null | undefined,
  startMs: number, endMs: number): number | null => {
  if (!spans || !spans.length) return null;
  let weighted = 0;
  let total = 0;
  for (const span of spans) {
    const a = Math.max(span.startMs, startMs);
    const b = Math.min(span.endMs, endMs);
    if (b > a && Number.isFinite(span.value)) {
      weighted += span.value * (b - a);
      total += b - a;
    }
  }
  return total > 0 ? weighted / total : null;
};

const hashOrder = (outId: string, inId: string, length: number): number => {
  // A deterministic hash of the two ids, rotating the order of equal-score
  // candidates so a pair with nothing measured still varies, and one pair
  // always gets the same shape on an unchanged station.
  let h = 2166136261;
  for (const ch of JSON.stringify([outId, inId])) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % length + length) % length;
};

/** The shape and its render spec for a measured pair. */
export function chooseStemBlendShape(m: ShapeMeasurement): ShapeChoice {
  const outTailSung = rangesSung(m.out.outro?.vocalRanges, m.tail.startMs, m.tail.endMs);
  const inWindowSung = rangesSung(m.inn.vocalRanges, m.head.startMs, m.head.endMs);
  const outKey = keyOf(m.out, 'ending');
  const inKey = keyOf(m.inn, 'opening');
  const keysKnown = outKey != null && inKey != null;
  const keysAgree = keysKnown && keyCompat(outKey, inKey) >= SHAPE_KEY_COMPAT_MIN;
  const keysClash = keysKnown && !keysAgree;
  const runwayMs = vocalRunwayMs(m.inn as Parameters<typeof vocalRunwayMs>[0]);
  const runwayKnown = runwayMs !== null;

  // Gates for the new shapes. A gated shape that does not pass is not offered.
  const enabled = new Set(m.enabledShapes ?? []);
  // The hold is bars 4 to 6; the incoming singer must not be in it.
    const holdToMs = 6 * m.inBarMs;
  const holdHasNoVoice = runwayKnown && (runwayMs === Infinity || runwayMs >= holdToMs);
  const headSparse = (() => {
    if (inWindowSung !== false) return false;
    const overall = m.inn.pace?.length
      ? m.inn.pace.reduce((sum, span) => sum + span.value, 0) / m.inn.pace.length : null;
    const head = paceMean(m.inn.pace, m.head.startMs, m.head.endMs);
    return overall != null && head != null && overall > 0 && head <= overall * SPARSE_HEAD_PACE_RATIO;
  })();
  const eligible: Partial<Record<StemBlendNewShape, boolean>> = {
    'held-vocal': keysAgree && outTailSung === true && holdHasNoVoice,
    'harmonic-sustain': keysAgree && headSparse,
    'loop-tighten': true,
    'drum-band-split': true,
    'filtered-exit': true,
  };
  // The incoming vocal runway read from the whole track: the instrumentals a
  // track measured as instrumental ([] → Infinity) are what the hold gate wants.
  const runwaySaysVoiceSoon = runwayKnown && Number.isFinite(runwayMs) && runwayMs <= INCOMING_VOICE_SOON_MS;
  const runwaySaysNoVoice = runwayKnown && (runwayMs === Infinity || runwayMs > INCOMING_VOICE_SOON_MS);

  const scores = new Map<StemBlendStyle, number>();
  for (const style of STEM_BLEND_BASE_STYLES) scores.set(style, 0);
  // Base shapes, from what was measured.
  if (outTailSung === true) scores.set('vocals-late', (scores.get('vocals-late') ?? 0) + 2);
  if (inWindowSung === true || runwaySaysVoiceSoon) {
    scores.set('vocals-late', (scores.get('vocals-late') ?? 0) + 1);
  }
  if (keysClash) scores.set('rhythm-late', (scores.get('rhythm-late') ?? 0) + 2);
  if (outTailSung === true && inWindowSung !== true) scores.set('rhythm-late', (scores.get('rhythm-late') ?? 0) + 1);
  if (keysAgree) scores.set('drums-late', (scores.get('drums-late') ?? 0) + 1);
  if (outTailSung === false) scores.set('drums-late', (scores.get('drums-late') ?? 0) + 1);
  if (runwaySaysNoVoice) scores.set('drums-late', (scores.get('drums-late') ?? 0) + 1);
  // New shapes, only when switched on and past their gate.
  for (const shape of enabled) {
    if (!eligible[shape]) continue;
    let score = 1;
    if (shape === 'held-vocal') score = 4;
    else if (shape === 'harmonic-sustain') score = 3;
    else if (shape === 'loop-tighten') {
      if (m.out.outro?.ending === 'cold') score += 1;
      if (outTailSung === false) score += 1;
    } else if (shape === 'drum-band-split') {
      if (runwaySaysNoVoice) score += 1;
    } else if (shape === 'filtered-exit') {
      if (keysClash) score += 1;
    }
    scores.set(shape, score);
  }

  // Sort by score desc, ties broken by the pair's hash rotation.
  const styles = [...scores.keys()];
  const offset = styles.length ? hashOrder(m.outId, m.inId, styles.length) : 0;
  const rotated = styles.map((_, i) => styles[(i + offset) % styles.length]);
  const ordered = rotated
    .map((style, i) => ({ style, score: scores.get(style) ?? 0, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(c => c.style);

  // Variety: never a third identical shape in a row.
  const lastTwo = (m.recentShapes ?? []).slice(-2);
  const banned = lastTwo.length === 2 && lastTwo[0] === lastTwo[1] ? lastTwo[0] : null;
  const style = ordered.find(s => s !== banned) ?? ordered[0];
  return { style, spec: builtinStemBlendSpec(style) };
}
