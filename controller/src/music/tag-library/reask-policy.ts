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
//   - the model could not tell it: this run asked and got no mood, or the run
//     held it back at the start because an earlier answer still stood. A mark
//     that was already stale for another reason (another model, a vocabulary or
//     metadata change) on a track the seed budget or the round cap left unasked
//     is not one of these: the next run's mood tagging takes it, so the second
//     ask never spends past those limits;
//   - it still carries its untaggable mark. Only a row without moods has one, so
//     a track the spread or the LLM tagged since is never traded for an answer
//     that may be empty (an empty answer leaves the row untagged,
//     recordTagAnswer, so it would lose its spread moods);
//   - that mark no longer matches what the run would ask now. The match is the
//     tagger's own staleness rule (`tag-input.ts` `untaggableMarkHolds`, the
//     one `rememberedUntaggable` and the schedule's work count use), passed in
//     here, never restated: a track the analysis added nothing to (no reading,
//     or the same words) would get the same question and the same answer.
//
// Pure: the caller reads the rows and the marks. Pinned by
// scripts/tag-reask-policy.test.ts; the run itself by scripts/tag-reask-cli.test.ts.

export function selectReask(
  scope: readonly string[],
  // Marked untaggable by this run, or held back from the LLM at its start.
  couldNotTell: ReadonlySet<string>,
  // The untaggable marks as they stand now; a row with moods has none.
  marks: ReadonlyMap<string, string>,
  markStillHolds: (id: string, key: string) => boolean,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of scope) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (!couldNotTell.has(id)) continue;
    const key = marks.get(id);
    if (key == null || markStillHolds(id, key)) continue;
    out.push(id);
  }
  return out;
}
