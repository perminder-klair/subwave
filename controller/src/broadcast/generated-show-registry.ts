import type { GeneratedShowRecord } from '../schemas/show-preparation.js';

const generated = new Map<string, GeneratedShowRecord>();

export function restoreGeneratedShows(records: readonly GeneratedShowRecord[]): void {
  generated.clear();
  for (const record of records) generated.set(record.occurrence.id, record);
}

export function generatedShowAt(showId: string, at: number, source?: 'scheduled' | 'takeover', startsAt?: number): GeneratedShowRecord | null {
  for (const record of generated.values()) {
    if (record.occurrence.showId === showId
        && (!source || record.occurrence.source === source)
        && (startsAt == null || record.occurrence.startsAt === startsAt)
        && at >= record.occurrence.startsAt && at < record.occurrence.endsAt) return record;
  }
  return null;
}

interface EpisodeCast { hostPersonaId: string; guestPersonaIds: string[] }
let drawCast: (showId: string, at: number) => EpisodeCast | null = () => null;

/** Installed by show-preparation.ts, which settings must not import. */
export function setEpisodeCastDraw(draw: typeof drawCast): void { drawCast = draw; }

/** The cast of an episode with no record yet. Drawing it takes no model call, and
 *  the plan written later draws the same one, so a show whose plan is still to
 *  come (the first call in flight, or a closed gate) airs with its real host and
 *  not the placeholder its stored `personaId` holds. */
export function unplannedCastAt(showId: string, at: number): EpisodeCast | null { return drawCast(showId, at); }
