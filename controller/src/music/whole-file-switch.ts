// Whether the whole-file analysis lane is on: every regular analysis run also
// measures loudness v2 (with the curve the waveform bars are drawn from) and
// edges for the tracks that need them (music/analyze.ts wholeFileBackfillPlan).
//
// One rule, read by the analysis pass, the Library overview and the admin
// toggle alike:
//   - ANALYZE_WHOLE_FILE set to an on or off word wins either way, so the
//     `=0` opt-out an operator puts in .env stays the last word;
//   - unset (or malformed), the Library toggle decides (settings.audio.wholeFile);
//   - neither says: on, the default since #2585.
//
// The admin toggle shows the env's word and is locked while it is set, so the
// page never offers a switch the env would overrule.
import { config } from '../config.js';
import * as settings from '../settings.js';

export type WholeFileSource = 'env' | 'setting' | 'default';

export interface WholeFileDecision {
  on: boolean;
  source: WholeFileSource;
}

export function decideWholeFile(env: boolean | null, stored: unknown): WholeFileDecision {
  if (env != null) return { on: env, source: 'env' };
  if (typeof stored === 'boolean') return { on: stored, source: 'setting' };
  return { on: true, source: 'default' };
}

function storedSetting(): unknown {
  try {
    return settings.get()?.audio?.wholeFile;
  } catch {
    return undefined;
  }
}

export function wholeFileDecision(): WholeFileDecision {
  return decideWholeFile(config.analyzer.wholeFile, storedSetting());
}

export function wholeFileWanted(): boolean {
  return wholeFileDecision().on;
}
