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
// - a digit time: 10:45, 09:05, 22:30 (hour 0–23, minutes 00–59), unless
//   English words beside it make it a length or a place in a track ("runs
//   7:45", "a 4:30 slow-burner", "2:30 in, the drums", "the 3:20 mark") or a
//   title back-announced with its artist ("That was 4:44 from Jay-Z", "Up next,
//   11:11 by Rufus Wainwright"). h:mm:ss is a length and stays;
// - English spoken times:
//   * minutes past or to an hour: "ten past eleven", "ten minutes past ten",
//     "half past ten", "a quarter to eleven", "twenty to eleven on SUB/WAVE",
//     and the British "half ten" for half past ("it's half six on a Saturday");
//   * an hour with o'clock, a.m./p.m. or a part of the day: "ten o'clock",
//     "10 pm", "six-forty pee-emm", "ten in the morning", "eleven at night";
//   * an hour after a lead only a clock takes: "just gone ten with Nina
//     Simone", "coming up on eleven in North Van", "approaching eleven on
//     SUB/WAVE", "just after 10, and", "nearly midnight";
//   * an hour and its minutes after "it's", "it is now" or "at" ("it's ten
//     forty-five"), or opening a sentence and ending its clause ("Ten thirty,
//     and here is Air").
//   Every wording the hourly check can be dictated is one of these.
//
// The module is never told a line's language, so every pattern runs on every
// line. The English-word patterns need English words, so another language's
// spoken time ("dix heures et quart") is never found, and the patterns built on
// digits find a digit time in any language ("Il est 10:45"). The one known
// overlap is a bare "am", which is also a word: German "am" ("Platz 1 am
// Freitag", "die Top 10 am Abend") and the AM band ("Two AM tracks"). So a
// number with a.m., p.m., "pm", "10am" written as one word, or "ay-emm" counts
// anywhere, and a number then a separate "am" only where its clause ends, an
// English word a time takes follows ("10 am sharp", "ten am on the dot"), or an
// English clock word comes before it ("at 10 am Pacific").
//
// Biased towards keeping a line, as the date strip is: a miss leaves a time
// the next prompt may copy, a false hit costs one sentence of memory, never
// anything on air. So a bare number word stays a number unless a clock word
// pins it as an hour: after a lead or in "twenty to eleven", the hour counts
// only where its clause ends, a clock word follows, or one of and, now, here,
// already, on, with, in or at follows and no count's idiom starts there ("in a
// row", "at a time", "in all", "in a week"). So "approaching ten thousand",
// "five to ten minutes", "from five to ten", "just after ten years", "ten to
// one" (odds) and "lost ten to eleven" (a score) stay, and so do a half of
// something ("the first half, ten tracks", "the other half six") and a long
// number ("nearly 10,000"). A rank is not an hour
// ("Top ten in the evening chart", "No. 3 in the morning"), nor a tempo ("at
// three fifty BPM"). A phrase written as a title stays: inside double quotes,
// or with a word after its first capitalised ("Quarter Past Midnight", "Five
// O'Clock Somewhere"). Scores and ratios ("3:1", "16:9") never match.
//
// What stays ambiguous, decided as written here and pinned by
// clock-phrases.test.ts:
// - an unquoted digit title not back-announced with its artist is read as a
//   time: "Up next, 11:11." and "10:15 Saturday Night by The Cure" go, and so
//   would a time said that way ("That was 10:45 from SUB/WAVE" stays, a line
//   no DJ says);
// - a count followed by on, with, in or at is read as a time: "nearly ten in
//   the queue" and "five to ten on the list" go;
// - an hour followed by any other word is read as a count: "Ten to eleven
//   drifts on" and "It's ten, and..." stay;
// - a separate "am" with no clock word before it and another word after it is
//   read as a word: "Doors 10 am Monday" stays ("at 10 am Monday" goes);
// - a pair of number words opening a sentence is read as a time: "One twenty,
//   please" (a price) and "Nine eleven, and after" go.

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
// a.m. and p.m. as no other word is written: dotted, spelled out, or "pm".
const AMPM_MARK = '(?:a\\.\\s?m\\.?|p\\.\\s?m\\.?|pm|ay[\\s-]?emm?|pee[\\s-]?emm?)(?![\\p{L}\\p{N}])';
// A bare "am" is also a word (German "am Freitag", the AM band, "which one am
// I"), so amIsTheClock judges it where it stands apart from its number.
const AMPM = `(?:${AMPM_MARK}|am(?!\\s+I\\b)(?![\\p{L}\\p{N}]))`;
const DAYPART = '(?:in\\s+the\\s+(?:morning|afternoon|evening)|at\\s+night)';
const END = '(?![\\p{L}\\p{N}])';
const LEAD = 'just\\s+(?:gone|past|turned|after|before)|a\\s+(?:little|bit)\\s+(?:after|before|past)|shortly\\s+(?:after|before)'
  + '|coming\\s+up\\s+(?:on|to)|closing\\s+in\\s+on|nearly|almost|approach(?:es|ing)?|gone';

// What may follow an hour a bare number word could also be: the clause ends,
// or a clock word comes next.
const CLAUSE_END = new RegExp(`^(?:\\s*(?:$|[,.;:!?…—–)])|\\s+-\\s|\\s+o['’]?\\s?clock|\\s+${AMPM}|\\s+${DAYPART}|\\s+(?:and|now|here|already)${END})`, 'iu');
// After a lead or in "twenty to eleven", a word that follows a time and not a
// count also ends the doubt ("just gone ten with Nina Simone", "approaching
// eleven on SUB/WAVE"), unless a count's idiom starts there ("nearly ten in a
// row", "five to ten at a time").
const TIME_FOLLOW = new RegExp(`^\\s+(?:on|with|in|at)${END}`, 'iu');
const COUNT_IDIOM = new RegExp(`^\\s+(?:in\\s+a\\s+row|at\\s+a\\s+time|at\\s+once|on\\s+the\\s+trot|in\\s+all|in\\s+total`
  + `|in\\s+(?:a|an|one)\\s+(?:day|night|week|month|year|go|sitting))${END}`, 'iu');

type Guard = (text: string, m: RegExpMatchArray) => boolean;

const after = (text: string, m: RegExpMatchArray) => text.slice(m.index! + m[0].length);
const before = (text: string, m: RegExpMatchArray) => text.slice(0, m.index!);

const clauseEnds: Guard = (text, m) => CLAUSE_END.test(after(text, m));

const timeFollows: Guard = (text, m) => {
  const rest = after(text, m);
  return CLAUSE_END.test(rest) || (TIME_FOLLOW.test(rest) && !COUNT_IDIOM.test(rest));
};

const notFromBetween: Guard = (text, m) => !/\b(?:from|between)\s+$/i.test(before(text, m));

// "ten to one", "five to one": odds before they are ten to one o'clock.
const notOdds: Guard = (_text, m) => !/\bto\s+one$/i.test(m[0]);

// "they lost ten to eleven": a score.
const notAScore: Guard = (text, m) =>
  !/\b(?:won|win|wins|lost|lose|loses|beat|beaten|drew|draw|drawn|scored|score|finished|ended|final)\s+$/i.test(before(text, m));

// "a quiet one in the morning", "that one at night": a thing, not one o'clock.
// "one" is the hour only when it opens its clause or a clock word comes before
// it ("it's one in the morning", "just after one at night").
const ONE_AS_HOUR_BEFORE = /(?:^|[,.;:!?…—–(]\s*|\b(?:it['’]?s|is|was|past|after|to|till|til|before|gone|turned|nearly|almost|around|about|at|by|until|since|approaching|approach|on)\s+)$/i;
const oneIsAnHour: Guard = (text, m) =>
  !/^one\b/i.test(m[0]) || ONE_AS_HOUR_BEFORE.test(before(text, m));

// "Top ten in the evening chart", "No. 3 in the morning": a rank, not an hour.
const notARank: Guard = (text, m) => !/(?:\b(?:top|number|no\.)|#)\s*$/i.test(before(text, m));

// "at three fifty BPM", "it's one twenty beats a minute": a tempo, not a time.
const notATempo: Guard = (text, m) => !/^\s*(?:bpm|beats?|rpm|per|percent|%)(?!\p{L})/iu.test(after(text, m));

// A number and then a separate "am" is the clock only where its clause ends,
// an English word a time takes follows, or an English clock word comes before
// it: never "Platz 1 am Freitag", "die Top 10 am Abend" or "Two AM tracks".
// a.m., p.m., "pm" and "10am" written as one word are the clock anywhere.
const AM_FOLLOW = new RegExp(`^(?:\\s*(?:$|[,.;:!?…—–)])|\\s+-\\s|\\s+(?:on|and|in|at|here|now|sharp|so|till|until|to|tomorrow|today|tonight|this|every|already)${END})`, 'iu');
const AM_CLOCK_BEFORE = /\b(?:at|it['’]?s|is|was|now|from|till|til|until|by|before|after|around|about|since|past|gone|nearly|almost|approaching|turned|to)\s+$/i;
const amIsTheClock: Guard = (text, m) => !/[\s-]am$/i.test(m[0])
  || AM_FOLLOW.test(after(text, m)) || AM_CLOCK_BEFORE.test(before(text, m));

// "the other half six", "a half ten": a half of something, not half past.
const notAHalfOf: Guard = (text, m) =>
  !/\b(?:a|an|the|this|that|each|every|either|one|first|second|other|last|latter|better|top|bottom|my|your|our|their|his|her)[\s-]+$/i.test(before(text, m));

// "nearly 10,000 fans", "approaching 1.5 million": a longer number.
const notALongNumber: Guard = (text, m) => !/^[.,]\d/.test(after(text, m));

// An hour and its minutes opening a sentence or a clause: "Ten thirty, and
// here is Air."
const opensItsClause: Guard = (text, m) => /(?:^|[,.;:!?…—–(]\s*|^\s*["“„«‘']\s*)$/.test(before(text, m));

const PATTERNS: { re: RegExp; guards?: Guard[] }[] = [
  // "ten past eleven", "ten minutes past ten", "half past ten", "a quarter past midnight".
  { re: new RegExp(`\\b(?:${QUARTER}|half|${MINUTES_COUNT}|${MINUTE}|\\d{1,2})\\s+past\\s+${HOUR_TARGET}${END}`, 'giu') },
  // "half six on a Saturday", "it's half 10, and": British for half past.
  { re: new RegExp(`\\bhalf\\s+(?:${HOUR}|${HOUR_DIGIT})${END}`, 'giu'), guards: [timeFollows, notAHalfOf, notALongNumber] },
  // "a quarter to eleven", "quarter of ten", "five minutes after ten".
  { re: new RegExp(`\\b(?:${QUARTER}\\s+(?:to|till|til|before|after|of)|${MINUTES_COUNT}\\s+(?:to|till|til|before|after))\\s+${HOUR_TARGET}${END}`, 'giu') },
  // "ten to eleven,", "twenty to eleven on SUB/WAVE", "twenty after midnight."
  // A bare count to a bare count ("five to ten minutes", "from five to ten"),
  // odds and scores are not a time.
  { re: new RegExp(`\\b(?:five|ten|twenty(?:[\\s-]five)?)\\s+(?:to|till|til|after)\\s+(?:${HOUR}|${LANDMARK})${END}`, 'giu'), guards: [timeFollows, notFromBetween, notOdds, notAScore] },
  // "ten o'clock", "10 o'clock".
  { re: new RegExp(`\\b(?:${HOUR}|${HOUR_DIGIT})\\s*o['’]?\\s?clock${END}`, 'giu') },
  // "ten pm", "six-forty pee-emm", "10pm", "10:45 a.m."
  { re: new RegExp(`\\b(?:${TIME_WORDS}[\\s-]+|${HOUR_DIGIT}(?::[0-5]\\d)?\\s*)${AMPM}`, 'giu'), guards: [amIsTheClock] },
  // "ten in the morning", "eleven forty at night", "3 in the afternoon".
  { re: new RegExp(`\\b(?:${TIME_WORDS}|${HOUR_DIGIT}(?::[0-5]\\d)?)\\s+${DAYPART}${END}`, 'giu'), guards: [oneIsAnHour, notARank] },
  // "just gone midnight", "approaching ten,", "coming up on eleven in North Van."
  { re: new RegExp(`\\b(?:${LEAD})\\s+${LANDMARK}${END}`, 'giu') },
  { re: new RegExp(`\\b(?:${LEAD})\\s+(?:${HOUR}|${HOUR_DIGIT})${END}`, 'giu'), guards: [timeFollows, notALongNumber] },
  // "it's ten forty-five", "it is now ten fifty", "at ten fifteen" (never "ten
  // fifteen-minute sets", nor "at one twenty BPM").
  { re: new RegExp(`\\b(?:it['’]s|it\\s+is|at)(?:\\s+now)?\\s+${HOUR}[\\s-]+${MINUTE_AFTER_HOUR}(?![\\p{L}\\p{N}-])`, 'giu'), guards: [notATempo] },
  // "ten oh five,".
  { re: new RegExp(`\\b${HOUR}[\\s-]+oh[\\s-]+(?:${alt(ONES)})${END}`, 'giu'), guards: [clauseEnds] },
  // "Ten thirty, and here is Air."
  { re: new RegExp(`\\b${HOUR}[\\s-]+${MINUTE_AFTER_HOUR}(?![\\p{L}\\p{N}-])`, 'giu'), guards: [opensItsClause, clauseEnds] },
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

// "That was 4:44 from Jay-Z", "Up next, 11:11 by Rufus Wainwright": a digit
// title, back-announced or introduced AND credited to a name. Both, so a time
// said beside a name ("10:45 on SUB/WAVE", "It's 10:45 from all of us") still
// goes.
const TITLE_BEFORE = /\b(?:that\s+was|that['’]s\s+been|you(?:['’]ve)?\s+(?:just\s+)?heard|here['’]s|here\s+is|(?:up\s+)?next,?|now\s+playing,?)\s+$/i;
const TITLE_AFTER = /^\s+(?:from|by)\s+(?:the\s+)?\p{Lu}/u;

function isCreditedTitle(text: string, start: number, end: number): boolean {
  return TITLE_BEFORE.test(text.slice(0, start)) && TITLE_AFTER.test(text.slice(end));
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
    if (inQuotes(start, end) || isLength(text, start, end) || isCreditedTitle(text, start, end)) continue;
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
