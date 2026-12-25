// How long a Hot Mix track airs: its playable file span in OUTPUT seconds.
//
// The mixer's tempo stretch (radio.liq hot_mix_tempo, one soundtouch before
// `cross`) plays a track faster or slower than its file. An incoming track
// starts at the outgoing track's tempo for `holdSec` output seconds and glides
// back to its own over `glideSec`; on a split seam the outgoing track also
// ramps to `tempo` over its last bars. A track synced 3 % faster airs 3 %
// shorter over its stretched span, and the queue's clocks (playableSecOf,
// remainingSecOnAir, the running order) would time it by its file, so every
// forecast behind a Hot Mix seam would drift by the difference. The overlap
// itself is counted apart, at the seam: queue/pure.ts exitOverlapSec reads the
// planned lead (mixOut, safeOut) and seamStartSec takes it off.
//
// The rule is the mixer's own, replayed by music/hot-mix-seam.ts profileOf /
// outAt (the planner uses them to place the seam, so the forecast and the
// placement agree):
//   - the START stretch applies only when the track before it on the timeline
//     names this track's pair id (`mixOut.id === mixIn.id`, radio.liq
//     start_ok): a jingle, a removed partner or a re-ordered queue between
//     them leaves the track at its own tempo;
//   - the END stretch rides the track's own stamps whatever follows it.
// No stamps, or tempo 1 throughout, gives the file span back unchanged, so a
// station without Hot Mix times every track exactly as before.
import { outAt, profileOf, type EndStretch, type StartStretch } from '../music/hot-mix-seam.js';

export interface AirtimeItem {
  mixIn?: (StartStretch & { id: string }) | null;
  mixOut?: { id: string; end: EndStretch | null } | null;
}

// The start stretch the mixer will apply to ITEM, given the track before it.
export function startStretchOf(item: AirtimeItem | null | undefined, prev: AirtimeItem | null | undefined): StartStretch | null {
  const mixIn = item?.mixIn;
  if (!mixIn || !mixIn.id || prev?.mixOut?.id !== mixIn.id) return null;
  const { tempo, holdSec, glideSec } = mixIn;
  return { tempo, holdSec, glideSec };
}

// The end stretch on ITEM's own stamps.
export function endStretchOf(item: AirtimeItem | null | undefined): EndStretch | null {
  return item?.mixOut?.end ?? null;
}

const usableTempo = (t: unknown) => typeof t === 'number' && Number.isFinite(t) && t > 0;

// Output seconds a FILE span plays for under these stretches. Anything the
// profile cannot time (a non-finite or non-positive tempo, a span past what
// it can invert) keeps the file span: never a shorter or unknown forecast
// from a malformed stamp.
export function airSpanSec(fileSpanSec: number | null, start: StartStretch | null, end: EndStretch | null): number | null {
  if (fileSpanSec == null || !Number.isFinite(fileSpanSec) || fileSpanSec <= 0) return fileSpanSec;
  const s = start && usableTempo(start.tempo) && start.tempo !== 1 ? start : null;
  const e = end && usableTempo(end.tempo) && end.tempo !== 1 ? end : null;
  if (!s && !e) return fileSpanSec;
  const out = outAt(profileOf(s, e), fileSpanSec);
  return Number.isFinite(out) && out > 0 ? out : fileSpanSec;
}
