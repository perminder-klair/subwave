// Who a show can be announced with ahead of its airing. A Sub/Show that draws
// its host or guests per episode still stores a persona: the schema needs one,
// so it is whoever was first in the list, and naming that DJ to listeners is
// wrong. What is on air now has its real cast on /now-playing and /state.

interface StoredCast {
  personaId?: unknown;
  guestPersonaIds?: unknown;
  generation?: { mode?: unknown; hostMode?: unknown; guestMode?: unknown } | null;
}

/** The stored cast, less whatever is only decided per episode: '' for a random
 *  host (the field stays a string for existing clients), no guests for a random
 *  or switched-off roster. */
export function announcedCast(show: StoredCast): { personaId: string; guestPersonaIds: string[] } {
  const perEpisode = show.generation?.mode === 'generated' ? show.generation : null;
  return {
    personaId: perEpisode?.hostMode === 'random' || typeof show.personaId !== 'string' ? '' : show.personaId,
    guestPersonaIds: (perEpisode && perEpisode.guestMode !== 'fixed') || !Array.isArray(show.guestPersonaIds)
      ? [] : show.guestPersonaIds.filter((id): id is string => typeof id === 'string'),
  };
}
