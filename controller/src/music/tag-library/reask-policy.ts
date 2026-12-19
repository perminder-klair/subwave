// Which tracks a forward tagging run asks the LLM about a second time, once its
// audio analysis has run.
//
// A forward run asks the LLM about its new tracks (mood tagging) BEFORE it
// measures them (the analysis steps), so a new track the model knows nothing
// about is asked with title, artist, album, year and genre alone, and an
// unknown 2026 release often comes back "could not tell" (#2283: left untagged,
// `untaggable_key` naming what was asked). The analysis then stores tempo, key
// mode and the vocal verdict, which the tagger's input carries as its `Sound:`
// part (#2281), so the question has changed and the next run would ask it
// again anyway. The run asks it once more itself, right after the analysis.
//
// A track is asked again only when all of these hold:
//   - it is in this run's new-track scope (the caller passes that list);
//   - it is still without moods: a track the spread or the LLM tagged since is
//     never traded for an answer that may be empty (an empty answer leaves the
//     row untagged, recordTagAnswer, so it would lose its spread moods);
//   - it carries an untaggable mark: a track never asked is not "could not
//     tell", and the next run's mood tagging takes it as usual;
//   - that mark no longer matches what the run would ask now. The match is the
//     tagger's own staleness rule (`tag-input.ts` `untaggableMarkHolds`, the
//     one `rememberedUntaggable` and the schedule's work count use), passed in
//     here, never restated: a track the analysis added nothing to (no reading,
//     or the same words) would get the same question and the same answer.
//
// Pure: the caller reads the rows and the marks. Pinned by
// scripts/tag-reask-policy.test.ts; the run itself by scripts/tag-reask-cli.test.ts.

export interface ReaskTrack {
  // The row has usable moods (`hasTags`).
  hasMoods: boolean;
  // Its untaggable mark, null when it has none.
  untaggableKey: string | null;
}

export function selectReask(
  scope: readonly string[],
  trackOf: (id: string) => ReaskTrack | null,
  markStillHolds: (id: string, key: string) => boolean,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of scope) {
    if (seen.has(id)) continue;
    seen.add(id);
    const t = trackOf(id);
    if (!t || t.hasMoods || t.untaggableKey == null) continue;
    if (markStillHolds(id, t.untaggableKey)) continue;
    out.push(id);
  }
  return out;
}
