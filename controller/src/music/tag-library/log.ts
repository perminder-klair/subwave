// The tagging phases' one-line messages, through the run log (../run-log.ts): a
// warning or an error is a problem (said once, listed in the run's summary), the
// rest a detail line under the step that is running.
//
// Part of the tag-library/ split - see ../tag-library.ts for main().

import type { TaggerEventKind } from '../tagger-progress.js';
import * as runlog from '../run-log.js';

export function logEvent(kind: TaggerEventKind, text: string): void {
  if (kind === 'warning' || kind === 'error') runlog.problem(kind, text);
  else runlog.note(text);
}
