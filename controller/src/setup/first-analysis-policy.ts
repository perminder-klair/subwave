// Whether finishing setup arms the station's first analysis run, and what an
// armed one does on each try.
//
// A new station analyses nothing until someone asks: scheduled tagging is off
// by default (`tagger.auto`). So it went on air with no bpm, key or intro for
// any track, and with no loudness curve, which is what the operator desk, the
// Library preview and a listener's player draw a track's waveform from. The
// first completed setup arms one analysis run, whole-file included even where
// the lane is off (music/whole-file-switch.ts), so the library fills in from the
// start.
//
// Only a new station arms it. `setupCompletedAt` alone cannot say so: only the
// web wizard writes it, so a station set up through env vars, the CLI or a
// release before the wizard has none, and its operator's "Run the wizard
// again" would otherwise start an hours-long whole-file read of a library that
// was analysed long ago. So the catalogue must also hold no analysed row (none
// at all, on a station that has never walked its library). A re-run of the
// wizard on a station that finished it once is the operator changing a
// setting, and the Library page starts any later run.
//
// An armed run stays armed until it starts: finishing setup can find the
// single-flight slot taken or the analyzer not up yet (a fresh stack starts it
// beside the controller), and a run started then would be the station's one
// chance spent on nothing. It is disarmed without a start only when there is
// nothing left for it to do: the catalogue gained analysed rows some other way
// (the operator ran an analysis first), or the station turned out hosted.

export interface FirstAnalysisArmInput {
  /** `setupCompletedAt` before this save: set means setup was finished once. */
  completedBefore: string | null | undefined;
  /** The setup status after this save: a station still missing its music
   * source has nothing to analyse. */
  needsSetup: boolean;
  /** A hosted station's box agent owns its heavy work. */
  hosted: boolean;
  /** Rows with an analysis (bpm) in the catalogue; null when the library DB
   * could not be read. */
  analysedRows: number | null;
}

export function armsFirstAnalysis(i: FirstAnalysisArmInput): boolean {
  if (i.completedBefore || i.needsSetup || i.hosted) return false;
  // An unread catalogue arms: every try reads it again before anything starts,
  // and an analysed one disarms there.
  return i.analysedRows === null || i.analysedRows === 0;
}

export interface FirstAnalysisTryInput {
  needsSetup: boolean;
  hosted: boolean;
  analysedRows: number | null;
  /** A tagger, analysis or reconcile run holds the single-flight slot. */
  running: boolean;
  /** The analyzer answered a probe (sidecar or local worker). */
  analyzerReachable: boolean;
}

export type FirstAnalysisHold = 'library' | 'music' | 'busy' | 'analyzer';
export type FirstAnalysisStep =
  | { act: 'start' }
  | { act: 'hold'; reason: FirstAnalysisHold }
  | { act: 'disarm'; reason: 'analysed' | 'hosted' };

export function firstAnalysisStep(i: FirstAnalysisTryInput): FirstAnalysisStep {
  if (i.hosted) return { act: 'disarm', reason: 'hosted' };
  if (i.analysedRows === null) return { act: 'hold', reason: 'library' };
  if (i.analysedRows > 0) return { act: 'disarm', reason: 'analysed' };
  if (i.needsSetup) return { act: 'hold', reason: 'music' };
  if (i.running) return { act: 'hold', reason: 'busy' };
  if (!i.analyzerReachable) return { act: 'hold', reason: 'analyzer' };
  return { act: 'start' };
}

// What the booth log says while a try holds: once per reason, not every try.
export function firstAnalysisHoldLine(reason: FirstAnalysisHold): string {
  switch (reason) {
    case 'library': return 'First library analysis waiting: the library database could not be read';
    case 'music': return 'First library analysis waiting: the station has no music source';
    case 'busy': return 'First library analysis waiting: another tagging or analysis run is going';
    case 'analyzer': return 'First library analysis waiting: the analyzer is not reachable yet';
  }
}
