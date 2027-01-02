// How much a presenter talks, and DJ mode. Both belong to a persona, not the
// station, so settings-map.ts has no row for them: this offers them by name.
//
// It saves the way the Personas page does, the whole roster through POST
// /settings, built from the roster as it is at the press. Nothing else about a
// persona can be changed here, and none of it is shown: a soul is a prompt.
// Registered in actions.ts.

import { z } from 'zod';
import * as settings from '../../settings.js';
import { PERSONA_FREQUENCIES } from '../../schemas/persona.js';
import type { ChatAction } from './actions.js';

type Frequency = (typeof PERSONA_FREQUENCIES)[number];
interface Dials { frequency: Frequency; djMode: boolean }
interface PresenterParams { id: string; before: Dials; after: Dials }

const roster = (): any[] => settings.get().personas ?? [];
const dialsOf = (p: any): Dials => ({ frequency: p.frequency, djMode: p.djMode === true });
const same = (a: Dials, b: Dials) => a.frequency === b.frequency && a.djMode === b.djMode;
const onOff = (v: boolean) => (v ? 'on' : 'off');
/** What they talk like on air: DJ mode adds a step (settings/persona.ts). */
const airs = (d: Dials) => settings.effectiveFrequency(d);

/** The roster as he may see it: names and the two dials, never a soul. */
export const presenterRows = () => roster().map((p) => {
  const d = dialsOf(p);
  return { name: p.name, talkFrequency: d.frequency, djMode: d.djMode, ...(airs(d) === d.frequency ? {} : { talksOnAirAs: airs(d) }) };
});

function presenterNamed(name: string): any {
  const wanted = name.trim().toLowerCase();
  const found = roster().filter((p) => String(p.name).trim().toLowerCase() === wanted);
  if (found.length === 1) return found[0];
  if (found.length) throw new Error(`There is more than one ${name}. The operator can change it on the Personas page.`);
  throw new Error(`Name one of these presenters: ${roster().map((p) => p.name).join(', ')}.`);
}

export const changePresenter: ChatAction<{ presenter: string; talkFrequency?: Frequency; djMode?: boolean }> = {
  hint: { name: 'change_presenter', needs: 'shows', words: ['presenter', 'persona', 'host', 'talk', 'chatty', 'quiet', 'silent', 'mode', 'less', 'more'], pages: ['personas'] },
  label: 'Working out the change',
  act: 'voice',
  risk: 'confirm',
  description: `Offer to change how much one presenter talks (talkFrequency: ${PERSONA_FREQUENCIES.join(', ')}) or to turn their DJ mode on or off. DJ mode makes them mix the songs, needs to be on for stem mixes, and makes them talk one step more. Use the name as the shows tool gives it, and only send what should change. A card shows the operator before and after, and nothing is saved until they press it.`,
  input: z.object({ presenter: z.string().min(1).max(120), talkFrequency: z.enum(PERSONA_FREQUENCIES).optional(), djMode: z.boolean().optional() }),
  async propose({ presenter, talkFrequency, djMode }) {
    const persona = presenterNamed(presenter);
    const before = dialsOf(persona);
    const after: Dials = { frequency: talkFrequency ?? before.frequency, djMode: djMode ?? before.djMode };
    if (same(before, after)) throw new Error(`${persona.name} already has talk frequency ${before.frequency} and DJ mode ${onOff(before.djMode)}.`);
    // The dry run: a roster the station would refuse never reaches a card.
    await settings.prepareUpdate({ personas: withDials(persona.id, after) });
    const step = airs(after) === after.frequency ? '' : ` With DJ mode on, ${persona.name} talks one step more: ${airs(after)}.`;
    return {
      title: `Change ${persona.name}`,
      detail: `Personas → ${persona.name}. It applies from the next time they speak or a song is picked.${step}`,
      params: { id: persona.id, before, after },
      changes: [
        ...(before.frequency === after.frequency ? [] : [{ label: 'Talk frequency', before: before.frequency, after: after.frequency }]),
        ...(before.djMode === after.djMode ? [] : [{ label: 'DJ mode', before: onOff(before.djMode), after: onOff(after.djMode) }]),
      ],
    };
  },
  async run({ id, before, after }: PresenterParams, station) {
    const persona = roster().find((p) => p.id === id);
    if (!persona) throw new Error('That presenter is gone.');
    if (!same(dialsOf(persona), before)) throw new Error(`${persona.name} has changed since. Ask me again for a fresh card.`);
    const { saved } = await station.send('POST', '/settings', { personas: withDials(id, after) });
    const kept = saved?.personas?.find((p: any) => p.id === id);
    if (!kept || !same(dialsOf(kept), after)) throw new Error(`The station kept ${persona.name} as they were.`);
    return `${persona.name} has talk frequency ${after.frequency} and DJ mode ${onOff(after.djMode)} now.`;
  },
};

const withDials = (id: string, dials: Dials) => roster().map((p) => (p.id === id ? { ...p, ...dials } : p));
