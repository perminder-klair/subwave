// What DJ Doc says in its speech bubble. Pure and picked by rule, never by the
// LLM: the bubble has to work when the LLM is the thing that's down. Pinned by
// doctor-lines.test.ts. Which face goes with it is doctor-mood.ts.

import type { PokePart } from '../booth-buddy/LiveBuddy';
import { RIG_PARTS, partCounts, type RigPartId, type RigState } from './doctor-rig';
import { countsOverall, type DoctorPageState } from './doctor-mood';

const partName = (id: RigPartId) => RIG_PARTS.find(p => p.id === id)?.name ?? 'The rig';
const lower = (name: string) => name.replace(/^The /, 'the ');
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const ON_THE_METER: Record<RigPartId, string> = {
  brain: 'Asking the brain a few easy ones…',
  crate: 'Flipping through the crate…',
  mix: 'Ear to the mix. Shh…',
  voice: 'Voice check. One two, one two…',
  extras: 'Tapping the extras to see what rattles…',
};

export interface DoctorTalk extends DoctorPageState {
  states: Record<RigPartId, RigState>;
  /** The part to fix first, once a report is in. */
  first: RigPartId | null;
  /** The part of the rig under the pointer or the keyboard. */
  pointed: RigPartId | null;
  /** The landing page's sample: no rundown below to click through to. */
  sample?: boolean;
}

/** The part being measured right now. */
export const onTheMeter = (states: Record<RigPartId, RigState>): RigPartId | null =>
  RIG_PARTS.find(p => states[p.id] === 'measuring')?.id ?? null;

function partLine(s: DoctorTalk, id: RigPartId): string {
  const name = partName(id);
  const c = partCounts(s.report, id);
  const more = s.sample ? '' : ' Click for the details.';
  switch (s.states[id]) {
    case 'fail':
      return `${name}: ${plural(c.fail, 'failure')}${c.warn ? ` and ${plural(c.warn, 'warning')}` : ''}.${more}`;
    case 'warn':
      return `${name}: ${plural(c.warn, 'warning')}.${more}`;
    case 'ok':
      return `${name} sounds clean.`;
    case 'skip':
      return `${name}: skipped, nothing to check.`;
    default:
      return `${name}: I haven't checked it yet.`;
  }
}

/** The line for the page as it stands: work first, then what's being pointed
 *  at, then the verdict. */
export function doctorLine(s: DoctorTalk): string {
  if (s.running) {
    const part = onTheMeter(s.states);
    return part ? ON_THE_METER[part] : 'Running the levels…';
  }
  if (s.reviewing) return 'Got the readings. Writing it up…';
  if (s.fixing) return 'On it. Hands off the faders.';
  if (s.failed) return "I couldn't get a reading. Give me another go.";
  if (s.pointed) return partLine(s, s.pointed);
  if (!s.report) return "Booth's open. Hit Let's go and I'll run the levels.";
  const { fail, warn } = s.report.counts;
  const start = s.first ? ` Start with ${lower(partName(s.first))}.` : '';
  switch (countsOverall(s.report.counts)) {
    case 'critical':
      return `Found ${plural(fail, 'failure')}.${start}`;
    case 'attention':
      return `Nothing broken, ${plural(warn, 'warning')}.${start}`;
    default:
      return 'Clean mix. Nothing to fix.';
  }
}

const POKES: Record<PokePart, readonly string[]> = {
  record: ['Easy on the vinyl.', 'Wicka-wicka.', "That's a first pressing, you know."],
  antenna: ['Boing.', 'I was picking something up there.', 'Reception was fine before that.'],
  face: ['Oi. Mind the glass.', "That's my good side.", 'Fingerprints. Great.'],
  body: ['That tickles.', 'Fresh coat. Careful.', 'I do the check-ups round here.'],
  platter: ['33 or 45?', 'Round we go.', 'Pitch it up.'],
  spin: ['Whoa. Which way is the booth?'],
};

/** What it says to a poke: the next line for that part, and a complaint once
 *  the poking gets silly. */
export function pokeLine(part: PokePart, streak: number): string {
  if (streak >= 6) return "OK, OK. I'm seeing two of you.";
  const lines = POKES[part];
  return lines[(streak - 1) % lines.length] ?? lines[0] ?? '';
}
