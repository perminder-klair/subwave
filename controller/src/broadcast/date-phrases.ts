// Stated calendar dates in the DJ's own aired lines, for prompt memory.
//
// Only the hourly time check is handed the full date (date-policy.ts). A line
// that stated it anyway, or the hourly check's own, would otherwise come back
// in the recap, the openers and the replayed session turns of every later
// prompt, and a model copies what it is shown as readily as what it is told:
// so prompt memory drops every SENTENCE that states a date
// (prompt-memory.ts promptMemoryText). The session file keeps the words that
// aired.
//
// What counts as a stated date, in any language the station speaks:
// - a month name next to a day of the month: "30 November", "November 30th",
//   "the 30th of November", "le 30 novembre", "30 Νοεμβρίου", "30 του
//   Νοέμβρη". Month names are CLDR's (calendarMonthNames: the stand-alone and
//   in-date forms of every locale the script-leak table knows), matched with
//   case and accents folded, plus the inflected forms that share a name's
//   first five letters ("Νοέμβριος", "Νοέμβρη", "listopadzie"). The day is
//   1–31 in digits with up to three letters of ordinal ending ("30th", "30ής",
//   "1er"), or an English ordinal word, at most one word away (an "of", "the",
//   "de", "του"). A digit beside a colon is a clock, not a day;
// - a numeric date: 30/11/2026, 30.11.26, 2026-11-30, 11月30日, 11월 30일.
// A month alone ("a grey November evening") or a weekday ("Monday") is not a
// date and stays. Biased towards keeping a line: a miss leaves a date the
// hourly check will repeat anyway, a false hit costs one sentence of memory,
// never anything on air.

import { knownLanguages } from '../util/script-leak-policy.js';

export interface DatePhrase { start: number; end: number; text: string }

// Case and accents off, the way month names are compared.
function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function supported(locale: string): string | null {
  try {
    const [canonical] = Intl.getCanonicalLocales(locale.replace(/_/g, '-'));
    if (!canonical) return null;
    return Intl.DateTimeFormat.supportedLocalesOf([canonical]).length ? canonical : null;
  } catch {
    return null;
  }
}

let months: ReadonlySet<string> | null = null;

/**
 * Every Gregorian month name ICU (CLDR) has for the languages the script-leak
 * table knows, plus English: the stand-alone form ("Νοέμβριος") and the form
 * used inside a date ("30 Νοεμβρίου"), folded. One word each; a name ICU gives
 * as several words or with digits ("tháng 11", "11月") is left to the numeric
 * date patterns. Built once.
 */
export function calendarMonthNames(): ReadonlySet<string> {
  if (months) return months;
  const out = new Set<string>();
  const locales = new Set<string>(['en']);
  for (const entry of knownLanguages()) {
    for (const code of entry.codes) {
      const locale = supported(code);
      if (locale) locales.add(locale);
    }
  }
  const add = (name: string | undefined) => {
    const f = fold(String(name ?? '').replace(/[.\u200f\u200e]/g, ''));
    if (f && /^[\p{L}\p{M}]+$/u.test(f)) out.add(f);
  };
  for (const locale of locales) {
    let standalone: Intl.DateTimeFormat;
    let inDate: Intl.DateTimeFormat;
    try {
      standalone = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC', calendar: 'gregory' });
      inDate = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC', calendar: 'gregory' });
    } catch {
      continue;
    }
    for (let m = 0; m < 12; m++) {
      const at = new Date(Date.UTC(2026, m, 15, 12));
      add(standalone.format(at));
      add(inDate.formatToParts(at).find((p) => p.type === 'month')?.value);
    }
  }
  months = out;
  return out;
}

const STEM = 5;
let stems: Map<string, number[]> | null = null;

function stemIndex(): Map<string, number[]> {
  if (stems) return stems;
  const map = new Map<string, number[]>();
  for (const name of calendarMonthNames()) {
    const chars = [...name];
    if (chars.length < STEM) continue;
    const key = chars.slice(0, STEM).join('');
    const list = map.get(key) ?? [];
    list.push(chars.length);
    map.set(key, list);
  }
  stems = map;
  return map;
}

// English month names that are also everyday words: a month only when written
// as one ("May", not "may").
const CAPITALISED_ONLY = new Set(['may', 'march']);

function isMonth(word: string): boolean {
  const folded = fold(word);
  if (CAPITALISED_ONLY.has(folded) && word[0] === word[0].toLowerCase()) return false;
  if (calendarMonthNames().has(folded)) return true;
  const chars = [...folded];
  if (chars.length < STEM) return false;
  const lengths = stemIndex().get(chars.slice(0, STEM).join(''));
  return !!lengths?.some((n) => Math.abs(n - chars.length) <= 3);
}

const ORDINAL_WORDS = new Set([
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth',
  'eighteenth', 'nineteenth', 'twentieth', 'thirtieth',
]);

const NUMERIC_DATES = [
  /\b\d{1,2}[./-]\d{1,2}[./-](?:\d{4}|\d{2})\b/g,
  /\b\d{4}-\d{1,2}-\d{1,2}\b/g,
  /\d{1,2}\s*月\s*\d{1,2}\s*[日号號]/g,
  /\d{1,2}\s*월\s*\d{1,2}\s*일/g,
];

interface Token { start: number; end: number; text: string; day: boolean; month: boolean }

export function findDatePhrases(text: string): DatePhrase[] {
  if (!text) return [];
  const found: DatePhrase[] = [];
  for (const re of NUMERIC_DATES) {
    for (const m of text.matchAll(re)) found.push({ start: m.index!, end: m.index! + m[0].length, text: m[0] });
  }
  const tokens: Token[] = [];
  for (const m of text.matchAll(/(\d+)([\p{L}ºª]*)|[\p{L}\p{M}]+/gu)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (m[1] !== undefined) {
      const n = Number(m[1]);
      const clock = text[start - 1] === ':' || text[start + m[1].length] === ':';
      tokens.push({ start, end, text: m[0], day: !clock && m[1].length <= 2 && n >= 1 && n <= 31 && [...m[2]].length <= 3, month: false });
    } else {
      tokens.push({ start, end, text: m[0], day: ORDINAL_WORDS.has(m[0].toLowerCase()), month: isMonth(m[0]) });
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i].month) continue;
    const near = [i - 2, i - 1, i + 1, i + 2].some((j) => tokens[j]?.day);
    if (near) found.push({ start: tokens[i].start, end: tokens[i].end, text: tokens[i].text });
  }
  found.sort((a, b) => a.start - b.start);
  return found;
}

// ── Sentences ───────────────────────────────────────────────────────────────
// A [.!?] ends a sentence only when whitespace (or the end) follows it and it
// is not the dot of an abbreviation: "Bar.ba drop…" must not be cut at "Bar."
// nor "four p.m. here…" at "p.m.", which would leave the rest of the sentence
// behind as a fragment a model can parrot.
const ABBREV_BEFORE_DOT = /(?:\b[a-z]|\b(?:a\.m|p\.m|mr|mrs|ms|dr|st|vol|vs|no|feat|ft|jr|sr|op|inc|ltd))$/i;

function isSentenceEnd(text: string, i: number): boolean {
  if (!/[.!?]/.test(text[i])) return false;
  if (i + 1 < text.length && !/\s/.test(text[i + 1])) return false;
  if (text[i] === '.' && ABBREV_BEFORE_DOT.test(text.slice(Math.max(0, i - 6), i))) return false;
  return true;
}

function sentenceStart(text: string, pos: number): number {
  for (let i = pos - 1; i >= 0; i--) {
    if (isSentenceEnd(text, i)) {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      return j;
    }
  }
  return 0;
}

function sentenceEnd(text: string, pos: number): number {
  for (let i = pos; i < text.length; i++) {
    if (isSentenceEnd(text, i)) {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      return j;
    }
  }
  return text.length;
}

function tidy(s: string): string {
  return s.replace(/ {2,}/g, ' ').replace(/ ([,.!?;])/g, '$1').replace(/,\s*,/g, ',').replace(/^,\s*/g, '').trim();
}

// Every sentence that states a date, gone; the rest of the line kept, tidied.
// A line that was nothing but dates comes back empty and its caller drops it;
// a line with no date comes back unchanged.
export function stripDateSentences(text: string): string {
  const spans = findDatePhrases(text);
  if (spans.length === 0) return text;
  let out = text;
  for (let i = spans.length - 1; i >= 0; i--) {
    const p = spans[i];
    // Already gone with a later phrase's sentence.
    if (p.start >= out.length || out.slice(p.start, p.end) !== p.text) continue;
    out = out.slice(0, sentenceStart(out, p.start)) + out.slice(sentenceEnd(out, p.end));
  }
  return tidy(out);
}
