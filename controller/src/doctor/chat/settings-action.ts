// Changing a station setting: he shows before and after, the operator presses.
//
// Only a row of settings-map.ts can be changed. The proposal is a dry run of the
// real save (settings.prepareUpdate), so a value the station would refuse, or
// would quietly repair, never reaches a card. Registered in actions.ts.

import { z } from 'zod';
import * as settings from '../../settings.js';
import type { ChatAction } from './actions.js';
import { SETTING_ROWS, readSetting } from './settings-map.js';
import type { SettingRow, SettingValue } from './settings-map.js';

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

export const changeSetting: ChatAction<{ key: string; value: SettingValue }> = {
  hint: { name: 'change_setting', needs: 'station_settings', words: ['setting', 'change', 'set', 'turn', 'raise', 'lower', 'increase', 'decrease', 'switch', 'enable', 'disable', 'more', 'less'], pages: ['settings'] },
  label: 'Working out the change',
  act: 'mix',
  risk: 'confirm',
  description: 'Offer to change one station setting. Read station_settings first and give the key exactly as it came. A card shows the operator before and after, and nothing is saved until they press it.',
  input: z.object({ key: z.string().min(1).max(80), value: z.union([z.boolean(), z.number(), z.string().max(80)]) }),
  async propose({ key, value }) {
    const row = rowOf(key);
    const before = readSetting(settings.get(), key);
    if (before === undefined) throw new Error('This station has no value for that setting.');
    const wanted = asTypeOf(before, value);
    if (wanted === before) throw new Error(`${row.label} is already ${shown(before)}.`);
    const { saved, requiresRestart } = await settings.prepareUpdate(patchFor(key, wanted));
    const after = readSetting(saved, key);
    if (after !== wanted) throw new Error(`The station would not keep ${shown(wanted)} there; it would be ${shown(after)}.`);
    return {
      title: `Change ${row.label}`,
      detail: `${row.where}${row.note ? ` (${row.note})` : ''}. ${requiresRestart ? 'It is saved now and takes effect once the mixer restarts.' : 'It takes effect as soon as it is saved.'}`,
      params: { key, before, after },
      changes: [{ label: row.label, before: shown(before), after: shown(after) }],
    };
  },
  async run({ key, before, after }: { key: string; before: SettingValue; after: SettingValue }, station) {
    const row = rowOf(key);
    const now = readSetting(settings.get(), key);
    if (now !== before) throw new Error(`${row.label} has changed since, and is ${shown(now)} now. Ask me again for a fresh card.`);
    const { saved, requiresRestart } = await station.send('POST', '/settings', patchFor(key, after));
    // A hosted station drops the keys its host manages, and still answers 200.
    if (readSetting(saved, key) !== after) throw new Error(`The station kept ${row.label} as it was.`);
    return `${row.label} is ${shown(after)} now.${requiresRestart ? ' The mixer needs a restart before listeners hear it.' : ''}`;
  },
};
