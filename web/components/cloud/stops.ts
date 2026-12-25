import type { CloudCatalog, CloudPlan } from '@/lib/cloud';

// What /cloud knows about the plans, and the sums it does with them. Pure, so
// stops.test.ts can pin it. Numbers come from the brain's catalog
// (lib/cloud.ts); what is written here is only which parts each plan takes off
// the operator's hands, which the catalog doesn't say.

export type Part = 'records' | 'server' | 'brain' | 'voice';

/** The four parts of a station, in the order the ledger lists them. */
export const PARTS: { id: Part; name: string; job: string }[] = [
  { id: 'records', name: 'The records', job: 'The music it plays.' },
  { id: 'server', name: 'The server', job: 'The mixer, the stream, the updates.' },
  { id: 'brain', name: 'The brain', job: 'Picks the tracks, writes the links.' },
  { id: 'voice', name: 'The voice', job: 'Reads the links out.' },
];

export type StopId = 'self' | 'brain' | 'brain-voice' | 'base' | 'premium';

export type Stop = {
  id: StopId;
  name: string;
  /** Parts SUB/WAVE looks after at this stop. */
  ours: readonly Part[];
  /** Null on the free stop, and on every stop when the catalog can't be read. */
  plan: CloudPlan | null;
};

// Every tier this page can draw. The fallback names are only for a page served
// while the catalog is unreachable.
const TIERS: { id: Exclude<StopId, 'self'>; name: string; ours: readonly Part[] }[] = [
  { id: 'brain', name: 'Brain', ours: ['brain'] },
  { id: 'brain-voice', name: 'Brain Studio', ours: ['brain', 'voice'] },
  { id: 'base', name: 'Hosted', ours: ['records', 'server', 'brain', 'voice'] },
  { id: 'premium', name: 'Hosted Pro', ours: ['records', 'server', 'brain', 'voice'] },
];

/** The free station, then each plan on sale. A plan the catalog has dropped is
 *  dropped here; with no catalog at all, every plan stands without a price. */
export function buildStops(catalog: CloudCatalog | null): Stop[] {
  const self: Stop = { id: 'self', name: 'All yours', ours: [], plan: null };
  const sold = catalog ? [...catalog.brain, ...catalog.hosted] : [];
  const stops = TIERS.flatMap((t): Stop[] => {
    if (!catalog) return [{ ...t, plan: null }];
    const plan = sold.find((p) => p.tier === t.id);
    return plan ? [{ ...t, name: plan.name, plan }] : [];
  });
  return [self, ...stops];
}

/** How many crates of records to draw: one per `base` of storage, five at most. */
export function crateCount(storageGb: number | undefined, baseGb: number | undefined): number {
  if (!storageGb || !baseGb) return 1;
  return Math.min(5, Math.max(1, Math.round(storageGb / baseGb)));
}

const HOURS_IN_MONTH = 730;

/** A month's listening hours as listeners tuned in around the clock, to the
 *  nearest 50: the figure the portal's own pricing page gives. */
export const aroundTheClock = (listeningHours: number) =>
  Math.round(listeningHours / HOURS_IN_MONTH / 50) * 50;

/** Hours the DJ speaks in a 30-day month, to one decimal. */
export const talkHours = (minutesPerHour: number, hoursPerDay: number) =>
  Math.round(((minutesPerHour * hoursPerDay * 30) / 60) * 10) / 10;

// Extra voice hours stop at this many times a plan's own (subwave-brain
// OVERAGE_HARD_MULTIPLIER), so a price past it would be one nobody can pay.
const HARD_STOP = 4;

export type Verdict =
  | { kind: 'fits'; spare: number }
  | { kind: 'over'; over: number; usd: number | null }
  | { kind: 'beyond' };

/** Whether a plan's voice hours cover `need`, and what the rest would cost. */
export function judgeTalk(need: number, included: number, voiceHourUsd?: number): Verdict {
  if (need <= included) return { kind: 'fits', spare: Math.round((included - need) * 10) / 10 };
  if (need > included * HARD_STOP) return { kind: 'beyond' };
  const over = Math.round((need - included) * 10) / 10;
  return { kind: 'over', over, usd: voiceHourUsd ? Math.ceil(over * voiceHourUsd) : null };
}

/** What someone types, as the address it would make. The portal has the last
 *  word on a name (3 to 30 characters, a letter first, some names kept back);
 *  this only keeps what is shown to the same shape. */
export function toAddress(typed: string): string {
  return typed
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 30)
    .replace(/-+$/, '');
}
