// The exact-request mark (#2528). searchLibrary sets it on an answer when the
// listener's own words ask to play one exact recording and that row is in the
// answer (`requestedRecording().asksToPlay`). The request agent's tool loop
// stops on it the way it stops on `done`, so the model cannot browse past the
// ask to a neighbour that suits the open pick better.
//
// The mark carries only the id. Whether that recording can air now is not the
// tool's to say: `runRequestViaAgent` asks the request cooldown and the queue
// once, the same check that refuses it, so the two can never disagree.
export interface ExactRequestMark {
  id: string;
}

export function readExactRequest(result: unknown): ExactRequestMark | null {
  if (!result || typeof result !== 'object' || !('exactRequest' in result)) return null;
  const mark = result.exactRequest;
  if (!mark || typeof mark !== 'object' || !('id' in mark) || typeof mark.id !== 'string' || !mark.id) return null;
  return { id: mark.id };
}

// The first mark in a run's flattened tool calls.
export function exactRequestIn(calls: Array<{ result?: unknown }> | null | undefined): ExactRequestMark | null {
  for (const call of calls || []) {
    const mark = readExactRequest(call?.result);
    if (mark) return mark;
  }
  return null;
}

// A stop condition: true once a finished step returned the mark.
export function exactRequestStop(steps: Array<{ toolResults?: Array<{ output?: unknown }> }> | null | undefined): boolean {
  return (steps || []).some((step) => (step.toolResults || []).some((row) => readExactRequest(row?.output)));
}

// What a run that stopped on the mark answers with when the model wrote no
// answer of its own: the request schema's shape, with the lines left for the
// request path's one speech call.
export function exactRequestAnswer(mark: ExactRequestMark) {
  return { kind: 'track' as const, id: mark.id, ack: '', intro: '' };
}

// Mark a searchLibrary answer (a bare list, or `{ tracks, note }`). A list
// stays a list for `requestLookups`: the mark rides as a property on it.
export function markExactRequest<T>(out: T, id: string): T {
  const tracks = Array.isArray(out) ? out
    : (out && typeof out === 'object' && 'tracks' in out && Array.isArray(out.tracks) ? out.tracks : null);
  if (!tracks || !tracks.some((row) => !!row && typeof row === 'object' && 'id' in row && row.id === id)) return out;
  const exactRequest: ExactRequestMark = { id };
  if (Array.isArray(out)) {
    Object.defineProperty(out, 'exactRequest', { value: exactRequest, enumerable: true });
    return out;
  }
  return { ...out, exactRequest };
}
