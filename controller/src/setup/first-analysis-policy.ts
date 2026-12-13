// Whether finishing setup starts the station's first analysis run.
//
// A new station analyses nothing until someone asks: scheduled tagging is off
// by default (`tagger.auto`) and the whole-file pass is opt-in
// (ANALYZE_WHOLE_FILE). So it went on air with no bpm, key or intro for any
// track, and with no loudness curve, which is what the operator desk and the
// Library preview draw a track's waveform from. The first completed setup
// starts one analysis run, whole-file included, so the library fills in from
// the start. Only the first: a re-run of the wizard is the operator changing
// a setting, and the Library page starts any later run.

export interface FirstAnalysisInput {
  /** `setupCompletedAt` before this save: set means setup was finished once. */
  completedBefore: string | null | undefined;
  /** The setup status after this save: a station still missing its music
   * source has nothing to analyse. */
  needsSetup: boolean;
  /** A tagger, analysis or reconcile run holds the single-flight slot. */
  running: boolean;
  /** A hosted station's box agent owns its heavy work. */
  hosted: boolean;
}

export function startsFirstAnalysis(i: FirstAnalysisInput): boolean {
  return !i.completedBefore && !i.needsSetup && !i.running && !i.hosted;
}
