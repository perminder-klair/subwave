// When DJ Doc taps the glass: something real broke while nobody was looking.
// Pure, and by rule: the words are fixed, and no model is asked, because one of
// the things he taps for is the model being down. The worst one only.

import type { DoctorGlassNote } from '../../schemas/doctor-chat.js';

export interface GlassSignals {
  now: number;
  starve: { starved: boolean; since: number | null };
  /** When library.db was last found to be no longer the open file, or null. */
  libraryLostAt: number | null;
  holds: ReadonlyArray<{ target: string; kind: 'refused' | 'failing'; since: number }>;
  budget: { mode: string; day: string };
  report: { t: string; fail: number } | null;
}

/** A blip mends itself: the hold retries, and the emergency loop covers a gap. */
const STARVED_FOR_MS = 60_000;
const FAILING_FOR_MS = 5 * 60_000;
/** An older check says nothing about today. */
const REPORT_FRESH_MS = 24 * 60 * 60_000;

export function glassNote(s: GlassSignals): DoctorGlassNote | null {
  if (s.starve.starved && s.starve.since !== null && s.now - s.starve.since >= STARVED_FOR_MS) {
    return { id: `starved-${s.starve.since}`, text: 'The music ran out, and the emergency loop is on air.', ask: 'The music ran out. Why, and how do we get it back?' };
  }
  if (s.libraryLostAt !== null) {
    return { id: `library-${s.libraryLostAt}`, text: 'The library file on disk is not the one I have open. Take a backup before you restart anything.', ask: 'What happened to the library file, and what should I do?' };
  }
  const refused = s.holds.find((h) => h.kind === 'refused');
  if (refused) {
    return { id: `refused-${refused.target}-${refused.since}`, text: `The language model is turning us away (${refused.target}).`, ask: `Why is ${refused.target} refusing our calls, and how do I fix it?` };
  }
  const failing = s.holds.find((h) => h.kind === 'failing' && s.now - h.since >= FAILING_FOR_MS);
  if (failing) {
    return { id: `failing-${failing.target}-${failing.since}`, text: `The language model has stopped answering (${failing.target}).`, ask: `Why is ${failing.target} failing, and what does the station do meanwhile?` };
  }
  if (s.budget.mode === 'hard') {
    return { id: `budget-${s.budget.day}`, text: 'Today’s token budget is spent, so the DJ has stopped picking tracks.', ask: 'Today’s token budget is spent. What used it, and what are my options?' };
  }
  if (s.report && s.report.fail > 0) {
    const age = s.now - Date.parse(s.report.t);
    if (age >= 0 && age < REPORT_FRESH_MS) {
      return { id: `report-${s.report.t}`, text: `The last check found ${s.report.fail === 1 ? 'something broken' : `${s.report.fail} things broken`}.`, ask: 'What did the last check find broken, and what should I fix first?' };
    }
  }
  return null;
}
