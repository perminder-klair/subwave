// The one switch for stem transitions, `transitions.stemMixes` (#2661). The
// station decides for each pair, so there is nothing else to choose.
//
// The switches it replaced (stemsEnabled, stemsStyle, newStyleStemBlends,
// newStyleStemBeats, newStyleTempoMatch, stemBlends, pickTimeStems) are still
// in settings.json and still what the broadcast code reads, but they are only
// ever written from this one (`stemMixFields`), at load and at every save. So
// an older client that posts one changes nothing, and an older controller
// reading the file finds a consistent set.
//
// A settings.json from before the switch has no `stemMixes`, and
// `storedStemMixes` reads what it had:
//   - stems off, or no mix chosen          → off
//   - New Style with either mix on         → on (Stem Beats alone gets Stem Blend)
//   - Legacy with its blends on            → on, moved to this system
// A moved station also gets the whole-track beat grids the mixes are planned
// from, which Legacy never needed, and a note in the admin until it is
// dismissed. A New Style station keeps its own grids setting: grids it has
// turned off stay off, and its mixes stand down as before
// (broadcast/regular-stem-mode.ts newStyleStandDown).

/** Whether stem mixes may use Stem Beats, tried before Stem Blend. Out until its
 *  singers are kept apart as Stem Blend's are (`_vocal_swap` in
 *  stem_beats_audition.py): in eight of nine test pairs both sang over each
 *  other for 14 to 24 seconds, against under half a second for Stem Blend. */
const STEM_BEATS_IN_MIXES = false;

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

/** The replaced switches, as `stemMixes` sets them. */
export function stemMixFields(on: boolean) {
  return {
    stemsEnabled: on,
    stemsStyle: 'new-style' as 'legacy' | 'new-style',
    newStyleStemBlends: on,
    newStyleStemBeats: on && STEM_BEATS_IN_MIXES,
    newStyleTempoMatch: on,
    stemBlends: false,
    pickTimeStems: false,
  };
}
