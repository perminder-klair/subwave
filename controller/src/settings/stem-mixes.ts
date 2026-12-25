// The one switch for stem transitions, `transitions.stemMixes` (#2661). The
// station decides for each pair, so there is nothing else to choose.
//
// It replaced seven (stemsEnabled, stemsStyle, newStyleStemBlends,
// newStyleStemBeats, newStyleTempoMatch, stemBlends, pickTimeStems). They are
// read here once, from a settings.json that has never held `stemMixes`, and
// nowhere else: the next save drops them, and a patch that names one is ignored.
//
// What `storedStemMixes` makes of such a file:
//   - stems off, or no mix chosen          → off
//   - New Style with either mix on         → on (both mixes, Stem Blend first)
//   - Legacy with its blends on            → on, moved to this system
// A moved station also gets the whole-track beat grids the mixes are planned
// from, which Legacy never needed, and a note in the admin until it is
// dismissed. A New Style station keeps its own grids setting: grids it has
// turned off stay off, and its mixes stand down as before
// (broadcast/regular-stem-mode.ts newStyleStandDown).

type Stored = Record<string, unknown> | null | undefined;

export function storedStemMixes(stored: Stored): { on: boolean; movedFromLegacy: boolean } {
  if (typeof stored?.stemMixes === 'boolean') return { on: stored.stemMixes, movedFromLegacy: false };
  if (!stored || stored.stemsEnabled === false) return { on: false, movedFromLegacy: false };
  if (stored.stemsStyle === 'new-style') {
    return { on: stored.newStyleStemBlends === true || stored.newStyleStemBeats === true, movedFromLegacy: false };
  }
  const legacy = stored.stemBlends === true;
  return { on: legacy, movedFromLegacy: legacy };
}
