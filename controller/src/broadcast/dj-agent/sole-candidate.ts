// A guard re-pick offered exactly one candidate has nothing to choose between.
// The controller takes it without a model call. Asking anyway buys nothing and
// has a cost: the tool-less recovery strategy (llm/internal/strategy/object.ts)
// forces no-think JSON, so a model that cannot see a choice reasons inside the
// `reason` field, and the album guard's "choose a DIFFERENT album" prompt
// confuses it when the one candidate already is from a different album.
//
// Pure, so the shape of the answer is unit-pinned (sole-candidate.test.ts).

import { creditedNote, creditedTrack, isEnglishNote, type PickNoteLanguage } from './pick-reason-language.js';

// The rule that narrowed the candidates to one, named in the public note. The
// album guard also steps around the neighbouring artists, so its note names
// both rules; the artist guard knows nothing about albums, and the genre guard
// took the one candidate that breaks the run.
export type SoleCandidateRule = 'artist' | 'album' | 'genre';
export const SOLE_CANDIDATE_NOTES: Record<SoleCandidateRule, string> = {
  artist: 'the only candidate left after the artist spacing rule',
  album: 'the only candidate left after the artist and album spacing rules',
  genre: 'the only candidate that breaks the genre run',
};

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
// number of candidates. The note names the track and the guard's rule in English, so
// the pick-note checks (agenticSelectionReason) keep it as it is. Another
// language gets an empty note, which those checks turn into the language-neutral
// credit, never English copy.
export function soleCandidatePick(alt: Map<string, Track>, rule: SoleCandidateRule, language: PickNoteLanguage = null): SoleCandidatePick | null {
  if (alt.size !== 1) return null;
  const [[id, track]] = [...alt.entries()];
  const reason = isEnglishNote(language) ? creditedNote(creditedTrack(track, language), SOLE_CANDIDATE_NOTES[rule], language) : '';
  return { id: String(id), reason, musicalReason: '', transition: null, soleCandidate: true };
}
