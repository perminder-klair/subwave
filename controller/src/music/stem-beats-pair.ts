import { createHash } from 'node:crypto';
import { hitOf } from './blocklist.js';
import { getTrack } from './library-db.js';
import { endingKeyFrom, openingKeyFrom, keyCompat, parseCamelot } from './mix.js';
import { cachedStemBeatsCues } from './whole-beat-grid.js';
import { liveStemBeatsTiming, planStemBeatsTempo, type StemBeatsTempoMode } from './stem-beats-tempo.js';

export function planStemBeatsPair(
  outgoingId: string, incomingId: string, occurrence = JSON.stringify([outgoingId, incomingId]),
) {
  if (!outgoingId || !incomingId || outgoingId === incomingId) return { outcome: 'unavailable' as const };
  const outgoing = cachedStemBeatsCues(outgoingId);
  const incoming = cachedStemBeatsCues(incomingId);
  if (!outgoing || !incoming) return { outcome: 'missing-cues' as const };
  const outCues = outgoing.cues.outgoing;
  const inCues = incoming.cues.incoming;
  if (!outCues.length || !inCues.length) return { outcome: 'no-cues' as const };
  const outGridDuration = outgoing.grid.durationMs / 1000;
  // Grid durations are rounded milliseconds. Use the last definite sample
  // so a complete recording cannot fail extraction for a sub-ms EOF overrun.
  const outDuration = (Math.floor((outgoing.grid.durationMs - 0.5) * 44.1) - 1) / 44_100;
  const inDuration = incoming.grid.durationMs / 1000;
  let tempoCompatible = false;
  const candidates = outCues.flatMap(outCue => inCues.flatMap(inCue => {
    if (!planStemBeatsTempo(outCue.bpm, inCue.bpm, true)) return [];
    tempoCompatible = true;
    const modes: StemBeatsTempoMode[] = Math.abs(outCue.bpm / inCue.bpm - 1) < 0.0001
      ? ['incoming-only'] : ['split', 'incoming-only'];
    for (const mode of modes) {
      const phraseEnd = outCue.phraseEndSeconds;
      const boundedCue = phraseEnd != null && phraseEnd <= outGridDuration + 0.001
        ? { ...outCue, phraseEndSeconds: Math.min(phraseEnd, outDuration) } : outCue;
      const fitted = liveStemBeatsTiming(boundedCue, inCue, outDuration, inDuration, mode);
      if (!fitted) continue;
      const rampStart = fitted.rampStartSeconds;
      if (rampStart != null) {
        const start = outgoing.grid.beatsMs.findIndex(at => at >= rampStart * 1000);
        const lastBeatMs = outgoing.grid.beatsMs[start + 23];
        if (start < 0 || lastBeatMs === undefined || lastBeatMs >= outCue.sourceSeconds * 1000) continue;
      }
      const { tempo, timing } = fitted;
      const rampEnd = timing.outgoingRamp?.endFrame
        ?? outCue.sourceSeconds * timing.sampleRate - timing.outgoingStartSample;
      const stretch = Math.max(Math.abs(tempo.outgoingRate - 1), Math.abs(tempo.incomingRate - 1));
      const alignment = Math.abs((timing.handoverFrame - rampEnd) / timing.sampleRate
        - inCue.sourceSeconds / tempo.incomingRate);
      return [{ outCue, inCue, tempo, timing, stretch, alignment }];
    }
    return [];
  })).sort((a, b) => a.stretch - b.stretch || a.alignment - b.alignment);
  const candidate = candidates[0];
  if (!candidate) return { outcome: tempoCompatible ? 'window-unavailable' as const : 'tempo-rejected' as const };

  const outTrack = getTrack(outgoingId);
  const inTrack = getTrack(incomingId);
  if (!outTrack || !inTrack || hitOf(outTrack) || hitOf(inTrack)) {
    return { outcome: 'unavailable' as const };
  }
  const outKey = endingKeyFrom(outTrack.keyRanges, outgoing.grid.durationMs, outTrack.musicalKey);
  const inKey = openingKeyFrom(inTrack.keyRanges, inTrack.musicalKey);
  // A saved queue occurrence keeps the same recipe across render retries.
  const slot = createHash('sha256').update(occurrence).digest()[0] & 7;
  const recipes = ['short-exchange', 'long-blend', 'drums-first', 'bass-swap',
    'long-blend', 'drums-first', 'short-exchange', 'bass-swap'] as const;
  const requestedStyle = recipes[slot]!;
  const incompatibleBass = requestedStyle === 'bass-swap'
    && parseCamelot(outKey) && parseCamelot(inKey) && keyCompat(outKey, inKey) === 0;
  const style = incompatibleBass ? 'short-exchange' as const : requestedStyle;
  const brightness = !incompatibleBass && (slot < 4 || slot === 7);
  return {
    outcome: 'ready' as const, style, brightness,
    timing: candidate.timing, tempo: candidate.tempo,
    outgoing: { trackId: outgoingId, revision: outgoing.revision, source: outgoing.grid.source, cue: candidate.outCue },
    incoming: { trackId: incomingId, revision: incoming.revision, source: incoming.grid.source, cue: candidate.inCue },
  };
}
