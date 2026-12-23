import type { StationState } from '../../../lib/types';

/** The elapsed time the deck draws: whole seconds for a viewer who asked for
 *  reduced motion, so the playhead steps once a second instead of gliding. */
export function deckElapsedSeconds(liveElapsedSeconds: number, reducedMotion: boolean) {
  return reducedMotion ? Math.floor(liveElapsedSeconds) : liveElapsedSeconds;
}

/** Keep the waveform still while the marker travels from 25% to 75% of its 60-second view.
 *  While the marker is being dragged, `heldSeconds` keeps the view it was grabbed in, so the
 *  waveform can't turn its page under the hand; the marker may then run from 5% to 95%. */
export function waveformSnapPosition(elapsedSeconds: number, heldSeconds?: number) {
  const elapsed = Math.max(0, elapsedSeconds);
  const held = heldSeconds != null && elapsed >= heldSeconds - 12 && elapsed <= heldSeconds + 42;
  const snappedSeconds = held ? heldSeconds : Math.floor(elapsed / 30) * 30;
  return { snappedSeconds, playheadPercent: 25 + (elapsed - snappedSeconds) / 30 * 50 };
}

/** Keep the outgoing source visible through the crossfade after the next item is stamped. */
export function finishedTrackSpan(startedAt: number, nextStartedAt: number, sourceSpan: number, overlapSec = 0) {
  if (!(startedAt > 0) || !(nextStartedAt > startedAt) || !(sourceSpan > 0)) return Math.max(0, sourceSpan);
  return Math.min(sourceSpan, (nextStartedAt - startedAt) / 1000 + Math.max(0, overlapSec));
}

/** Track rows overlap by their outgoing crossfade so the next marker stays on its air time. */
export function trackLayoutSpan(span: number, overlapSec = 0) {
  return Math.max(0, span - Math.max(0, overlapSec));
}

/** Stem transition metadata changes at incoming entry, inside the rendered clip. */
export function stemTransitionWindow(
  stem: { kind: 'stem-beats' | 'stem-blend'; durationSec: number; incomingAtSec: number; clipAiredAt?: string; incomingAiredAt?: string; markerOffsetSec?: number; forecastOffsetSec?: number },
  forecastAt: number | undefined,
  leadMs: number,
) {
  const liveClip = Date.parse(stem.clipAiredAt ?? '');
  const liveEntry = Date.parse(stem.incomingAiredAt ?? '');
  // The queue forecast is the start of the rendered file. An observed
  // incoming entry is a different boundary inside that file.
  const listenerDelay = Math.max(0, leadMs);
  const startAt = Number.isFinite(liveClip) ? liveClip + listenerDelay
    : Number.isFinite(liveEntry) ? liveEntry + listenerDelay - (stem.markerOffsetSec ?? stem.incomingAtSec) * 1000
    : forecastAt == null ? undefined : forecastAt - (stem.forecastOffsetSec ?? 0) * 1000;
  if (startAt == null || !Number.isFinite(startAt) || !(stem.durationSec > 0)) return null;
  return { startAt, endAt: startAt + stem.durationSec * 1000,
    confirmed: Number.isFinite(liveClip) || Number.isFinite(liveEntry) };
}

/** The forecast is live-edge time; the deck follows the listener's buffer. */
export function queuedTransition(state: StationState, currentId: string | undefined, leadMs: number) {
  const next = state.upcoming[0];
  if (!currentId || !next?.subsonic_id || next.subsonic_id === currentId) return null;
  // During listener buffering, /state can already describe a different pair.
  if (state.current?.subsonic_id && state.current.subsonic_id !== currentId) return null;
  const liveAt = Date.parse(next.airsAt ?? '');
  if (!Number.isFinite(liveAt)) return null;
  const label = state.nextTransition?.trim();
  return {
    airedAt: liveAt + Math.max(0, Number.isFinite(leadMs) ? leadMs : 0),
    label: label || 'Transition pending',
    armed: !!label,
  };
}

/** Rendered clips have their own file origin. Beat ticks still use the song clock. */
export function segmentOffsets(sourceIn: number, clip?: 'entry' | 'lead', entrySeconds = 0) {
  if (clip === 'entry') return { fileStart: 0, gridStart: sourceIn - entrySeconds };
  if (clip === 'lead') return { fileStart: 0, gridStart: sourceIn };
  return { fileStart: sourceIn, gridStart: sourceIn };
}

/** A stored reading (the loudness curve, or the 25 ms levels on the `rms`
 *  scale) comes as a fixed number of bars across the track, so the desk
 *  fills them out to its bar spacing; decoded sample peaks need no filling. */
export function storedWaveformScale(scale: string | undefined) {
  return scale === 'loudness' || scale === 'rms';
}

// Match the 100 ms spacing of decoded peaks, with extra samples on wide
// displays. Interpolation fills bar positions without adding audio detail.
export function displayWaveformPeaks(peaks: ArrayLike<number>, durationSec: number, pxPerSec: number): Float32Array {
  const count = peaks.length;
  const bars = Math.ceil(durationSec * Math.max(10, 2 * pxPerSec / 5));
  if (count < 2 || bars <= count) return Float32Array.from(peaks);
  return Float32Array.from({ length: bars }, (_, i) => {
    const position = Math.max(0, Math.min(count - 1, (i + 0.5) * count / bars - 0.5));
    const left = Math.floor(position);
    const fraction = position - left;
    return peaks[left]! + ((peaks[Math.min(left + 1, count - 1)] ?? 0) - peaks[left]!) * fraction;
  });
}
