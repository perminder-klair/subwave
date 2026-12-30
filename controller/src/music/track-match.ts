// Finding a DJ's tracks in the library by name: for each one asked about, the
// library track it is (`sure`), up to three it may be (`likely`), or `missing`.
//
// The rule behind every choice here: A SURE MATCH IS NEVER THE WRONG
// RECORDING. A client saves a sure match without showing it, so any doubt makes
// it likely, and a likely one is the operator's to confirm.
//
// Sure needs the same title, an act in common and lengths within
// DURATION_SLACK_SEC (the station's one rule for copies of a recording,
// recording-dedupe.ts). The title is compared as a listener's request is folded
// (requestName, which keeps the vowel marks source-switch's identityText
// drops), less what a tag adds without naming another recording: a featured
// credit, "Original Mix", a remaster, a file type. Every other word counts, so
// a remix, a live take or an instrumental is never sure against the plain song,
// however well the lengths agree.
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
  /[([]\s*(?:feat\.?|ft\.?|featuring)\s+([^()[\]]+)[)\]]/giu,
  /\s+(?:[-–—]\s*)?(?:feat\.|ft\.|featuring)\s+((?:(?!\s[-–—]\s)[^()[\]])+)/giu,
];
// What a tag adds to a title without naming another recording.
const SAME_TAKE = '(?:'
  + 'original(?:\\s+(?:mix|version))?|album\\s+version|single\\s+version|radio\\s+edit|explicit(?:\\s+version)?'
  + '|(?:\\d{4}\\s+)?(?:digital(?:ly)?\\s+)?remaster(?:ed)?(?:\\s+(?:\\d{4}|version|edition))*'
  + '|\\d{4}|wav|mp3|flac|aiff?|m4a|(?:320|256|192|128)(?:\\s*kbps)?'
  + ')';
const SAME_TAKE_BRACKET = new RegExp(`[([]\\s*${SAME_TAKE}\\s*[)\\]]`, 'giu');
// After a dash a bare number is a title's own ("Movement - 1984").
const SAME_TAKE_TAIL = new RegExp(`\\s[-–—]\\s+(?!\\d+\\s*$)${SAME_TAKE}\\s*$`, 'iu');
const SAID_EXPLICIT = /[([]\s*explicit(?:\s+version)?\s*[)\]]|\s[-–—]\s+explicit(?:\s+version)?\s*$/iu;
const FILE_NUMBER = /^\s*\d{1,2}\s*[-.]\s+(?=\S)/u;
const BRACKETS = /\s*[([][^()[\]]*[)\]]/gu;
// A version named after a dash: "Song - Live at the Roxy", "Song - 2012 Mix".
const VERSION_TAIL = /\s[-–—]\s+[^-–—]*(?<![\p{L}\p{N}])(?:mix|remix|edit|version|live|acoustic|unplugged|instrumental|a ?cappella|acapella|dub|vip|bootleg|rework|extended|clean|demo|session|karaoke|cover)(?![\p{L}\p{N}]).*$/iu;
const DASH = /^(.+?)\s+[-–—]\s+(.+)$/u;
const ACT_JOIN = /\s+\/\s+|\s*[,;]\s*|\s+(?:&|\+|x|and|with|vs\.?|feat\.?|featuring|ft\.?|aka)\s+/iu;

const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim();

// A name as it is compared. One with no letters or digits (";)", "!!!") is
// still a name, compared as it is spelt; the mark keeps it from meeting a word.
function keyOf(s: string): string {
  const name = requestName(s.replace(/&/g, ' and '));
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
  /** Every act credited, and the whole credit. */
  acts: string[];
  /** The whole credit alone. */
  credit: string;
}

function actKeys(credit: string): string[] {
  if (isVariousArtistsName(credit)) return [];
  return [...new Set([keyOf(credit), ...credit.split(ACT_JOIN).map(keyOf)].filter(Boolean))];
}

function readingOf(rawTitle: string, credit: string): Reading {
  const guests: string[] = [];
  let title = rawTitle;
  for (const pattern of FEATURED) title = title.replace(pattern, (_all, act: string) => { guests.push(act); return ' '; });
  title = title.replace(SAME_TAKE_BRACKET, ' ').replace(SAME_TAKE_TAIL, '');
  // Never down to nothing: "(2007)" and "Explicit" are titles too.
  const kept = squeeze(title) || squeeze(rawTitle);
  return {
    title: keyOf(kept),
    song: keyOf(squeeze(kept.replace(BRACKETS, ' ').replace(VERSION_TAIL, '')) || kept),
    acts: [...new Set([...actKeys(credit), ...guests.flatMap(actKeys)])],
    credit: keyOf(credit),
  };
}

/** The ways to read one track: as tagged, and "Artist - Title" when the title
 *  holds both and the artist is empty or one of those named. */
export function readingsOf(track: { title: string; artist: string }): Reading[] {
  const title = track.title.replace(/_/g, ' ').replace(FILE_NUMBER, '');
  const out = [readingOf(title, track.artist)];
  const both = title.match(DASH);
  if (both) {
    const named = actKeys(both[1]!);
    const tagged = actKeys(track.artist);
    if (!tagged.length || named.some(a => tagged.includes(a))) {
      out.push(readingOf(both[2]!, track.artist ? `${both[1]} & ${track.artist}` : both[1]!));
    }
  }
  return out;
}

// ── Comparing ───────────────────────────────────────────────────────────────

export type LikelyReason = 'length' | 'no-length' | 'version' | 'title' | 'artist' | 'explicit';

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
      if (gap !== null && gap <= DURATION_SLACK_SEC) this.found[at]!.sure.set(row.id, { row, reading: got });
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

function whyOf(reason: LikelyReason, ask: TrackMatchAsk, row: db.TrackName): string {
  switch (reason) {
    case 'length': return `Yours is ${clock(ask.durationSec!)}, the station's is ${clock(row.durationSec!)}`;
    case 'no-length': return ask.durationSec ? "The station doesn't know its length" : 'Your track has no length';
    case 'version': return 'The titles name different versions';
    case 'title': return 'The titles are written differently';
    case 'artist':
      if (!ask.artist) return 'Your track has no artist';
      return row.artist ? 'The artists are written differently' : 'The station has no artist for it';
    case 'explicit': return 'One is explicit and one is clean';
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
    const copies = found.sure.filter(s => records.has(s.row.id)).sort(copyOrder(ask, bitRates));
    if (!copies.length) return likelyOf(found.likely);
    const doubt = doubtOf(ask, copies, records);
    if (doubt) return likelyOf(copies.map(s => ({ row: s.row, reason: doubt })));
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

// Why tracks that all pass for the one asked for still need a look: they
// differ in their advisory tag, or are by acts with nothing in common (a joint
// credit asked for, and each act has a song of that name and length).
function doubtOf(ask: TrackMatchAsk, copies: readonly Copy[], records: ReadonlyMap<string, db.TrackRecord>): LikelyReason | null {
  const tags = new Set(copies.map(c => records.get(c.row.id)!.explicitStatus).filter(Boolean));
  if (tags.size > 1 || (SAID_EXPLICIT.test(ask.title) && tags.has('clean'))) return 'explicit';
  const first = copies[0]!.reading.acts;
  return copies.every(c => c.reading.acts.some(a => first.includes(a))) ? null : 'artist';
}
