// When the Dash shows Stop speech: while there is speech to stop, and whenever
// the station can't say. A hidden button must mean nobody is talking, never that
// a read failed.
export function showStopSpeech({ speechOnAir, answered, failed, noTrack }: {
  /** The controller's word; absent from one older than the field. */
  speechOnAir: boolean | undefined;
  /** The desk's read has landed at least once. */
  answered: boolean;
  /** Its latest read failed, so `speechOnAir` is old. */
  failed: boolean;
  /** No track is known to be on air, and the read is asked by track. */
  noTrack: boolean;
}): boolean {
  if (failed || noTrack) return true;
  return answered && speechOnAir !== false;
}
