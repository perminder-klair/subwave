// A token that moves when the Observatory's map may have changed, and not when
// a track merely airs. changeToken() moves on any commit, and on air every
// track start writes a plays row and every queued track a lyrics row, so a map
// keyed on it was read, sent and laid out again every few minutes on a station
// whose library had not changed.
//
// Counted by exception: a writer of a table the map never reads runs inside
// offMapWrite(), which takes its row changes back off this connection's count.
// So a writer nobody listed only costs a rebuild, never a stale map. Another
// connection's commits (tagger, analyzer, projection child) always move it.

import { getDbNonce, requireDb } from './handle.js';

let offMapChanges = 0;

function ownChanges(): number {
  return (requireDb().prepare('SELECT total_changes() AS c').get() as { c: number }).c;
}

export function offMapWrite<T>(write: () => T): T {
  const before = ownChanges();
  try {
    return write();
  } finally {
    offMapChanges += ownChanges() - before;
  }
}

export function mapToken(): string {
  const dataVersion = requireDb().pragma('data_version', { simple: true }) as number;
  return `${getDbNonce()}.${dataVersion}.${ownChanges() - offMapChanges}`;
}
