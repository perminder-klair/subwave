// What a Discogs album search means: which result is this album, what a reply
// is worth, and the tag list a match stores. Pure: music/discogs-tags.ts does
// the asking, this decides.
//
// Discogs files genres (a dozen broad ones: Electronic, Rock) and styles (a few
// hundred: New Wave, Post-Punk, Deep House) per release, and a master groups
// every pressing of one record. So the question is asked per ALBUM, never per
// song: one search answers every track of it. The master is preferred, since
// its styles are the record's, not one reissue's; a record Discogs has no
// master for (many singles and small-label LPs) is matched on a release.
//
// The artist is matched strictly, the title tolerantly. A wrong match writes
// another record's styles onto every track of the album, and a `tag`
// never-play rule then acts on them, so a result answers only when its artist
// is this album's artist (or Discogs' "Various" for a compilation). Titles
// drift more than credits: files say "Samba EP" where Discogs says "Samba",
// "Volume 3" where it says "Vol. 3", "Against X Remixes" where it says
// "Against X (The Remixes)". So both sides drop edition noise ("(Deluxe
// Edition)", "[2011 Remaster]", " - Expanded", "Disc 2") and trailing format
// words (EP, LP, Single, Remixes), and a title also answers when one side's
// words are all in the other's (at least two of them, covering half of the
// longer) or the two share three quarters of their words. An exact title wins
// over a close one, a master over a release. "&", "+" and "and" are one word
// ("Name & Friends" is Discogs' "Name + Friends"), and the query leaves that
// word out (discogsQueryText): the field search wants each word it is sent,
// so dropping one only widens what comes back for the matcher to check. A
// file that repeats the album's own artist after "by" ("Reworks by Name") is
// asked without it; "by" naming anyone else stays ("Stand By Me").
//
// A library often holds one or two tracks of an album: a cut from a
// compilation or a DJ mix, filed under the track's own artist, which no album
// search finds. For such a fragment (at most three tracks, a compilation flag,
// or a "Various" credit) a missed album falls back to the SONG: one search by
// the track's artist and title (`track=`), answered by that artist's own
// record of it, the earliest master, else the earliest release. It is asked
// once per artist of the fragment (pickTrackRecord), never for a full album
// that missed, whose tracks would each cost a request to learn what the album
// search already said.
//
// The verdict is what resumability rests on, like lastfm-tag-policy's: only a
// readable answer may stamp a row (a match, or no match = a settled miss).
// A refused token, a rate limit, a 5xx or a reply of unknown shape stamps
// nothing, so an outage never marks the library done.

import { artistKey } from './discogs.js';
import { enrichOwed } from './enrich-scope.js';
import { albumEraKey } from './era-album-key.js';
import { primaryArtist, stripTitleNoise } from './musicbrainz.js';

export type DiscogsSearchVerdict = 'answer' | 'refused' | 'rate-limited' | 'transient';

export function classifyDiscogsSearch(status: number, body: unknown): DiscogsSearchVerdict {
  if (status === 401 || status === 403) return 'refused';
  if (status === 429) return 'rate-limited';
  if (status < 200 || status >= 300) return 'transient';
  const results = (body && typeof body === 'object' ? (body as { results?: unknown }).results : undefined);
  return Array.isArray(results) ? 'answer' : 'transient';
}

export interface DiscogsSearchResult {
  id?: number | string;
  type?: string;
  title?: string;
  year?: string | number;
  genre?: unknown;
  style?: unknown;
}

// The album as a search: who and what to ask for. null when the row cannot be
// asked about (no album, no artist, or a placeholder album name).
export interface AlbumSearch {
  artist: string;
  title: string;
  various: boolean;
}

const VARIOUS = /^(various(\s+artists?)?|va|v\/a|v\.\s*a\.?)$/i;
const PLACEHOLDER_ALBUM = /^(unknown( album)?|\[?non[- ]album( tracks?)?\]?|singles?|\[?unknown\]?)$/i;

export function albumSearchFor(row: {
  artist?: string | null;
  albumArtist?: string | null;
  album?: string | null;
}): AlbumSearch | null {
  const album = (row.album ?? '').trim();
  const credited = ((row.albumArtist ?? '').trim() || (row.artist ?? '').trim());
  if (!album || !credited || PLACEHOLDER_ALBUM.test(album)) return null;
  const various = VARIOUS.test(credited);
  let title = cleanAlbumTitle(album);
  const unsigned = stripByArtist(title, [credited, (row.artist ?? '').trim()]);
  if (unsigned !== title) title = cleanAlbumTitle(unsigned) || title;
  if (!title) return null;
  return { artist: various ? 'Various' : primaryArtist(credited), title, various };
}

// "Title by Artist" -> "Title", only when the name after the last "by" is one
// of `artists` (or its first credited act), compared by artistKey: case,
// accents and a leading "The" aside. Never down to nothing ("By Name" stays).
const BY_TAIL = /^(.*\S)\s+by\s+(\S.*)$/i;
export function stripByArtist(title: string, artists: readonly string[]): string {
  const m = title.match(BY_TAIL);
  if (!m) return title;
  const head = m[1].replace(/\s*[-–—:,]$/, '').trim();
  const named = artistKey(m[2]);
  if (!head || !named) return title;
  const own = artists.filter(Boolean).flatMap(a => [artistKey(a), artistKey(primaryArtist(a))]);
  return own.includes(named) ? head : title;
}

// A name or title as the search sends it: "&", "+" and the word "and" left
// out, since Discogs files one record under any of the three. Never down to
// nothing.
const JOINING_WORD = /[&+]|(?<![\p{L}\p{N}])and(?![\p{L}\p{N}])/giu;
export function discogsQueryText(s: string): string {
  const out = s.replace(JOINING_WORD, ' ').replace(/\s+/g, ' ').trim();
  return out || s;
}

// Edition words that may follow " - " or sit in trailing brackets without
// changing which record it is.
const EDITION = /\b(remaster(ed)?|deluxe|edition|expanded|anniversary|bonus|reissue|re-issue|version|mono|stereo|special|collector'?s|legacy|definitive|super|disc|cd|lp|vinyl|digital)\b/i;
// Format words a file adds at the end that Discogs keeps in its format field.
const FORMAT_SUFFIX = /\s+(?:e\.?p\.?|l\.?p\.?|single|maxi(?:[- ]single)?|(?:the\s+)?remix(?:es)?|remixed)$/i;

export function cleanAlbumTitle(album: string): string {
  let t = (album ?? '').trim();
  for (;;) {
    let next = stripTitleNoise(t);
    // "Title - 2011 Remaster", "Title - Deluxe Edition"
    const dash = next.match(/^(.*\S)(?:\s+[-–—]|\s*:)\s+([^-–—:]+)$/);
    if (dash && EDITION.test(dash[2])) next = dash[1].trim();
    // "Title CD1", "Title Disc 2", "Title (Disc 2)" was taken by stripTitleNoise
    next = next.replace(/\s+(cd|disc|disk)\s*\d+$/i, '').trim();
    // "Samba EP", "Against X Remixes": never down to nothing.
    const bare = next.replace(FORMAT_SUFFIX, '').trim();
    if (bare) next = bare;
    if (!next || next === t) break;
    t = next;
  }
  return t;
}

// A title's words once folded: case, accents, "&"/"+"/"and", "Volume"/"Vol.",
// punctuation.
export function albumTitleWords(title: string): string[] {
  return cleanAlbumTitle(title)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[&+]/g, ' and ')
    .replace(/\bvolume\b|\bvol\b\.?/g, ' vol ')
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function albumTitleKey(title: string): string {
  return albumTitleWords(title).join('');
}

// How two album titles compare: 'exact' when their keys are equal, 'close'
// when one's words are all in the other's (at least two, covering half of the
// longer) or they share three quarters of their words, else null.
export function titleMatch(a: string, b: string): 'exact' | 'close' | null {
  const ka = albumTitleKey(a);
  const kb = albumTitleKey(b);
  if (!ka || !kb) return null;
  if (ka === kb) return 'exact';
  const wa = new Set(albumTitleWords(a));
  const wb = new Set(albumTitleWords(b));
  const [small, large] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  const shared = [...small].filter(w => large.has(w)).length;
  if (shared === small.size && small.size >= 2 && small.size * 2 >= large.size) return 'close';
  const union = new Set([...wa, ...wb]).size;
  return union && shared / union >= 0.75 ? 'close' : null;
}

function artistKeys(artist: string): Set<string> {
  return new Set([artistKey(artist), artistKey(primaryArtist(artist))].filter(Boolean));
}

// "Artist - Title" as Discogs writes a result; null for artist/label results.
function splitResult(r: DiscogsSearchResult): { artist: string; title: string } | null {
  const full = typeof r?.title === 'string' ? r.title : '';
  const cut = full.indexOf(' - ');
  return cut > 0 ? { artist: full.slice(0, cut), title: full.slice(cut + 3) } : null;
}

function byArtist(r: DiscogsSearchResult, wantArtists: Set<string>): boolean {
  const parts = splitResult(r);
  return !!parts && [...artistKeys(parts.artist)].some(k => wantArtists.has(k));
}

// The result that is this album: an exact title before a close one, a master
// before a release, each in Discogs' own relevance order. null when none
// qualifies.
export function pickAlbumMatch(results: readonly DiscogsSearchResult[], want: AlbumSearch): DiscogsSearchResult | null {
  const wantArtists = want.various ? new Set(['various']) : artistKeys(want.artist);
  if (!albumTitleKey(want.title) || wantArtists.size === 0) return null;
  const how = (r: DiscogsSearchResult) => (r?.id != null && byArtist(r, wantArtists)
    ? titleMatch(splitResult(r)!.title, want.title) : null);
  for (const level of ['exact', 'close'] as const) {
    for (const type of ['master', 'release']) {
      const hit = results.find(r => r?.type === type && how(r) === level);
      if (hit) return hit;
    }
  }
  return null;
}

// A song search's question: the track's own (first) artist and its title.
export interface TrackSearch {
  artist: string;
  title: string;
}

export function trackSearchFor(row: { artist?: string | null; title?: string | null }): TrackSearch | null {
  const artist = primaryArtist((row.artist ?? '').trim());
  const title = stripTitleNoise((row.title ?? '').trim());
  if (!artist || !title || VARIOUS.test(artist)) return null;
  return { artist, title };
}

// Whether a missed album falls back to its songs: the library holds only a
// fragment of it (a compilation or mix cut), see the header.
export const FRAGMENT_MAX_TRACKS = 3;
export function albumIsFragment(g: { trackCount: number; various: boolean; compilation: boolean }): boolean {
  return g.various || g.compilation || g.trackCount <= FRAGMENT_MAX_TRACKS;
}

// The record a song search answers with: the artist's own, the earliest master
// (the song's first record), else the earliest release; a result with no
// readable year counts after those with one. Never a "Various" compilation or
// another act's record.
export function pickTrackRecord(results: readonly DiscogsSearchResult[], want: TrackSearch): DiscogsSearchResult | null {
  const wantArtists = artistKeys(want.artist);
  if (wantArtists.size === 0) return null;
  const yearOf = (r: DiscogsSearchResult) => {
    const y = parseInt(String(r.year ?? ''), 10);
    return Number.isFinite(y) && y >= 1900 ? y : Infinity;
  };
  for (const type of ['master', 'release']) {
    const mine = results.filter(r => r?.type === type && r.id != null && byArtist(r, wantArtists));
    if (!mine.length) continue;
    return mine.reduce((best, r) => (yearOf(r) < yearOf(best) ? r : best));
  }
  return null;
}

// What a match stores: styles first, because they are what separates two
// records Discogs files under one genre, then genres; lower-cased, each once.
export function discogsTagList(result: Pick<DiscogsSearchResult, 'genre' | 'style'>): string[] {
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...strings(result.style), ...strings(result.genre)]) {
    const tag = raw.replace(/\s+/g, ' ').trim().toLowerCase();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

// Which tracks one search answers for: the album as its album artist credits
// it (the track artist on a row the walk has not given one), folded like the
// era review's key. Two acts' "Greatest Hits" stay two albums.
export function discogsAlbumKey(row: { artist?: string | null; albumArtist?: string | null; album?: string | null }): string {
  return albumEraKey((row.albumArtist ?? '').trim() || row.artist, row.album);
}

// The stored provenance of a match: "master/1234" or "release/5678".
export function discogsRefOf(result: DiscogsSearchResult): string {
  return `${result.type}/${result.id}`;
}

// Which search a stored answer came from (`discogs_via`). 'album': the album
// search answered (a match, or a settled miss of a full album), so it is the
// whole album's answer. 'track': the song search for one artist of a fragment
// (or a fragment track that could not be asked as a song), so it is that
// artist's answer only, and says the album search already missed.
export type DiscogsVia = 'album' | 'track';

// The artist a song search groups a fragment's tracks by
// (tag-library/discogs-tags-pass.ts answerDiscogsAlbum); '' when the track
// cannot be asked as a song.
export function discogsSongArtistKey(row: { artist?: string | null; title?: string | null }): string {
  const search = trackSearchFor(row);
  return search ? (artistKey(search.artist) || search.artist.toLowerCase()) : '';
}

// The stored answer a track of an already answered album takes without a
// request, or null when it has to be asked. An album-search answer is the
// whole album's, so any track takes it (the newest, when there are several).
// A song-search answer is one artist's record, so it goes only to a track of
// the same artist: a new track by another act on a compilation would
// otherwise take that act's styles, which a never-play `tag` rule then acts
// on. A row stamped before the kind was stored (`via` null) is trusted only
// like a song answer, since it may have been one.
export interface StoredDiscogsAnswer {
  artist?: string | null;
  title?: string | null;
  discogsTagsAt: string | null;
  discogsVia: DiscogsVia | null;
}
export function inheritedDiscogsAnswer<R extends StoredDiscogsAnswer>(
  track: { artist?: string | null; title?: string | null },
  album: readonly R[],
): R | null {
  const answered = album
    .filter((r) => r.discogsTagsAt)
    .sort((a, b) => String(b.discogsTagsAt).localeCompare(String(a.discogsTagsAt)));
  const whole = answered.find((r) => r.discogsVia === 'album');
  if (whole) return whole;
  const key = discogsSongArtistKey(track);
  if (!key) return null;
  return answered.find((r) => discogsSongArtistKey(r) === key) ?? null;
}

// Whether a run that re-enriches also asks Discogs again about the albums it
// already answered. Only a --re-enrich run with its own scope does (the CLI,
// usually with --limit). A --rescan re-enrich (the admin Re-scan tab's
// "Re-enrich metadata") covers every enriched track of the library, and
// re-asking Discogs there would add one or two requests per album at 60 a
// minute, hours on a large library, to a pass that re-fetches Last.fm tags
// and lyrics; it keeps the stored answers. Retag re-asks one album, and
// --discogs-backfill asks every album still without an answer.
export function discogsReAsks(run: { reEnrich: boolean; rescan: boolean }): boolean {
  return run.reEnrich && !run.rescan;
}

// Which tracks a tagging run looks up: the selection rule, decided here only
// (tag-library/discogs-tags-pass.ts discogsTagScope groups what it lets in).
//
// Automatically, only the tracks the run fetches details for anyway: its
// enrich scope's tracks not enriched before (enrich-scope.enrichOwed, the
// enrich step's own test), plus any an earlier run took in and got no answer
// for (`discogsDue`). So turning Discogs on adds no track to a run, whether
// Last.fm works or not: a track the library already enriched, with or without
// Last.fm tags, is never asked, stamped or written, and the embed and mood
// scopes see nothing new. Discogs is additive on those tracks while Last.fm
// works, and their only crowd tags while it does not; the rule is the same.
// The rest of the library is looked up only on request: Retag (the track's
// album), or a run started with --discogs-backfill (`backfill`), which takes
// every track still without an answer, as the pass did when it shipped.
export function discogsTrackInScope(
  row: { id: string; enrichedAt: string | null; discogsDue: boolean },
  run: { ids: ReadonlySet<string>; reEnrich: boolean; backfill: boolean },
): boolean {
  return run.backfill || row.discogsDue || (run.ids.has(row.id) && enrichOwed(row, run.reEnrich));
}
