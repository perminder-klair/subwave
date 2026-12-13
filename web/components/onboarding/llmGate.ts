// The wizard's LLM step on Next. A model the station can't reach leaves the
// DJ silent and every pick to the fallback, with nothing on screen to say why,
// so Next first tests values that were not tested, and a failed test holds the
// step once, with its reason. Next again on the same values goes on: the
// model can be fixed later in Settings, and setup must never be a dead end.

export type LlmNext =
  | { kind: 'test' }
  | { kind: 'hold' }
  | { kind: 'go' };

/** `values` is the step's values as JSON; `tested` the values last tested,
 * `ok` that test's answer (null when none); `heldFor` the values Next last
 * held on. */
export function llmNext(values: string, tested: string | null, ok: boolean | null, heldFor: string | null): LlmNext {
  if (tested !== values || ok === null) return { kind: 'test' };
  if (ok) return { kind: 'go' };
  return heldFor === values ? { kind: 'go' } : { kind: 'hold' };
}

/** Whether Next may act on a check it awaited (the LLM test, or the DJ Brain
 * check): only while the step is still mounted and its values are the ones
 * the check started on. A Back during the wait unmounts the step, and an edit
 * makes the answer about other values; either way Next stands down, rather
 * than saving the old values and moving the wizard on from wherever it is. */
export function nextStillApplies(mounted: boolean, startedOn: string, valuesNow: string): boolean {
  return mounted && startedOn === valuesNow;
}
