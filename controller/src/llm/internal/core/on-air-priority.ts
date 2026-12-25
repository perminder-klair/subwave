// On-air calls come first on a model server two calls would share.
//
// Nothing else makes one LLM call yield to another: every on-air call is needed
// at a time the music sets. An operator's chat with DJ Doc is not, and on a
// homelab Ollama the two share one GPU, so a long answer could make a pick miss
// its seam. So a chat step waits while an on-air call runs on its server, and
// one that starts mid-answer cuts the step, which is written again afterwards
// (strategy/chat.ts).
//
// On-air means the catalogue's picks, speech and programme calls
// (schemas/llm-call-models.ts). Library tagging and the admin's own helpers are
// not: a tagging run keeps a call open for hours, and a chat that waited for it
// would never answer.
//
// Only a server the calls share counts (capabilities.ts sharesOneServer). A
// hosted provider answers them side by side.

import { LLM_CALL_KINDS } from '../../../schemas/llm-call-models.js';
import { activeGenerations, throwIfCancelled, watchGenerations } from './generation.js';

const ON_AIR_KINDS: ReadonlySet<string> = new Set(
  LLM_CALL_KINDS.filter((k) => k.group === 'picks' || k.group === 'speech' || k.group === 'programme')
    .flatMap((k) => [k.id, ...(k.aliases ?? [])]),
);

export function isOnAirKind(kind: string): boolean {
  return ON_AIR_KINDS.has(kind);
}

// An agent pick is several calls with a library search between them. A server
// quiet for less than this is still in the middle of one.
let settleMs = 1_500;
// How long one step waits for the air to clear, and how often one answer may be
// cut, before the operator is told to try again.
let maxWaitMs = 180_000;
export const MAX_YIELDS = 4;

/** Test seam: shorter clocks. No argument restores them. */
export function setOnAirClocksForTest(clocks?: { settleMs?: number; maxWaitMs?: number }): void {
  settleMs = clocks?.settleMs ?? 1_500;
  maxWaitMs = clocks?.maxWaitMs ?? 180_000;
}

export class OnAirBusyError extends Error {
  readonly code = 'ON_AIR_BUSY';
  constructor() {
    super('The DJ is using the model for the show right now');
    this.name = 'OnAirBusyError';
  }
}

export function onAirBusy(targetId: string): boolean {
  return activeGenerations().some((row) => row.targetId === targetId && isOnAirKind(row.kind));
}

/** Resolves once no on-air call has run on this server for the settle time.
 *  `onWait` is called once, only if there is a wait. */
export async function waitForClearAir(targetId: string, signal?: AbortSignal, onWait?: () => void): Promise<void> {
  throwIfCancelled(signal);
  if (!onAirBusy(targetId)) return;
  onWait?.();
  await new Promise<void>((resolve, reject) => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    const finish = (err?: Error) => {
      clearTimeout(settle);
      clearTimeout(limit);
      unwatch();
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    const look = () => {
      clearTimeout(settle);
      if (!onAirBusy(targetId)) settle = setTimeout(() => finish(), settleMs);
    };
    const onAbort = () => {
      try { throwIfCancelled(signal); } catch (err) { finish(err as Error); }
    };
    const limit = setTimeout(() => finish(new OnAirBusyError()), maxWaitMs);
    const unwatch = watchGenerations(look);
    signal?.addEventListener('abort', onAbort, { once: true });
    look();
  });
}

/** Aborts its signal the moment an on-air call starts on this server. `release`
 *  stops watching: a caller that has its answer keeps it. */
export function yieldToAir(targetId: string): { signal: AbortSignal; yielded: () => boolean; release: () => void } {
  const controller = new AbortController();
  const unwatch = watchGenerations(() => {
    if (!onAirBusy(targetId)) return;
    unwatch();
    controller.abort(new OnAirBusyError());
  });
  return { signal: controller.signal, yielded: () => controller.signal.aborted, release: unwatch };
}
