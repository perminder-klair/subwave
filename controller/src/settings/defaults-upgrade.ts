// Recommended defaults that an upgrade turns on for stations already running
// (an announced exception to "an upgrade is byte-identical", root CLAUDE.md).
//
// Changing a DEFAULTS entry reaches only a station that never saved: every
// save writes the whole settings object (settings.ts update()), so a station
// that has saved anything carries each of these as an explicit `false`. So the
// switch-on is a one-time step, recorded by `defaultsRevision` in
// settings.json:
//   - load() turns each listed setting on for a station whose stored revision
//     is below the one it lists, and composes the current revision;
//   - boot saves that once through update() (settings.ts
//     applyPendingDefaultsUpgrade), so settings.json and the mixer's files
//     (equalPowerCrossfade is read from one at mixer start) hold it;
//   - after that an operator who turns one off keeps it off: their save
//     writes `false` beside the current revision, and nothing flips it again.
//
// A revision's list never changes once released. A later recommendation is a
// new revision with its own list, so a station that took revision 1 gets only
// the new one.
//
// Voice levelling is deliberately not here (#2585 follow-up): it is on for a
// station that has never saved, and off where a save stored the operator's
// hand-calibrated voice mix, which is exactly what its DEFAULTS change does.

export type SettingPath = readonly [string, ...string[]];

export const DEFAULTS_UPGRADES: ReadonlyArray<{ revision: number; turnOn: readonly SettingPath[] }> = [
  {
    revision: 1,
    turnOn: [
      ['silenceTrim', 'enabled'],
      ['transitions', 'equalPowerCrossfade'],
      ['transitions', 'fadeAudibleEnd'],
      ['transitions', 'tailFromCurve'],
      ['embedding', 'audioEnergy', 'fillEmpty'],
    ],
  },
];

export const DEFAULTS_REVISION = Math.max(0, ...DEFAULTS_UPGRADES.map(u => u.revision));

/** The revision a stored settings.json records; 0 when absent or malformed. */
export function storedDefaultsRevision(stored: unknown): number {
  const v = (stored as { defaultsRevision?: unknown } | null)?.defaultsRevision;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
}

/** The settings a station at `revision` has yet to be switched on for. */
export function pendingTurnOn(revision: number): SettingPath[] {
  return DEFAULTS_UPGRADES.filter(u => u.revision > revision).flatMap(u => [...u.turnOn]);
}

/** Sets each path to `true` in the composed settings, creating no section: a
 * path whose parent is not an object is left alone. Mutates `composed`. */
export function applyTurnOn(composed: Record<string, unknown>, paths: readonly SettingPath[]): void {
  for (const path of paths) {
    let node: unknown = composed;
    for (const key of path.slice(0, -1)) {
      node = node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined;
    }
    if (node && typeof node === 'object') (node as Record<string, unknown>)[path[path.length - 1]] = true;
  }
}

/** The booth line boot writes once the upgrade is saved. Public words only. */
export function defaultsUpgradeLine(paths: readonly SettingPath[]): string {
  const names: Record<string, string> = {
    'silenceTrim.enabled': 'silence trim',
    'transitions.equalPowerCrossfade': 'equal-power crossfades (after the next mixer restart)',
    'transitions.fadeAudibleEnd': 'fade-outs cut where they go quiet',
    'transitions.tailFromCurve': 'track endings read from the whole-file loudness curve',
    'embedding.audioEnergy.fillEmpty': 'energy from the audio for tracks the tagger left without one',
  };
  const listed = paths.map(p => names[p.join('.')] ?? p.join('.'));
  return `Recommended settings turned on by this upgrade: ${listed.join('; ')}. Each can be turned off again in Settings, and stays off.`;
}
