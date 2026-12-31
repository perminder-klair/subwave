type TrackStamp = { subsonic_id?: unknown; timestamp?: unknown; filename?: unknown; requestId?: unknown };
type OutputStamp = { subsonic_id?: unknown; startedAtMs?: unknown; filename?: unknown; requestId?: unknown; trackStartedAtMs?: unknown };

/** Use the final shared-mix timestamp only for the matching, newly emitted track. */
export function outputStartedAt(track: TrackStamp, output: OutputStamp): number | undefined {
  const { startedAtMs } = output;
  const metadataAtMs = Number(track.timestamp) * 1000;
  if (typeof track.subsonic_id !== 'string' || output.subsonic_id !== track.subsonic_id
    || (typeof output.filename === 'string' && output.filename !== track.filename)
    || typeof startedAtMs !== 'number' || !Number.isFinite(startedAtMs) || startedAtMs <= 0
    || !Number.isFinite(metadataAtMs)) return undefined;
  if (track.requestId && output.requestId) {
    // A jingle can separate source and mix marks by more than five seconds.
    // Request IDs are reused on mixer restart, so still reject a stale stamp.
    return track.requestId === output.requestId && Math.abs(startedAtMs - metadataAtMs) <= 180_000
      ? startedAtMs : undefined;
  }
  // Older broadcast images lack a request ID. Reject old stamps for a replay
  // of the same file using the source timestamp.
  if (Math.abs(startedAtMs - metadataAtMs) > 5000) return undefined;
  return startedAtMs;
}

export function outputTrackStartedAt(output: OutputStamp, physicalStart: number): number | undefined {
  const { trackStartedAtMs } = output;
  if (typeof trackStartedAtMs === 'number' && trackStartedAtMs > 0 && trackStartedAtMs <= physicalStart) {
    return trackStartedAtMs;
  }
}
