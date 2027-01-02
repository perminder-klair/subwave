// Finding a DJ's tracks in the library by name: for each one asked about, the
// library track it is (`sure`), up to three it may be (`likely`), or `missing`.
//
// The rule behind every choice here: A SURE MATCH IS NEVER THE WRONG
// RECORDING. A client saves a sure match without showing it, so any doubt makes
// it likely, and a likely one is the operator's to confirm.
//
// Sure needs the same title, the same acts and lengths within
// DURATION_SLACK_SEC (the station's one rule for copies of a recording,
// recording-dedupe.ts). The title is compared as a listener's request is folded
// (requestName, which keeps the vowel marks source-switch's identityText
// drops), less what a tag adds without naming another recording: "Original
// Mix", a remaster, a file type. Every other word counts, so a remix, a live
// take or an instrumental is never sure against the plain song, however well
// the lengths agree.
//
// The acts are every one credited, in any order, whether the artist or the
// title names them. One act in common is not enough: "Levitating" and
// "Levitating (feat. DaBaby)" are two recordings 0.7 s apart, and "Fire" is not
// "Earth, Wind & Fire".
//
// A title many albums share ("Intro", "Allegro") says too little by itself, so
// it is sure only on the album named.
//
// The asked tracks are indexed and the library is read past them, so the
// memory used is the crate's and not the library's. The scan reads the first
// few columns alone: the wide row is read only for the tracks answered.
//
// It reads. Nothing is stored, no model is called and the music server is not
// asked.

import * as db from './library-db.js';
import * as library from './library.js';
import * as blocklist from './blocklist.js';
import * as subsonic from './subsonic.js';
import { isReissueTitle } from './album-kind.js';
import { isVariousArtistsName, nameKey } from './recency.js';
import { BARE_GUEST_MARK, EDITION_LABEL, GUEST_MARK, NO_ACT } from './name-labels.js';
import { DURATION_SLACK_SEC } from './recording-dedupe.js';
import { requestName, requestTextSimilarity, transliterationBridges } from './request-normalize.js';
import type { TrackMatchAsk } from '../schemas/track-match.js';

/** How alike two titles or two acts are before one may be the other misspelt. */
export const NEAR_NAME = 0.75;
export const MAX_CANDIDATES = 3;
/** The longest the scan holds the controller's thread before it lets go. */
const SLICE_MS = 10;

// ── Reading a title and a credit ────────────────────────────────────────────

// Each stops at a bracket or a dash, so "X (feat. Y) (Remix)" and
// "X feat. Y - Live" keep the words that name another recording.
const FEATURED = [
  new RegExp(`[([]\\s*${GUEST_MARK}\\s+([^()[\\]]+)[)\\]]`, 'giu'),
  new RegExp(`\\s+(?:[-–—]\\s*)?${BARE_GUEST_MARK}\\s+((?:(?!\\s[-–—]\\s)[^()[\\]])+)`, 'giu'),
];
// What a tag adds to a title without naming another recording.
const SAME_TAKE = `(?:${EDITION_LABEL}`
  + '|original(?:\\s+(?:mix|version))?'
  + '|(?:\\d{4}\\s+)?digital(?:ly)?\\s+remaster(?:ed)?(?:\\s+(?:\\d{4}|version|edition))*'
  + '|\\d{4}|wav|mp3|flac|aiff?|m4a|(?:320|256|192|128)(?:\\s*kbps)?'
  + ')';
const SAME_TAKE_BRACKET = new RegExp(`[([]\\s*${SAME_TAKE}\\s*[)\\]]`, 'giu');
// After a dash a bare number is a title's own ("Movement - 1984").
const SAME_TAKE_TAIL = new RegExp(`\\s[-–—]\\s+(?!\\d+\\s*$)${SAME_TAKE}\\s*$`, 'iu');
const SAID_EXPLICIT = /[([]\s*explicit(?:\s+version)?\s*[)\]]|\s[-–—]\s+explicit(?:\s+version)?\s*$/iu;
const SAID_RADIO_EDIT = /[([]\s*radio\s+edit\s*[)\]]|\s[-–—]\s+radio\s+edit\s*$/iu;
const FILE_NUMBER = /^\s*(\d{1,2})\s*[-.]\s+(?=\S)/u;
const BRACKETS = /\s*[([][^()[\]]*[)\]]/gu;
const VERSION_WORD = '(?<![\\p{L}\\p{N}])(?:mix|remix|edit|version|live|acoustic|unplugged|instrumental|a ?cappella|acapella|dub|vip|bootleg|rework|extended|clean|demo|session|karaoke|cover)(?![\\p{L}\\p{N}])';
const NAMES_VERSION = new RegExp(VERSION_WORD, 'iu');
// A version named after a dash: "Song - Live at the Roxy", "Song - 2012 Mix".
const VERSION_TAIL = new RegExp(`\\s[-–—]\\s+[^-–—]*${VERSION_WORD}.*$`, 'iu');
// Titles an act uses again and again, as keyOf folds them: the parts of an
// album, a ripper's "Track 01", and a movement named by its tempo alone.
const SHARED_TITLE = /^(?:(?:\d+|[ivx]+) )?(?:(?:the )?(?:intro(?:duction)?|outro|interlude|skit|untitled|prelude|prologue|epilogue|reprise|overture|finale|opening|ending|credits|(?:(?:audio|hidden|bonus) ?)?track)(?: (?:\d+|[ivx]+))?|(?:allegro|allegretto|adagio|andante|andantino|largo|larghetto|lento|presto|prestissimo|vivace|moderato|menuet|menuetto|minuet|scherzo|rondo)(?: .*)?)$/u;
const DASH = /^(.+?)\s+[-–—]\s+(.+)$/u;
const ACT_JOIN = /\s+\/\s+|\s*[,;]\s*|\s+(?:&|\+|x|and|with|vs\.?|feat\.?|featuring|ft\.?|aka)\s+/iu;

const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim();

// A sharp or flat sign on a key's letter: requestName drops both, and "C# Minor"
// is not "C Minor".
const KEY_SIGN = /(?<![\p{L}\p{N}])([a-g])\s?([#♯♭])(?![\p{L}\p{N}])/giu;

// A name as it is compared. One with no letters or digits (";)", "!!!") is
// still a name, compared as it is spelt; the mark keeps it from meeting a word.
function keyOf(s: string): string {
  const name = requestName(s.replace(/&/g, ' and ').replace(KEY_SIGN, (_all, note: string, sign: string) => `${note} ${sign === '♭' ? 'flat' : 'sharp'} `));
  if (name) return name;
  const spelt = nameKey(s);
  return spelt && `\u0001${spelt}`;
}

/** One way to read a title and a credit. */
interface Reading {
  /** The title as compared: equal keys are one title. */
  title: string;
  /** The same less every bracket and version tail: equal under two titles, they
   *  are versions of one song. */
  song: string;
  /** Every act credited, and the whole credit: what finds a track. */
  acts: string[];
  /** Every act credited, in one order: equal when two tracks credit the same. */
  lineup: string;
  /** The whole credit alone. */
  credit: string;
  /** The file number in front of the title, when there is one. */
  number: number | null;
}

const namesNobody = (credit: string) => isVariousArtistsName(credit) || NO_ACT.has(requestName(credit));
const splitActs = (credit: string) => (namesNobody(credit) ? [] : credit.split(ACT_JOIN).filter(act => !namesNobody(act)).map(keyOf).filter(Boolean));
const actKeys = (credit: string) => (namesNobody(credit) ? [] : [...new Set([keyOf(credit), ...splitActs(credit)].filter(Boolean))]);

const withoutLabels = (title: string) => title.replace(SAME_TAKE_BRACKET, ' ').replace(SAME_TAKE_TAIL, '');

function readingOf(rawTitle: string, credit: string, number: number | null): Reading {
  const guests: string[] = [];
  let title = rawTitle;
  let alone = rawTitle;
  for (const pattern of FEATURED) {
    // "feat. Y Instrumental" names a version as well as a guest, and nothing
    // says where one ends, so the title keeps all of it.
    title = title.replace(pattern, (all, act: string) => {
      if (NAMES_VERSION.test(act)) return all;
      guests.push(act);
      return ' ';
    });
    alone = alone.replace(pattern, ' ');
  }
  // Never down to nothing: "(2007)" and "Explicit" are titles too.
  const kept = squeeze(withoutLabels(title)) || squeeze(rawTitle);
  const song = squeeze(withoutLabels(alone).replace(BRACKETS, ' ').replace(VERSION_TAIL, ''));
  return {
    title: keyOf(kept),
    song: keyOf(song || kept),
    acts: [...new Set([...actKeys(credit), ...guests.flatMap(actKeys)])],
    lineup: [...new Set([...splitActs(credit), ...guests.flatMap(splitActs)])].sort().join('\u0000'),
    credit: keyOf(credit),
    number,
  };
}

/** The ways to read one track: as tagged, and "Artist - Title" when the title
 *  holds both and the artist is empty or one of those named. */
export function readingsOf(track: { title: string; artist: string }): Reading[] {
  const spaced = track.title.replace(/_/g, ' ');
  const numbered = spaced.match(FILE_NUMBER);
  const number = numbered ? Number(numbered[1]) : null;
  const title = spaced.replace(FILE_NUMBER, '');
  const out = [readingOf(title, track.artist, number)];
  const both = title.match(DASH);
  if (both) {
    const named = actKeys(both[1]!);
    const tagged = actKeys(track.artist);
    if (!tagged.length || named.some(a => tagged.includes(a))) {
      out.push(readingOf(both[2]!, tagged.length ? `${both[1]} & ${track.artist}` : both[1]!, number));
    }
  }
  return out;
}

// ── Comparing ───────────────────────────────────────────────────────────────

export type LikelyReason = 'length' | 'no-length' | 'version' | 'title' | 'artist' | 'album' | 'explicit';

export interface Candidate {
  row: db.TrackName;
  reason: LikelyReason;
  score: number;
}

interface Found {
  sure: Map<string, { row: db.TrackName; reading: Reading }>;
  likely: Map<string, Candidate>;
}

// Rules a pair out without an edit distance. requestTextSimilarity scores at
// most 0.45 + 0.55 e, so NEAR_NAME needs an e of NEAR_EDIT, and e is at most the
// share of the longer name's letters that the two have in common.
const NEAR_EDIT = (NEAR_NAME - 0.45) / 0.55;
function couldBeNear(left: string, right: string): boolean {
  const a = left.replaceAll(' ', '');
  const b = right.replaceAll(' ', '');
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const needed = NEAR_EDIT * long.length - 1e-9;
  if (short.length < needed) return false;
  const spare = new Map<string, number>();
  for (let i = 0; i < short.length; i++) spare.set(short[i]!, (spare.get(short[i]!) ?? 0) + 1);
  let shared = 0;
  for (let i = 0; i < long.length; i++) {
    const n = spare.get(long[i]!);
    if (n) { shared++; spare.set(long[i]!, n - 1); }
  }
  return shared >= needed;
}

// Two scripts share no letters, and are compared by how one reads in the other.
const nearness = (a: string, b: string) =>
  (a && b && (transliterationBridges(a, b) || couldBeNear(a, b)) ? requestTextSimilarity(a, b) : 0);

/** The asked tracks, ready for library rows to be read past them. */
export class Crate {
  private readonly byTitle = new Map<string, Array<{ at: number; reading: Reading }>>();
  private readonly byAct = new Map<string, Array<{ at: number; reading: Reading }>>();
  private readonly found: Found[];

  constructor(private readonly asks: readonly TrackMatchAsk[]) {
    this.found = asks.map(() => ({ sure: new Map(), likely: new Map() }));
    asks.forEach((ask, at) => {
      for (const reading of readingsOf(ask)) {
        push(this.byTitle, reading.title, { at, reading });
        for (const act of reading.acts) push(this.byAct, act, { at, reading });
      }
    });
  }

  /** Read one library track past every track asked about. */
  offer(row: db.TrackName): void {
    if (!row.title) return;
    for (const reading of readingsOf({ title: row.title, artist: row.artist ?? '' })) {
      for (const ask of this.byTitle.get(reading.title) ?? []) this.sameTitle(ask.at, ask.reading, row, reading);
      for (const act of reading.acts) {
        for (const ask of this.byAct.get(act) ?? []) {
          if (ask.reading.title !== reading.title) this.sameAct(ask.at, ask.reading, row, reading);
        }
      }
    }
  }

  private sameTitle(at: number, ask: Reading, row: db.TrackName, got: Reading): void {
    const gap = gapOf(this.asks[at]!, row);
    if (ask.acts.some(a => got.acts.includes(a))) {
      if (ask.lineup !== got.lineup) this.likely(at, row, 'artist', 0.95, gap);
      // "1. Allegro" and "3. Allegro": the numbers may be the titles' own.
      else if (ask.number !== null && got.number !== null && ask.number !== got.number) this.likely(at, row, 'title', 0.95, gap);
      else if (gap !== null && gap <= DURATION_SLACK_SEC) this.found[at]!.sure.set(row.id, { row, reading: got });
      else this.likely(at, row, gap === null ? 'no-length' : 'length', 1, gap);
      return;
    }
    // No act to compare: the title alone, unless the lengths say otherwise.
    if (!ask.acts.length || !got.acts.length) {
      if (gap === null || gap <= DURATION_SLACK_SEC) this.likely(at, row, 'artist', 0.8, gap);
      return;
    }
    let near = 0;
    for (const a of ask.acts) for (const b of got.acts) near = Math.max(near, nearness(a, b));
    if (near >= NEAR_NAME) this.likely(at, row, 'artist', near * 0.95, gap);
  }

  private sameAct(at: number, ask: Reading, row: db.TrackName, got: Reading): void {
    const gap = gapOf(this.asks[at]!, row);
    if (ask.song === got.song) { this.likely(at, row, 'version', 0.8, gap); return; }
    const near = nearness(ask.title, got.title);
    if (near >= NEAR_NAME) this.likely(at, row, 'title', near * 0.95, gap);
  }

  // Lengths that agree count for more than how the name is written.
  private likely(at: number, row: db.TrackName, reason: LikelyReason, name: number, gap: number | null): void {
    const score = name + (gap === null ? 0 : gap <= DURATION_SLACK_SEC ? 0.25 : -Math.min(gap, 60) / 600);
    const { likely } = this.found[at]!;
    const had = likely.get(row.id);
    if (had && had.score >= score) return;
    likely.set(row.id, { row, reason, score });
    // A crate of one act's songs meets hundreds of near names: keep the best.
    if (likely.size > MAX_CANDIDATES * 8) {
      const best = ranked(likely).slice(0, MAX_CANDIDATES);
      likely.clear();
      for (const c of best) likely.set(c.row.id, c);
    }
  }

  /** What was found for each track asked about, in the order asked. */
  results(): Array<{ sure: Array<{ row: db.TrackName; reading: Reading }>; likely: Candidate[] }> {
    return this.found.map(f => ({
      sure: [...f.sure.values()],
      likely: ranked(f.likely).filter(c => !f.sure.has(c.row.id)).slice(0, MAX_CANDIDATES),
    }));
  }
}

function push<V>(map: Map<string, V[]>, key: string, value: V): void {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const gapOf = (ask: TrackMatchAsk, row: db.TrackName) =>
  (ask.durationSec && row.durationSec ? Math.abs(ask.durationSec - row.durationSec) : null);

const ranked = (likely: Map<string, Candidate>) =>
  [...likely.values()].sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1));

// ── The answer ──────────────────────────────────────────────────────────────

type MatchRow = ReturnType<typeof library.adminRow> & { blockedBy: blocklist.BlockRef | null };

export type TrackMatch =
  | { match: 'sure'; track: MatchRow; copies: number }
  | { match: 'likely'; candidates: Array<{ track: MatchRow; reason: LikelyReason; why: string }> }
  | { match: 'missing' };

const clock = (sec: number) => `${Math.floor(Math.round(sec) / 60)}:${String(Math.round(sec) % 60).padStart(2, '0')}`;

const namesAnAct = (title: string, artist: string) => readingsOf({ title, artist }).some(r => r.acts.length > 0);

function whyOf(reason: LikelyReason, ask: TrackMatchAsk, row: db.TrackName): string {
  switch (reason) {
    case 'length': return `Yours is ${clock(ask.durationSec!)}, the station's is ${clock(row.durationSec!)}`;
    case 'no-length': return ask.durationSec ? "The station doesn't know its length" : 'Your track has no length';
    case 'version': return 'The titles name different versions';
    case 'title': return 'The titles are written differently';
    case 'artist':
      if (!namesAnAct(ask.title, ask.artist)) return 'Your track has no artist';
      return namesAnAct(row.title ?? '', row.artist ?? '') ? 'The artists are credited differently' : 'The station has no artist for it';
    case 'album': return "Many albums have a track with this title, and the album doesn't settle which";
    case 'explicit': return "One is explicit and the other isn't";
  }
}

/** Finds each of `asks` in the library, in the order asked. */
export async function matchTracks(asks: readonly TrackMatchAsk[]): Promise<TrackMatch[]> {
  const crate = new Crate(asks);
  let since = performance.now();
  const breathe = async () => {
    if (performance.now() - since < SLICE_MS) return;
    await new Promise<void>(resolve => setImmediate(resolve));
    since = performance.now();
  };
  for await (const page of library.trackNameBatches()) {
    for (const row of page) {
      if (!subsonic.isStationArchive(row)) crate.offer(row);
      await breathe();
    }
    since = performance.now();
  }

  const results = crate.results();
  const ids = [...new Set(results.flatMap(r => (r.sure.length ? r.sure.map(s => s.row.id) : r.likely.map(c => c.row.id))))];
  const records = new Map<string, db.TrackRecord>();
  for (let i = 0; i < ids.length; i += 50) {
    for (const rec of db.getTracksByIds(ids.slice(i, i + 50))) records.set(rec.id, rec);
    await breathe();
  }
  const bitRates = db.bitRatesByIds(results.flatMap(r => (r.sure.length > 1 ? r.sure.map(s => s.row.id) : [])));
  const trackOf = (rec: db.TrackRecord): MatchRow => ({ ...library.adminRow(rec), blockedBy: blocklist.hitOf(rec) });

  return results.map((found, at): TrackMatch => {
    const ask = asks[at]!;
    const likelyOf = (list: ReadonlyArray<{ row: db.TrackName; reason: LikelyReason }>): TrackMatch => {
      const candidates = list.slice(0, MAX_CANDIDATES).flatMap(({ row, reason }) => {
        const rec = records.get(row.id);
        return rec ? [{ track: trackOf(rec), reason, why: whyOf(reason, ask, row) }] : [];
      });
      return candidates.length ? { match: 'likely', candidates } : { match: 'missing' };
    };
    let copies = found.sure.filter(s => records.has(s.row.id)).sort(copyOrder(ask, bitRates));
    if (!copies.length) return likelyOf(found.likely);
    if (copies.some(s => SHARED_TITLE.test(s.reading.title))) {
      const onAlbum = copies.filter(s => sameAlbum(ask.album, s.row.album));
      if (onAlbum.length !== 1) return likelyOf(copies.map(s => ({ row: s.row, reason: 'album' })));
      copies = onAlbum;
    }
    if (advisoriesDiffer(ask, copies, records)) return likelyOf(copies.map(s => ({ row: s.row, reason: 'explicit' })));
    return { match: 'sure', track: trackOf(records.get(copies[0]!.row.id)!), copies: copies.length };
  });
}

type Copy = { row: db.TrackName; reading: Reading };

// Every copy is the recording asked for; this is only which one to use: the
// title as written, the credit as written, the album, the length, the plain
// edition, then the better file.
function copyOrder(ask: TrackMatchAsk, bitRates: ReadonlyMap<string, number>) {
  const title = keyOf(ask.title);
  const credit = keyOf(ask.artist);
  const album = keyOf(ask.album);
  const rank = ({ row, reading }: Copy): number[] => [
    keyOf(row.title ?? '') === title ? 0 : 1,
    credit && reading.credit === credit ? 0 : 1,
    album && keyOf(row.album ?? '') === album ? 0 : 1,
    gapOf(ask, row) ?? 0,
    isReissueTitle(row.album) ? 1 : 0,
    -(bitRates.get(row.id) ?? 0),
  ];
  return (a: Copy, b: Copy) => {
    const ra = rank(a), rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
    return a.row.id < b.row.id ? -1 : 1;
  };
}

// The same album, whatever edition: "X (Deluxe Edition)" is X.
function sameAlbum(asked: string, held: string | null): boolean {
  const plain = (album: string) => keyOf(album.replace(BRACKETS, b => (isReissueTitle(b) ? '' : b)));
  const key = plain(asked);
  return key !== '' && key === plain(held ?? '');
}

// Whether the track asked for and the copies found are not all explicit or all
// clean. A copy's own tag is believed before its title; a radio edit is the
// clean one when anything else here is explicit.
function advisoriesDiffer(ask: TrackMatchAsk, copies: readonly Copy[], records: ReadonlyMap<string, db.TrackRecord>): boolean {
  const said = (title: string | null) => (SAID_EXPLICIT.test(title ?? '') ? 'explicit' : SAID_RADIO_EDIT.test(title ?? '') ? 'clean' : null);
  const all = [said(ask.title), ...copies.map(c => records.get(c.row.id)!.explicitStatus ?? said(c.row.title))];
  return new Set(all.filter(Boolean)).size > 1;
}
