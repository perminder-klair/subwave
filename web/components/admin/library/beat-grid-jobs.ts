// The beat grid Backfill jobs the Library page can start, and the body each
// one POSTs to /library/beat-grids/backfill (BeatGridControls.tsx). Pure.
//
// `bar-lines` is the drop-only run (controller music/beat-grid-backfill.ts,
// kind `half-bar-drops`): it measures the half-bar drop and the kicks of grids
// already stored that want them, then the bar structure on the line they leave,
// and never measures a grid again. The route
// takes only a limit with it (or `trackIds`, one show's tracks say, which no
// button sends) and refuses anything else, so its body carries nothing more.

export type BeatGridJobChoice = 'prepare' | 'remeasure' | 'bar-lines';

export const BAR_LINES_JOB_LABEL = 'Place bar lines and measure bar structure';

export type BeatGridBackfillRequest =
  | { limit: number; refresh: boolean }
  | { limit: 0; refresh: true; retaggedOnly: true; refreshCues: true }
  | { limit: number; halfBarDropsOnly: true };

export function beatGridBackfillBody(choice: BeatGridJobChoice, limit: number, retagged = false): BeatGridBackfillRequest {
  if (retagged) return { limit: 0, refresh: true, retaggedOnly: true, refreshCues: true };
  if (choice === 'bar-lines') return { limit, halfBarDropsOnly: true };
  return { limit, refresh: choice === 'remeasure' };
}
