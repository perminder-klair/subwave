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
