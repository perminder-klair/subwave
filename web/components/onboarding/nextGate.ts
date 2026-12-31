// The wizard's Next on a step that connects to something (the Brain's model,
// the Music step's Navidrome). A connection that does not work leaves the
// station silent with nothing on screen to say why, so Next first tests values
// that were not tested, and a failed test holds the step once, with its reason.
// Next again on the same values goes on: it can be fixed later in Settings, and
// setup must never be a dead end.
//
// A new router source (Jellyfin, Plex) has no going on: the save refuses one
// that does not answer, so its form stays until it does (steps.tsx). One that
// answers with no music in it holds once like the rest.

export type GateNext =
  | { kind: 'test' }
  | { kind: 'hold' }
  | { kind: 'go' };

/** `values` is the step's values as JSON; `tested` the values last tested,
 * `ok` that test's answer (null when none); `heldFor` the values Next last
 * held on. */
export function gateNext(values: string, tested: string | null, ok: boolean | null, heldFor: string | null): GateNext {
  if (tested !== values || ok === null) return { kind: 'test' };
  if (ok) return { kind: 'go' };
  return heldFor === values ? { kind: 'go' } : { kind: 'hold' };
}

/** Whether Next may act on a check it awaited (a connection test, or the DJ
 * Brain check): only while the step is still mounted and its values are the ones
 * the check started on. A Back during the wait unmounts the step, and an edit
 * makes the answer about other values; either way Next stands down, rather
 * than saving the old values and moving the wizard on from wherever it is. */
export function nextStillApplies(mounted: boolean, startedOn: string, valuesNow: string): boolean {
  return mounted && startedOn === valuesNow;
}
