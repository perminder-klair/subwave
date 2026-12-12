// The crowd tags a track carries: what other people file it under, from Discogs
// (its album's styles and genres, music/discogs-tags.ts) and Last.fm (what
// listeners tag the song or its act with, music/lastfm.ts). Each source keeps
// its own column, so turning one off or re-asking it never touches the other;
// every reader goes through this module and sees one list.
//
// The list is additive: Discogs first (lower-cased styles, then genres, as
// stored), then every Last.fm tag the row already held, each tag once by the
// fold the blocklist compares through (recency.nameKey). A never-play `tag`
// rule, a Musical Leaning or a search written against Last.fm's words keeps
// matching everything it matched, and Discogs can only add matches. A row with
// no Discogs tags reads exactly its Last.fm list, untouched, so a station that
// never turns Discogs on sees no change anywhere.
//
// Text surfaces (the tagger's evidence line, the dossier) keep the sources
// apart under their own labels, so a model knows a style from a listener's tag;
// crowdTagGroups gives them in the same order and with the same once-each rule.
// The embed text is not one of them: it carries Last.fm's list only
// (embeddings.formatTrackText), so turning Discogs on rebuilds no vector.

import { nameKey } from './recency.js';

export interface CrowdTagSource {
  lastfmTags?: readonly string[] | null;
  discogsTags?: readonly string[] | null;
}

export type CrowdTagLabel = 'Discogs' | 'Last.fm';

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

// The two sources, Last.fm minus what Discogs already said. With no Discogs
// tags the Last.fm group is the stored list as it is.
export function crowdTagGroups(t: CrowdTagSource | null | undefined): Array<{ label: CrowdTagLabel; tags: string[] }> {
  const discogs = strings(t?.discogsTags);
  const lastfm = strings(t?.lastfmTags);
  // No Discogs tags: the Last.fm list exactly as stored, so every surface
  // renders what it did before the source existed.
  if (discogs.length === 0) {
    return lastfm.length && Array.isArray(t?.lastfmTags) ? [{ label: 'Last.fm', tags: [...(t!.lastfmTags as string[])] }] : [];
  }
  const seen = new Set<string>();
  const once = (tags: string[]) => tags.filter((tag) => {
    const key = nameKey(tag);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const groups: Array<{ label: CrowdTagLabel; tags: string[] }> = [{ label: 'Discogs', tags: once(discogs) }];
  const rest = once(lastfm);
  if (rest.length) groups.push({ label: 'Last.fm', tags: rest });
  return groups;
}

// The one merged list every matcher reads (crowdTagGroups, flattened). null
// when the row has none, like the stored column.
export function crowdTags(t: CrowdTagSource | null | undefined): string[] | null {
  const out = crowdTagGroups(t).flatMap((g) => g.tags);
  return out.length ? out : null;
}
