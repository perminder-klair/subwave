// A guard re-pick offered exactly one candidate has nothing to choose between.
// The controller takes it without a model call. Asking anyway buys nothing and
// has a cost: the tool-less recovery strategy (llm/internal/strategy/object.ts)
// forces no-think JSON, so a model that cannot see a choice reasons inside the
// `reason` field, and the album guard's "choose a DIFFERENT album" prompt
// confuses it when the one candidate already is from a different album.
//
// Pure, so the shape of the answer is unit-pinned (sole-candidate.test.ts).

import { creditedNote, creditedTrack, isEnglishNote, type PickNoteLanguage } from './pick-reason-language.js';

export const SOLE_CANDIDATE_NOTE = 'the only candidate left after the artist and album spacing rules';

type Track = { id?: unknown; title?: unknown; artist?: unknown };

export type SoleCandidatePick = {
  id: string;
  reason: string;
  musicalReason: string;
  transition: null;
  /** Marks the answer as controller-made, so the guard's log can say so. */
  soleCandidate: true;
};

// The only entry of `alt`, as a pick object, or null when `alt` holds any other
// number of candidates. The note names the track and says why in English, so
// the pick-note checks (agenticSelectionReason) keep it as it is. Another
// language gets an empty note, which those checks turn into the language-neutral
// credit, never English copy.
export function soleCandidatePick(alt: Map<string, Track>, language: PickNoteLanguage = null): SoleCandidatePick | null {
  if (alt.size !== 1) return null;
  const [[id, track]] = [...alt.entries()];
  const reason = isEnglishNote(language) ? creditedNote(creditedTrack(track, language), SOLE_CANDIDATE_NOTE, language) : '';
  return { id: String(id), reason, musicalReason: '', transition: null, soleCandidate: true };
}
