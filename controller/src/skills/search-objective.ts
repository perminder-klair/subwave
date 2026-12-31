// The optional search objective: one to three sentences on what a search is
// for, which Keenable's rerankers read beside the query (#2553). Retrieval
// still uses only the query; the objective only reorders what it finds.
//
// Who writes it: the CODE that makes the search, from facts it already holds
// (the on-air artist and title from the library, a fixed task description).
// Never the model as a tool input, and never text a listener wrote: Keenable
// logs objectives, so a listener's request text must not reach one. The
// request agent's identifyRequestedTrack therefore sends a fixed sentence.
//
// Only Keenable sends it. Every other provider's request is unchanged, and the
// dispatcher keys its cache on the normalised value so two objectives for one
// query never share an answer.
//
// Pure: no settings, no env.

// Keenable rejects an objective longer than this many code points (400).
export const SEARCH_OBJECTIVE_MAX = 1000;

// Trimmed, with line breaks and runs of whitespace folded to one space (the
// API asks for plain sentences without line breaks), capped at
// SEARCH_OBJECTIVE_MAX code points. Empty, blank or absent → undefined, so
// the field is left out of the request entirely.
export function searchObjective(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const folded = raw.replace(/\s+/gu, ' ').trim();
  if (!folded) return undefined;
  const points = Array.from(folded);
  if (points.length <= SEARCH_OBJECTIVE_MAX) return folded;
  return points.slice(0, SEARCH_OBJECTIVE_MAX).join('').trimEnd();
}
