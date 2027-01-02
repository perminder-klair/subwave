// Changing a station setting: he shows before and after, the operator presses.
//
// Only a row of settings-map.ts can be changed. The proposal is a dry run of the
// real save (settings.prepareUpdate), so a value the station would refuse, or
// would quietly repair, never reaches a card. A save can move more than it was
// asked to (stem mixes bring their beat grids with them), so the card lists every
// row the dry run moved, and the press refuses if that list is no longer true.
// Registered in actions.ts.

import { z } from 'zod';
import * as settings from '../../settings.js';
import type { ChatAction } from './actions.js';
import { SETTING_ROWS, readSetting } from './settings-map.js';
import type { SettingRow, SettingValue } from './settings-map.js';
import type { StationApi } from './station.js';

const patchFor = (key: string, value: SettingValue): Record<string, unknown> => key
  .split('.')
  .reduceRight<unknown>((inner, part) => ({ [part]: inner }), value) as Record<string, unknown>;

/** The model often sends "5" or "off" for a number or a switch. */
export function asTypeOf(current: SettingValue, value: SettingValue): SettingValue {
  if (typeof value === typeof current) return value;
  const text = String(value).trim().toLowerCase();
  if (typeof current === 'number' && text !== '' && typeof value === 'string' && Number.isFinite(Number(text))) return Number(text);
  if (typeof current === 'boolean' && ['on', 'true', 'yes'].includes(text)) return true;
  if (typeof current === 'boolean' && ['off', 'false', 'no'].includes(text)) return false;
  throw new Error(`This setting takes ${typeof current === 'boolean' ? 'on or off' : `a ${typeof current}`}, not ${JSON.stringify(value)}.`);
}

const shown = (v: SettingValue | undefined): string => (v === true ? 'on' : v === false ? 'off' : v === undefined || v === '' ? 'not set' : String(v));

function rowOf(key: string): SettingRow {
  const row = SETTING_ROWS.find((r) => r.key === key);
  if (!row) throw new Error('That is not a setting you can change. Read the station settings and use a key exactly as it is given.');
  return row;
}

interface Move { key: string; before: SettingValue | undefined; after: SettingValue | undefined }

/** Every row he can see that differs between two sets of settings, `first` on top. */
const movesBetween = (from: unknown, to: unknown, first: string): Move[] => SETTING_ROWS
  .map(({ key }) => ({ key, before: readSetting(from, key), after: readSetting(to, key) }))
  .filter((m) => m.before !== m.after)
  .sort((a, b) => Number(b.key === first) - Number(a.key === first));

const sameMoves = (a: readonly Move[], b: readonly Move[]) => a.length === b.length
  && a.every((m, i) => m.key === b[i]!.key && m.before === b[i]!.before && m.after === b[i]!.after);

/** What still stops stem mixes once the switch is on. The switch brings the beat
 *  grids and pair-aware transitions itself, so those are never in the way. */
const STEM_NEEDS: Record<string, (presenter: string) => string> = {
  separator: () => 'the heavy analyzer is not running',
  'quiet-only': () => '“Analyse only when nobody is listening” is on, which pauses the work they need',
  'dj-mode': (presenter) => `${presenter} is not in DJ mode`,
};

/** A switch that is on and does nothing is worse than one that is off, so the
 *  card says what is missing. A station that can't be asked adds nothing. */
async function stillMissing(key: string, after: SettingValue, station: StationApi): Promise<string> {
  if (key !== 'transitions.stemMixes' || after !== true) return '';
  const status = await station.get('/stems/status').catch(() => null);
  const checks: any[] = status?.checks ?? [];
  const gaps = checks
    .filter((c) => c.state === 'blocked' && STEM_NEEDS[c.id])
    .map((c) => STEM_NEEDS[c.id]!(status.presenter || 'The presenter on air'));
  return [
    gaps.length ? ` Nobody will hear one yet: ${gaps.join(', and ')}.` : '',
    checks.some((c) => c.id === 'separator' && c.state === 'unknown') ? ' The analyzer is not answering, so I can’t tell whether it is the heavy one.' : '',
  ].join('');
}

export const changeSetting: ChatAction<{ key: string; value: SettingValue }> = {
  hint: { name: 'change_setting', needs: 'station_settings', words: ['setting', 'change', 'set', 'turn', 'raise', 'lower', 'increase', 'decrease', 'switch', 'enable', 'disable', 'more', 'less'], pages: ['settings'] },
  label: 'Working out the change',
  act: 'mix',
  risk: 'confirm',
  description: 'Offer to change one station setting. Read station_settings first and give the key exactly as it came. A card shows the operator before and after, and nothing is saved until they press it.',
  input: z.object({ key: z.string().min(1).max(80), value: z.union([z.boolean(), z.number(), z.string().max(80)]) }),
  async propose({ key, value }, station) {
    const row = rowOf(key);
    const before = readSetting(settings.get(), key);
    if (before === undefined) throw new Error('This station has no value for that setting.');
    const wanted = asTypeOf(before, value);
    if (wanted === before) throw new Error(`${row.label} is already ${shown(before)}.`);
    const { saved, requiresRestart } = await settings.prepareUpdate(patchFor(key, wanted));
    const after = readSetting(saved, key);
    if (after !== wanted) throw new Error(`The station would not keep ${shown(wanted)} there; it would be ${shown(after)}.`);
    const moves = movesBetween(settings.get(), saved, key);
    return {
      title: `Change ${row.label}`,
      detail: `${row.where}${row.note ? ` (${row.note})` : ''}. ${requiresRestart ? 'It is saved now and takes effect once the mixer restarts.' : 'It takes effect as soon as it is saved.'}${await stillMissing(key, after, station)}`,
      params: { key, before, after, moves },
      changes: moves.map((m) => ({ label: rowOf(m.key).label, before: shown(m.before), after: shown(m.after) })),
    };
  },
  async run({ key, before, after, moves }: { key: string; before: SettingValue; after: SettingValue; moves: Move[] }, station) {
    const row = rowOf(key);
    const now = readSetting(settings.get(), key);
    if (now !== before) throw new Error(`${row.label} has changed since, and is ${shown(now)} now. Ask me again for a fresh card.`);
    const planned = await settings.prepareUpdate(patchFor(key, after));
    if (!sameMoves(moves, movesBetween(settings.get(), planned.saved, key))) {
      throw new Error(`Another setting that goes with ${row.label} has changed since. Ask me again for a fresh card.`);
    }
    const { saved, requiresRestart } = await station.send('POST', '/settings', patchFor(key, after));
    // A hosted station drops the keys its host manages, and still answers 200.
    if (readSetting(saved, key) !== after) throw new Error(`The station kept ${row.label} as it was.`);
    return `${row.label} is ${shown(after)} now.${requiresRestart ? ' The mixer needs a restart before listeners hear it.' : ''}`;
  },
};
