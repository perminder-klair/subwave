// The words tags put round a name without naming anything new: one list for
// every matcher that compares names (request-match.ts, track-match.ts). Each
// matcher keeps its own patterns, because where a label may stand, and what
// losing it proves, differ between them. Sources, not RegExps, so each can be
// set inside a longer pattern.

/** A mastering or edit label on a title: "2017 Remaster", "Radio Edit". */
export const EDITION_LABEL = '(?:(?:\\d{4}\\s+)?remaster(?:ed)?(?:\\s+(?:\\d{4}|version|edition))*|radio\\s+edit|single(?:\\s+version)?|album\\s+version|explicit(?:\\s+version)?)';

/** What introduces a guest inside a bracket or after a dash. */
export const GUEST_MARK = '(?:feat\\.?|featuring|ft\\.?)';
/** The same in running text, where it needs the dot, so "The Feat of Clay"
 *  keeps its title. */
export const BARE_GUEST_MARK = '(?:feat\\.|ft\\.|featuring)';

/** Credits that name nobody, as requestName folds them. */
export const NO_ACT: ReadonlySet<string> = new Set(['unknown', 'unknown artist']);
