// Stated clock times in the DJ's own aired lines, for prompt memory (#2763).
//
// Only the hourly time check is handed a time it may say (time.ts
// spokenTimePhrases); an ident names the part of the day, a link at most a
// forecast phrase. A time any line aired would otherwise come back in the
// recap, the openers lists and the replayed session turns of every later
// prompt, and a model copies what it is shown as readily as what it is told:
// its recap holding "Ten in the morning" and "as we approach ten", a 9B model
// aired "Ten minutes past ten" at 10:45, and a link at 10:59 "as we approach
// ten" word for word. So prompt memory drops every SENTENCE that states a
// clock time (prompt-memory.ts promptMemoryText), beside the date strip and
// through its sentence splitter (date-phrases.ts stripSentencesAt). The
// session file keeps the words that aired.
//
// What counts as a stated time:
// - a digit time, in any language: 10:45, 09:05, 22:30 (hour 0–23, minutes
//   00–59), unless English words beside it make it a length or a place in a
//   track ("runs 7:45", "a 4:30 slow-burner", "2:30 in, the drums", "the 3:20
//   mark"). h:mm:ss is a length and stays;
// - English spoken times, and no other language's:
//   * minutes past or to an hour: "ten past eleven", "ten minutes past ten",
//     "half past ten", "a quarter to eleven", "five minutes after ten";
//   * an hour with o'clock, a.m./p.m. or a part of the day: "ten o'clock",
//     "10 pm", "six-forty pee-emm", "ten in the morning", "eleven at night";
//   * an hour after a lead only a clock takes: "just gone ten", "coming up on
//     eleven", "as we approach ten", "nearly midnight";
//   * an hour and its minutes after "it's" or "at": "it's ten forty-five".
//   Every wording the hourly check can be dictated is one of these.
//
// Biased towards keeping a line, as the date strip is: a miss leaves a time
// the next prompt may copy, a false hit costs one sentence of memory, never
// anything on air. So a bare number word stays a number unless a clock word
// pins it as an hour ("approaching ten thousand", "five to ten minutes",
// "from five to ten" and "just after ten years" stay), and a phrase written as
// a title stays: inside double quotes, or with a word after its first
// capitalised ("Quarter Past Midnight", "Five O'Clock Somewhere"). Scores and
// ratios ("3:1", "16:9") never match.

import { stripSentencesAt } from './date-phrases.js';

export interface ClockPhrase { start: number; end: number; text: string }

const ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty'];

// Longest first, so "fourteen" is tried before "four".
const alt = (words: readonly string[]) => [...words].sort((a, b) => b.length - a.length).join('|');

const HOUR = `(?:${alt([...ONES, 'ten', 'eleven', 'twelve'])})`;
const LANDMARK = '(?:midnight|noon|midday)';
const HOUR_DIGIT = '(?:1[0-2]|0?[1-9])';
const HOUR_TARGET = `(?:${HOUR}|${LANDMARK}|${HOUR_DIGIT})`;
// One to fifty-nine in words: "five", "twenty-five", "twenty five".
const MINUTE = `(?:(?:${alt(TENS)})(?:[\\s-](?:${alt(ONES)}))?|${alt([...TEENS, ...ONES])})`;
// The minutes said after an hour: "oh five", "fifteen", "forty-five".
const MINUTE_AFTER_HOUR = `(?:oh[\\s-](?:${alt(ONES)})|(?:${alt(TENS)})(?:[\\s-](?:${alt(ONES)}))?|${alt(TEENS)})`;
const TIME_WORDS = `${HOUR}(?:[\\s-]+${MINUTE_AFTER_HOUR})?`;
const QUARTER = '(?:a\\s+)?quarter';
const MINUTES_COUNT = `(?:(?:${MINUTE}|\\d{1,2})[\\s-]+minutes?|a\\s+(?:few|couple(?:\\s+of)?)\\s+minutes|a\\s+minute(?:\\s+or\\s+so)?)`;
// "am" before " I" is the verb ("which one am I").
const AMPM = '(?:a\\.\\s?m\\.?|p\\.\\s?m\\.?|am(?!\\s+I\\b)|pm|ay[\\s-]?emm?|pee[\\s-]?emm?)(?![\\p{L}\\p{N}])';
const DAYPART = '(?:in\\s+the\\s+(?:morning|afternoon|evening)|at\\s+night)';
const END = '(?![\\p{L}\\p{N}])';
const LEAD = 'just\\s+(?:gone|past|turned|after|before)|a\\s+(?:little|bit)\\s+(?:after|before|past)|shortly\\s+(?:after|before)'
  + '|coming\\s+up\\s+(?:on|to)|closing\\s+in\\s+on|nearly|almost|approach(?:es|ing)?|gone';

// What may follow an hour a bare number word could also be: the clause ends,
// or a clock word comes next.
const CLAUSE_END = new RegExp(`^(?:\\s*(?:$|[,.;:!?…—–)])|\\s+-\\s|\\s+o['’]?\\s?clock|\\s+${AMPM}|\\s+${DAYPART}|\\s+(?:and|now|here|already)${END})`, 'iu');

type Guard = (text: string, m: RegExpMatchArray) => boolean;

const clauseEnds: Guard = (text, m) => CLAUSE_END.test(text.slice(m.index! + m[0].length));

const notFromBetween: Guard = (text, m) => !/\b(?:from|between)\s+$/i.test(text.slice(0, m.index!));

// "ten to one", "five to one": odds before they are ten to one o'clock.
const notOdds: Guard = (_text, m) => !/\bto\s+one$/i.test(m[0]);

// "they lost ten to eleven": a score.
const notAScore: Guard = (text, m) =>
  !/\b(?:won|win|wins|lost|lose|loses|beat|beaten|drew|draw|drawn|scored|score|finished|ended|final)\s+$/i.test(text.slice(0, m.index!));

// "a quiet one in the morning", "that one at night": a thing, not one o'clock.
// "one" is the hour only when it opens its clause or a clock word comes before
// it ("it's one in the morning", "just after one at night").
const ONE_AS_HOUR_BEFORE = /(?:^|[,.;:!?…—–(]\s*|\b(?:it['’]?s|is|was|past|after|to|till|til|before|gone|turned|nearly|almost|around|about|at|by|until|since|approaching|approach|on)\s+)$/i;
const oneIsAnHour: Guard = (text, m) =>
  !/^one\b/i.test(m[0]) || ONE_AS_HOUR_BEFORE.test(text.slice(0, m.index!));

const PATTERNS: { re: RegExp; guards?: Guard[] }[] = [
  // "ten past eleven", "ten minutes past ten", "half past ten", "a quarter past midnight".
  { re: new RegExp(`\\b(?:${QUARTER}|half|${MINUTES_COUNT}|${MINUTE}|\\d{1,2})\\s+past\\s+${HOUR_TARGET}${END}`, 'giu') },
  // "a quarter to eleven", "quarter of ten", "five minutes after ten".
  { re: new RegExp(`\\b(?:${QUARTER}\\s+(?:to|till|til|before|after|of)|${MINUTES_COUNT}\\s+(?:to|till|til|before|after))\\s+${HOUR_TARGET}${END}`, 'giu') },
  // "ten to eleven,", "twenty after midnight." A bare count to a bare count
  // ("five to ten minutes", "from five to ten"), odds and scores are not a time.
  { re: new RegExp(`\\b(?:five|ten|twenty(?:[\\s-]five)?)\\s+(?:to|till|til|after)\\s+(?:${HOUR}|${LANDMARK})${END}`, 'giu'), guards: [clauseEnds, notFromBetween, notOdds, notAScore] },
  // "ten o'clock", "10 o'clock".
  { re: new RegExp(`\\b(?:${HOUR}|${HOUR_DIGIT})\\s*o['’]?\\s?clock${END}`, 'giu') },
  // "ten pm", "six-forty pee-emm", "10pm", "10:45 a.m."
  { re: new RegExp(`\\b(?:${TIME_WORDS}[\\s-]+|${HOUR_DIGIT}(?::[0-5]\\d)?\\s*)${AMPM}`, 'giu') },
  // "ten in the morning", "eleven forty at night", "3 in the afternoon".
  { re: new RegExp(`\\b(?:${TIME_WORDS}|${HOUR_DIGIT}(?::[0-5]\\d)?)\\s+${DAYPART}${END}`, 'giu'), guards: [oneIsAnHour] },
  // "just gone midnight", "approaching ten,", "coming up on eleven."
  { re: new RegExp(`\\b(?:${LEAD})\\s+${LANDMARK}${END}`, 'giu') },
  { re: new RegExp(`\\b(?:${LEAD})\\s+${HOUR}${END}`, 'giu'), guards: [clauseEnds] },
  // "it's ten forty-five", "at ten fifteen" (never "ten fifteen-minute sets").
  { re: new RegExp(`\\b(?:it['’]s|it\\s+is|at)\\s+${HOUR}[\\s-]+${MINUTE_AFTER_HOUR}(?![\\p{L}\\p{N}-])`, 'giu') },
  // "ten oh five,".
  { re: new RegExp(`\\b${HOUR}[\\s-]+oh[\\s-]+(?:${alt(ONES)})${END}`, 'giu'), guards: [clauseEnds] },
];

// A digit time: hour 0–23, minutes 00–59, not part of a longer number or an
// h:mm:ss length, not a score or ratio (one digit after the colon).
const DIGIT_TIME = /(?<![\p{L}\p{N}:.,])(?:[01]?\d|2[0-3]):[0-5]\d(?![\p{N}:])/gu;

// English words that make a digit time a length or a place in a track.
const LENGTH_VERB = /\b(?:runs?|running|ran|clocks?|clocking|clocked|lasts?|lasting|length|runtime|duration|timed|totals?|totall?ing|spans?|spanning|stretches|stretching)\b/i;
const LENGTH_AFTER = new RegExp('^\\s*(?:-\\s*)?(?:long|minutes?|mins?|seconds?|secs?|mark|runtime|running\\s+time|of\\b|into\\b'
  + '|in(?=\\s*(?:[,.;:!?…—–]|$|and\\b|the\\s+(?:song|track|record|tune|mix|cut)\\b)))', 'i');

function isLength(text: string, start: number, end: number): boolean {
  const words = text.slice(0, start).toLowerCase().match(/[\p{L}'’]+/gu) ?? [];
  const last = words.slice(-3);
  if (last.some((w) => LENGTH_VERB.test(w))) return true;
  const previous = last[last.length - 1];
  if (previous === 'a' || previous === 'an') return true;
  if (last.slice(-2).join(' ') === 'in at') return true;
  return LENGTH_AFTER.test(text.slice(end));
}

// Double-quoted stretches (straight, curly, guillemets, „…“, 「…」): a title or
// a quotation, not the DJ telling the time. A pair wrapping the whole line is
// the line itself, not a title.
const QUOTED = [/"[^"\n]*"/g, /“[^”\n]*”/g, /«[^»\n]*»/g, /„[^“”\n]*[“”]/g, /「[^」\n]*」/g];

function quotedRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  const first = text.search(/\S/);
  const last = text.trimEnd().length;
  for (const re of QUOTED) {
    for (const m of text.matchAll(re)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (start === first && end === last) continue;
      out.push([start, end]);
    }
  }
  return out;
}

// "Quarter Past Midnight", "Five O'Clock Somewhere": a capitalised word after
// the first one (a.m./p.m. and digits aside) is a title's.
const NOT_A_TITLE_WORD = /^(?:a\.?m\.?|p\.?m\.?|am|pm|ay|emm?|pee|i|\d.*)$/i;

function readsAsTitle(phrase: string): boolean {
  return phrase.split(/[\s-]+/).slice(1).some((w) => !NOT_A_TITLE_WORD.test(w) && /^\p{Lu}/u.test(w));
}

export function findClockPhrases(text: string): ClockPhrase[] {
  if (!text) return [];
  const quoted = quotedRanges(text);
  const inQuotes = (start: number, end: number) => quoted.some(([s, e]) => start >= s && end <= e);
  const found: ClockPhrase[] = [];
  for (const { re, guards } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (inQuotes(start, end) || readsAsTitle(m[0])) continue;
      if (guards && !guards.every((g) => g(text, m))) continue;
      found.push({ start, end, text: m[0] });
    }
  }
  for (const m of text.matchAll(DIGIT_TIME)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (inQuotes(start, end) || isLength(text, start, end)) continue;
    found.push({ start, end, text: m[0] });
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  // One span per stretch of text: overlapping matches would have the strip
  // test a later sentence's offsets against text that has already moved.
  const merged: ClockPhrase[] = [];
  for (const p of found) {
    const prev = merged[merged.length - 1];
    if (prev && p.start < prev.end) {
      if (p.end > prev.end) merged[merged.length - 1] = { start: prev.start, end: p.end, text: text.slice(prev.start, p.end) };
      continue;
    }
    merged.push(p);
  }
  return merged;
}

// Every sentence that states a clock time, gone; the rest of the line kept,
// tidied. A line that was nothing but times comes back empty and its caller
// drops it; a line with no time comes back unchanged.
export function stripClockSentences(text: string): string {
  return stripSentencesAt(text, findClockPhrases(text));
}
