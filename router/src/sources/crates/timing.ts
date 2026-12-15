// How often the crates source goes back to its host, in one place so the tests
// can shorten it. Nothing but tests writes to this object.

export const timing = {
  /** A wholly live list is read again after this long. */
  refreshMs: 6 * 60 * 60_000,
  /** After a refresh that failed, how long the held library stands before the next try. */
  retryMs: 10 * 60_000,
  /**
   * Before any list has loaded, a failed load is not tried again on the next
   * call: every Subsonic request and controller poll would otherwise fetch the
   * crate file again. The wait grows with each failure, to the last step.
   */
  firstLoadBackoffMs: [15_000, 30_000, 60_000, 2 * 60_000, 5 * 60_000],
  /**
   * A live list sweeps the disk only this long after it loaded, and only if the
   * instance is still open then. A Test, or a Save the controller refuses, is a
   * throwaway instance closed within seconds of its probe, so it never sweeps.
   */
  sweepDelayMs: 2 * 60_000,
};
