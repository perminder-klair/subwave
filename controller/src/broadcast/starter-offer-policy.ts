// Which bundled starter sounds (deletable beds, effects and jingles) a station is
// given at boot. Each sidecar (beds.json, sfx.json, jingles.json) keeps an
// `offered` list: every starter the station has been given or already held.
//
//  - A starter not on the list is installed once, on a new station or a running
//    one, so a release that ships a new starter reaches every station.
//  - A starter on the list is never installed again, so one the operator
//    deleted stays deleted.
//  - A file already at the starter's path is the station's own (an earlier
//    install, or the operator's audio under that name): it is marked offered and
//    left as it is, never overwritten.
//  - An install that fails is not marked, so the next boot tries again.
//
// The list lives in the sidecar so a backup, a restore and a duplicated station
// carry it with the sounds it describes. A sidecar from before the list has
// none: its station is offered every starter it does not hold, once.

export type StarterStep = 'skip' | 'adopt' | 'install';

/** What to do with starter `name` given the station's `offered` list and whether its file exists. */
export function starterStep(name: string, offered: readonly string[], fileThere: boolean): StarterStep {
  if (offered.includes(name)) return 'skip';
  return fileThere ? 'adopt' : 'install';
}

/** A sidecar's `offered` value as a list of names; anything malformed reads as none. */
export function offeredList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((n): n is string => typeof n === 'string' && n.length > 0))];
}

/** The `offered` key to write back into a sidecar, or nothing when the list is empty. */
export function offeredField(list: readonly string[]): { offered?: string[] } {
  return list.length ? { offered: [...list] } : {};
}
