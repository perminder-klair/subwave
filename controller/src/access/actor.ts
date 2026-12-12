// Who is making the admin request in hand (S6): the admin password, or a named
// operator token. Set by middleware/auth.ts for the rest of the request, so a
// press can name its sender in the admin booth log (operator-lines.ts) without
// every route passing it along. Absent on a station with no admin gate.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { TokenScope } from '../schemas/access.js';

export type Actor = { kind: 'admin' } | { kind: 'token'; id: string; name: string; scopes: TokenScope[] };

const store = new AsyncLocalStorage<Actor>();

export function runAs<T>(actor: Actor, fn: () => T): T {
  return store.run(actor, fn);
}

export function currentActor(): Actor | undefined {
  return store.getStore();
}

/** The token's name for the admin booth log, or undefined for the password. */
export function actorName(): string | undefined {
  const a = store.getStore();
  return a?.kind === 'token' ? a.name : undefined;
}
