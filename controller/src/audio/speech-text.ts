// normalizeForDisplay removes markup only. normalizeForSpeech also applies
// pronunciation corrections, year/decade, clock (am/pm) and "No." expansion,
// currency and unit expansion, and station spelling.
// Persist only display text; speech spellings belong exclusively to TTS (#963, #1186, #1669).
// Preserve artist/title punctuation and validate structural performance cues.
// Pure helpers; see scripts/speech-text.test.ts.

import { correctionApplies, correctionLanguageOf } from './correction-language.js';

// Apply operator from/to corrections from settings.tts.corrections.
// Pass them explicitly so the normalizer remains pure.
// A rule with a `language` applies only to lines spoken in it
// (audio/correction-language.ts); without one, to every line.
export interface SpeechCorrection {
  from: string;
  to: string;
  language?: string;
}

// Use case-insensitive matches and add word boundaries only at word-character
// edges: live cannot match delivery, while symbol-edged names need no boundary there.
const REGEX_SPECIALS_RE = /[.*+?^${}()|[\]\\]/g;
// Reuse each row's pattern across lines; weak keys release old settings when
// they are replaced. Check `from` on every use so in-place edits work too.
const correctionPatterns = new WeakMap<SpeechCorrection, { from: string; pattern: RegExp }>();

function correctionPattern(from: string): RegExp {
  const escaped = from.replace(REGEX_SPECIALS_RE, '\\$&');
  const lead = /^\w/.test(from) ? '\\b' : '';
  const trail = /\w$/.test(from) ? '\\b' : '';
  return new RegExp(`${lead}${escaped}${trail}`, 'gi');
}

function applyCorrections(text: string, corrections: readonly SpeechCorrection[], language: string): string {
  let t = text;
  const lineKey = correctionLanguageOf(language);
  for (const c of corrections) {
    if (!correctionApplies(c, lineKey)) continue;
    const from = typeof c?.from === 'string' ? c.from.trim() : '';
    if (!from) continue;
    const to = typeof c?.to === 'string' ? c.to : '';
    // Function replacement so a "$" in the spoken form is literal text, never
    // a capture-group reference.
    let cached = correctionPatterns.get(c);
    if (cached?.from !== from) {
      cached = { from, pattern: correctionPattern(from) };
      correctionPatterns.set(c, cached);
    }
    t = t.replace(cached.pattern, () => to);
  }
  return t;
}

// Magnitude words that ride between a currency amount and its spoken unit:
// "$5 million"/"£5 million" must become "5 million dollars/pounds", not
// "5 dollars million". The \b keeps "millionaire" from prefix-matching
// ("5 million dollarsaire").
const CURRENCY_MAGNITUDE = '(?:\\s+(?:thousand|million|billion|trillion)\\b)?';
// The amount itself: digits with their own formatting ("1,200", "12.50").
// Commas count only in thousand-group shape, so "£25, and" ends the amount
// at "25" instead of swallowing the comma into the spoken unit.
const CURRENCY_AMOUNT = '\\d+(?:,\\d{3})*(?:\\.\\d+)?';
// Symbols spoken as a unit after their amount. $ predates the language gate
// and expands on every line; £ and € (#2103) expand on English lines only, so
// a non-English line keeps the symbol for its engine's own reading.
const CURRENCY_UNITS = [
  { symbol: '\\$', unit: 'dollar', englishOnly: false },
  { symbol: '£', unit: 'pound', englishOnly: true },
  { symbol: '€', unit: 'euro', englishOnly: true },
] as const;
// A clock meridiem on a 1–12 hour with optional minutes, glued or spaced
// ("8pm", "8 pm", "7:30 p.m.", "7.30pm"). The hour may not continue a longer
// number or word ("1010am", "R2am"), so "1967 pm" stays clear too.
const MERIDIEM_RE = /(?<![\p{L}\p{N}_])((?:1[0-2]|0?[1-9])(?:[:.][0-5]\d)?)\s*([ap])\.?m\.?(?![\p{L}\p{N}_])/giu;

const SMALL_NUMBERS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
  'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const DECADES = ['', 'tens', 'twenties', 'thirties', 'forties', 'fifties', 'sixties', 'seventies', 'eighties', 'nineties'];
// Persona languages are free text; blank is the station's English default.
// Explicit non-English (including unknown labels) leaves dates, clocks, "No."
// and £/€ amounts to the engine.
const ENGLISH_LANGUAGE_RE = /^(?:english\b|en(?:$|[-_]))/i;
// 1800–2099 covers historical recordings/composers and near-future dates.
// Unicode boundaries also protect catalogue identifiers and longer digit runs.
const YEAR_RE = /(?<![\p{L}\p{N}_])((?:18|19|20)\d{2})(?:('?s)|\s*(?:-|to)\s*(\d{4}|\d{2}))?(?![\p{L}\p{N}_])/giu;
const SHORT_DECADE_RE = /(?<![\p{L}\p{N}_])('?)([1-9]0)'?s(?![\p{L}\p{N}_])/giu;
const SHORT_DURATION_RE = /^\s+(?:timeout|timer|delay|wait|interval|duration|countdown|limit)\b/i;
// Also covers phrases ending in "in the", "of the" and "from the".
const DECADE_CONTEXT_RE = /\b(?:the|early|mid|late|during)\s*$/i;
const IDENTIFIER_PREFIX_RE = /(?:\b(?:catalogue|catalog|cat\.|no\.|number|serial|model|room|flight|route|track\s+number|extension|ext\.?)|#)\s*$/i;
// Deliberately small: obvious counts, magnitudes and units, not a noun parser.
const PLURAL_COUNT_NOUNS = 'people|copies|records|tracks|songs|albums|items|units|dollars|cents|euros|pounds|seconds|minutes|hours|days|years|meters|metres|kilometers|kilometres|miles|feet|watts';
const MEASUREMENT_UNITS = 'milliseconds?|microseconds?|nanoseconds?|grams?|milligrams?|kilograms?|litres?|liters?|ns|us|µs|μs|ms|s|mg|g|kg|mm|cm|m|km|ml|l|mph|hz|khz|mhz|ghz|w|kw|mw|bpm|rpm|db';
const QUANTITY_SUFFIX_RE = new RegExp(`^(?:\\s*[%°\\p{Sc}]|\\s+(?:${PLURAL_COUNT_NOUNS}|dollar|cent|euro|pound|yen|thousand|million|billion|trillion|second|minute|hour|day|year|meter|metre|kilometer|kilometre|mile|watt|${MEASUREMENT_UNITS})\\b)`, 'iu');
// Only plural counts may follow an intervening word: "1984 vinyl records"
// is a quantity, while "the 1972 studio album" remains a date.
const PLURAL_QUANTITY_SUFFIX_RE = new RegExp(`^\\s+(?:[\\p{L}]+\\s+)?(?:${PLURAL_COUNT_NOUNS})\\b`, 'iu');

function twoDigitWords(n: number): string {
  if (n < 20) return SMALL_NUMBERS[n];
  const tens = TENS[Math.floor(n / 10)];
  return n % 10 ? `${tens}-${SMALL_NUMBERS[n % 10]}` : tens;
}

function yearWords(year: number): string {
  const last = year % 100;
  if (year >= 2000 && year < 2010) {
    return last ? `two thousand ${SMALL_NUMBERS[last]}` : 'two thousand';
  }
  const century = twoDigitWords(Math.floor(year / 100));
  if (!last) return `${century} hundred`;
  return `${century} ${last < 10 ? `oh-${SMALL_NUMBERS[last]}` : twoDigitWords(last)}`;
}

function decadeWords(year: number): string {
  if (year === 2000) return 'two thousands';
  const century = twoDigitWords(Math.floor(year / 100));
  return `${century} ${year % 100 ? DECADES[(year % 100) / 10] : 'hundreds'}`;
}

function isNumericContext(before: string, after: string): boolean {
  // Currency is still owned by the dollar rule below. Commas/decimal points
  // touching digits, clock colons and slash/hyphen date fragments stay numeric.
  return /(?:\p{Sc}\s*|[\d.,:/-])$/u.test(before)
    || /\d{2,}\s+$/.test(before)
    || /^\s+\d/.test(after)
    || IDENTIFIER_PREFIX_RE.test(before)
    || /\d\s+to\s*$/i.test(before)
    || /^[.,:]\d/.test(after)
    || /^\s*(?:[-/]|to\b)\s*\d/i.test(after);
}

function normalizeYears(text: string): string {
  const t = text.replace(YEAR_RE, (
    match, first: string, decade: string | undefined, end: string | undefined, offset: number,
  ) => {
    const before = text.slice(0, offset);
    const after = text.slice(offset + match.length);
    if (isNumericContext(before, after)
      || (!decade && (QUANTITY_SUFFIX_RE.test(after) || PLURAL_QUANTITY_SUFFIX_RE.test(after)))) return match;
    const year = Number(first);
    if (decade) {
      if (decade.startsWith("'")) {
        return year % 10 === 0 && DECADE_CONTEXT_RE.test(before)
          ? decadeWords(year) : `${yearWords(year)}'s`;
      }
      return year % 10 === 0 ? decadeWords(year) : match;
    }
    if (end) {
      const century = Math.floor(year / 100) * 100;
      const shortEnd = Number(end);
      const resolvedEnd = end.length === 2
        ? century + shortEnd + (shortEnd < year % 100 ? 100 : 0) : shortEnd;
      // Leave non-forward/out-of-range endpoints and multi-part dates alone.
      if (resolvedEnd <= year || resolvedEnd < 1800 || resolvedEnd > 2099) return match;
      const endWords = end.length === 2 && resolvedEnd < century + 100 && shortEnd >= 10
        ? twoDigitWords(shortEnd) : yearWords(resolvedEnd);
      return `${yearWords(year)} to ${endWords}`;
    }
    return yearWords(year);
  });
  return t.replace(SHORT_DECADE_RE, (match, quote: string, digits: string, offset: number) => {
    const before = t.slice(0, offset);
    const after = t.slice(offset + match.length);
    if (isNumericContext(before, after)) return match;
    // A bare "60s" may mean seconds. Require a date phrase or music context;
    // the leading apostrophe in "'60s" already makes the decade explicit.
    if (!quote) {
      if (SHORT_DURATION_RE.test(after)) return match;
      const dateContext = DECADE_CONTEXT_RE.test(before);
      const musicContext = /^(?:\s+(?:music|groove|sound|era|style|classics|hits|rock|pop|soul|jazz)\b|-inspired\b)/i.test(after);
      if (!dateContext && !musicContext) return match;
    }
    return DECADES[Number(digits) / 10];
  });
}

// Fish/Chatterbox performance cues are deliberately loose in vocabulary — the
// provider owns what it can express — but strict in position and purpose. A
// cue must have spoken words before the next cue (or the end), and a segment
// may carry at most two. Arbitrary production directions are not TTS input:
// they invite the engine to narrate a fade, a track change or a timing note.
// This keeps a legitimate delivery change while dropping the common model
// failure of appending `[softly]` after its final sentence. Closing tags have
// no meaning to the supported engines and are always removed. Common bracketed
// title/version qualifiers are literal speech, not control syntax: deleting
// `[Live]` from a verified track title changes what the presenter says.
const PERFORMANCE_CUE_RE = /\[[^\]\r\n]{1,80}\]/g;
const SPOKEN_CHAR_RE = /[\p{L}\p{N}]/u;
const PRODUCTION_CUE_RE = /\b(?:cue|square|stage|direction|fad(?:e|es|ed|ing)|music|track|vocals?|sounds?|intro(?:duction)?|outro|transition|paus(?:e|es|ed|ing)|riff(?:ing)?|build(?:ing|s)?|seconds?|\d+s)\b/i;
const PRODUCTION_ACTION_RE = /\b(?:cue|stage|direction|fad(?:e|es|ed|ing)|intro(?:duction)?|outro|transition|paus(?:e|es|ed|ing)|riff(?:ing)?|build(?:ing|s)?|\d+s)\b/i;
// These are engine instructions, not arbitrary production directions. Display
// cleanup keeps them until the dispatcher knows the engine; only Gemini may
// send them to synthesis. They still share the two-cue/following-words limits.
const SUPPORTED_PAUSE_CUE_RE = /^(?:short|medium|long) pause[.!]*$/i;
interface SpeechCuePolicy {
  engine?: string;
  forDisplay?: boolean;
}
const TITLE_QUALIFIER_RE = /^(?:live\b.*|deluxe\b.*|remaster(?:ed)?\b.*|radio edit\b.*|single edit\b.*|album version\b.*|original version\b.*|mono\b.*|stereo\b.*|acoustic\b.*|demo\b.*|bonus track\b.*|anniversary\b.*|expanded edition\b.*)$/i;
const BRACKETED_TITLE_RE = /^(?:untitled(?:\s+(?:track\s*)?(?:no\.?\s*)?#?\d+)?|track\s*(?:no\.?\s*)?#?\d+)$/i;
const TITLE_CONTEXT_RE = /\b(?:from|with|called|titled|track|song|album|record|version|mix|cut)\s*$/i;

function isTitleQualifier(body: string): boolean {
  return TITLE_QUALIFIER_RE.test(body) && !PRODUCTION_ACTION_RE.test(body);
}

function isPerformanceCue(body: string, policy: SpeechCuePolicy): boolean {
  const supportedPause = (policy.forDisplay === true || policy.engine === 'gemini')
    && SUPPORTED_PAUSE_CUE_RE.test(body);
  return !isTitleQualifier(body)
    && !body.startsWith('/')
    && !body.startsWith('-')
    && !/\d/.test(body)
    && (!PRODUCTION_CUE_RE.test(body) || supportedPause);
}

// Real catalogue titles include names such as "[Untitled]". Preserve that
// known form, common edition qualifiers, and any bracketed value introduced as
// a title. Explicit title forms such as "from [Track 2]" are safe, but a title
// context never overrides a recognised production direction. Everything else
// keeps the existing loose performance-cue vocabulary and bounded removal.
function isLiteralBracket(body: string, prefix: string): boolean {
  return isTitleQualifier(body)
    || BRACKETED_TITLE_RE.test(body)
    || (TITLE_CONTEXT_RE.test(prefix) && !PRODUCTION_CUE_RE.test(body));
}

function stripUnmatchedCueBrackets(text: string): string {
  const cues = [...text.matchAll(PERFORMANCE_CUE_RE)];
  if (!cues.length) return text.replace(/[\[\]]/g, '');
  let out = '';
  let cursor = 0;
  for (const cue of cues) {
    const start = cue.index!;
    out += text.slice(cursor, start).replace(/[\[\]]/g, '');
    out += cue[0];
    cursor = start + cue[0].length;
  }
  return out + text.slice(cursor).replace(/[\[\]]/g, '');
}

export function sanitizePerformanceCues(text: string, maxCues = 2, policy: SpeechCuePolicy = {}): string {
  if (!text) return text;
  const safeText = stripUnmatchedCueBrackets(text);
  const cues = [...safeText.matchAll(PERFORMANCE_CUE_RE)];
  if (!cues.length) return safeText.replace(/\s+/g, ' ').trim();

  let out = '';
  let cursor = 0;
  let kept = 0;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    const start = cue.index!;
    const end = start + cue[0].length;
    const nextStart = cues[i + 1]?.index ?? safeText.length;
    const body = cue[0].slice(1, -1).trim();
    const hasFollowingWords = SPOKEN_CHAR_RE.test(safeText.slice(end, nextStart));
    out += safeText.slice(cursor, start);
    if (isLiteralBracket(body, safeText.slice(0, start))) {
      out += cue[0];
    } else if (isPerformanceCue(body, policy) && hasFollowingWords && kept < maxCues) {
      out += cue[0];
      kept += 1;
    } else if (!hasFollowingWords && nextStart === safeText.length) {
      // A terminal cue can carry only punctuation after its closing bracket
      // (`[sigh].`). The cue is not valid without following spoken words, and
      // retaining its punctuation leaves a dangling full stop in the booth
      // log and TTS input. Discard that suffix with the cue.
      cursor = safeText.length;
      continue;
    }
    cursor = end;
  }
  return (out + safeText.slice(cursor)).replace(/\s+/g, ' ').trim();
}

function literalizeBracketedSpeech(text: string): string {
  return text.replace(PERFORMANCE_CUE_RE, (cue, offset: number) => {
    const body = cue.slice(1, -1).trim();
    return isLiteralBracket(body, text.slice(0, offset)) ? body : cue;
  });
}

// Markup + entity cleanup — everything in the pipeline that is safe for a
// READER as well as an engine. Shared by both public passes so display and
// speech agree about the words. Display retains supported pause cues until
// synthesis can filter them for the chosen engine.
function stripMarkup(text: string, policy: SpeechCuePolicy = {}): string {
  let t = text;

  // Invisible format controls and soft hyphens have no spoken value but can
  // confuse a provider tokenizer. NBSP is layout, so make it ordinary space.
  t = t.replace(/\u00a0/g, ' ');
  t = t.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');

  // --- markdown / display markup (before unit rules, so `**76°F**` works) ---
  // Keep the reader-facing label from a generated Markdown link; neither its
  // brackets nor URL belong in speech. This has to run before cue filtering.
  t = t.replace(/\[([^\]\r\n]+)\]\([^\)\r\n]+\)/g, '$1');
  // Strip actual HTML tags, but not ordinary comparison text such as "I <3
  // this". Models occasionally return HTML even after being told not to.
  t = t.replace(/<\/?[A-Za-z][^>\r\n]{0,120}>/g, '');
  // Paired emphasis: keep the words, drop the marks. Bold before italic so
  // `**x**` doesn't leave stray asterisks for the italic pass to mis-pair.
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1');
  t = t.replace(/\*([^*\n]+)\*/g, '$1');
  t = t.replace(/__([^_]+)__/g, '$1');
  // Single-underscore emphasis only when it wraps a word run (snake_case and
  // file_names have word chars on the outside of each underscore — untouched).
  t = t.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '$1');
  t = t.replace(/`([^`]+)`/g, '$1');
  // Leading markdown headings on any line.
  t = t.replace(/^#{1,6}\s+/gm, '');
  // Leftover decorative marks that are never spoken. NOT lone underscores
  // (titles/filenames).
  t = t.replace(/[*`]/g, '');

  // --- HTML entities (a model quirk: encoded text in place of the glyph) ---
  // Decoded BEFORE the symbol rules so "&amp;" reads as "and", not "and amp;".
  // Only the entities that actually show up in chat-model output — a full
  // entity table would be scope creep for a spoken-text pass.
  t = t.replace(/&amp;/gi, '&');
  t = t.replace(/&(?:#0*39|apos|#0*8217|rsquo);/gi, "'");
  t = t.replace(/&(?:#0*34|quot|#0*8220|ldquo|#0*8221|rdquo);/gi, '"');
  t = t.replace(/&nbsp;/gi, ' ');

  return sanitizePerformanceCues(t, 2, policy);
}

// Markup removal can leave doubled spaces; neither speech nor a booth-log line
// has layout to preserve.
function collapseSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// Provider-facing punctuation. These substitutions are intentionally NOT part
// of normalizeForDisplay(): typographic quotes and dashes remain useful in the
// booth log, while the TTS request gets the conservative ASCII-safe form that
// previously lived in the Fish proxy.
function normalizeTtsPunctuation(text: string): string {
  let t = text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2011/g, '-')
    .replace(/\u2026/g, '...');

  // En/figure dashes between digits are ranges, not pauses. Sentence dashes
  // stay intact: unlike commas, they reliably carry a natural pause in Fish
  // and other expressive engines.
  t = t.replace(/(?<=\d)\s*[\u2012\u2013]\s*(?=\d)/g, ' to ');
  // Double quotes are purely display punctuation and have caused inconsistent
  // cloud-TTS phrasing; apostrophes remain for contractions and possessives.
  t = t.replace(/"/g, '');
  return t.replace(/,(?:\s*,)+/g, ',');
}

// The READER's form of a line: markup and entities cleaned up, spelling left
// exactly as written. This is what gets logged, persisted to the session, and
// pushed to the player — see the two-pass note at the top of the file.
// A model that was told three times not to write speaker labels still writes
// them — "Iris: …", "Lucifer : …" — and the label is then READ ALOUD, so the
// listener hears a persona announce its own name before every line (#1707).
// The prompt instructions stay as the first line of defence; this is the check
// that makes the failure impossible rather than merely discouraged.
//
// ⚠️ It strips ONLY a name the caller already knows to be in the cast. A blanket
// "drop any leading Word:" would eat real speech — "Attention : voici le
// morceau" would lose its first word — and the cast is exactly what the caller
// has, because it is what routes each line to its voice.
// Supported grammar, deliberately narrow (PR #1715 review):
//   "Iris: hello"  "Iris : hello"  "«Iris»: hello"  — stripped when Iris is cast
//   "Iris:hello"                                    — NOT stripped: the space
//     after the colon is required, because "ratio:3" style text is not a label.
//   "**Iris:** hello"                               — reaches here as
//     "Iris: hello" only AFTER display normalization; stripping runs first, so
//     a bold label survives this pass. Prompt instructions remain the first
//     line of defence for that shape.
const SPEAKER_LABEL_RE = /^\s*([^:\r\n]+?)\s*:\s+/;
const SPEAKER_QUOTES: Readonly<Record<string, string>> = { '"': '"', "'": "'", '«': '»', '“': '”' };

function unquoteSpeaker(name: string): string {
  const trimmed = name.trim();
  const closing = SPEAKER_QUOTES[trimmed[0]!];
  if (!closing) return trimmed;
  // Accept an opening quote around the whole line as well as a quoted name.
  const rest = trimmed.slice(1).trim();
  return rest.endsWith(closing) ? rest.slice(0, -1).trim() : rest;
}

// Accent- and case-insensitive so "Solene:" still matches the persona Solène.
function foldName(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function stripSpeakerLabel(text: string, castNames: Iterable<string>): string {
  if (!text) return text;
  const known = new Set<string>();
  for (const n of castNames) {
    const folded = foldName(String(n || ''));
    if (folded) known.add(folded);
  }
  if (!known.size) return text;

  const m = SPEAKER_LABEL_RE.exec(text);
  if (!m) return text;
  if (!known.has(foldName(m[1]!)) && !known.has(foldName(unquoteSpeaker(m[1]!)))) return text;

  // One strip only: a second label deeper in the line is part of what was said
  // ("and then Iris: that was the moment"), not a routing artefact.
  const rest = text.slice(m[0].length);
  return rest.trim() ? rest : text;
}

export function normalizeForDisplay(text: string): string {
  if (!text) return text;
  return collapseSpace(stripMarkup(text, { forDisplay: true }));
}

export function normalizeForSpeech(
  text: string,
  corrections?: readonly SpeechCorrection[],
  language = '',
  engine = '',
): string {
  if (!text) return text;
  let t = stripMarkup(text, { engine });

  // Keep literal bracket content in the reader-facing form, but remove the
  // cue-shaped delimiters before TTS so an expressive engine cannot interpret
  // a real title/version such as "[Untitled]" or "[Live]" as direction.
  t = literalizeBracketedSpeech(t);

  t = normalizeTtsPunctuation(t);

  // --- operator corrections (settings.tts.corrections) ---
  // After markdown/entity cleanup so a rule matches the readable text the
  // operator sees ("**Hozier**" still matches a "Hozier" rule), and BEFORE
  // the year/decade and symbol rules so a correction can pre-empt an expansion.
  // A rule naming a language applies only to a line in that language.
  if (corrections?.length) t = applyCorrections(t, corrections, language);

  // --- English years, decades, clock and catalogue abbreviations ---
  // (every engine, operator rules first). Before currency/unit expansion:
  // their original symbols identify quantities.
  const lang = language.trim();
  const english = !lang || ENGLISH_LANGUAGE_RE.test(lang);
  if (english) {
    t = normalizeYears(t);
    // A meridiem normalizes to the dotted "p.m." shape espeak-class engines
    // read as letters instead of one word. An identifier prefix the year
    // guard already knows ("Room 2am") keeps the number an identifier. A
    // trailing sentence dot is consumed with the match, so "8pm." never
    // becomes "8 p.m..".
    t = t.replace(MERIDIEM_RE, (all, hour: string, ap: string, offset: number, whole: string) => (
      IDENTIFIER_PREFIX_RE.test(whole.slice(0, offset)) ? all : `${hour} ${ap.toLowerCase()}.m.`
    ));
    // "No." reads as "number" only when a digit follows — the catalogue/chart
    // reading ("No. 1" → "number 1"); the sentence word ("No. I'm not") and
    // other abbreviations stay. Capitalised "No." is the abbreviation
    // wherever it sits; lowercase "no." only when glued to its digits
    // ("no.42"), so "They said no. 50 people left." keeps its meaning. Years
    // already passed above with "no." as a protected identifier prefix, so
    // "No. 1967" keeps its numeric reading.
    t = t.replace(/\b(?:No\.\s*|[Nn][Oo]\.)(?=\d)/g, 'number ');
  }

  // --- units and symbols (all keyed on an adjacent digit — conservative) ---
  t = t.replace(/(\d)\s*°\s*F\b/g, '$1 degrees Fahrenheit');
  t = t.replace(/(\d)\s*°\s*C\b/g, '$1 degrees Celsius');
  // Bare degree after a number ("45° today") — after the F/C passes so only
  // unitless degrees remain; a ° glued to any other letter is left alone.
  t = t.replace(/(\d)\s*°(?![A-Za-z])/g, '$1 degrees');
  t = t.replace(/(\d)\s*%/g, '$1 percent');
  // Currency only when the symbol PRECEDES a number — "Ke$ha" has no digit
  // after the $ and survives, and a symbol spaced or placed after its digits
  // ("£ 5", "5 €") keeps the engine's own reading. Four passes per symbol,
  // most specific first:
  for (const { symbol, unit, englishOnly } of CURRENCY_UNITS) {
    if (englishOnly && !english) continue;
    // 1. The model already wrote the spoken form ("$5 million dollars", "$5
    //    dollars") — drop the symbol instead of speaking the unit twice.
    t = t.replace(
      new RegExp(`${symbol}(${CURRENCY_AMOUNT}${CURRENCY_MAGNITUDE})(?=\\s+${unit}s?\\b)`, 'gi'),
      '$1',
    );
    // 2./3. Compact magnitude suffixes ("$100k", "$5M", "$2bn") — expanded
    //    here so the letter can't glue onto the unit ("100 dollarsk").
    //    Anchored on the symbol AND the suffix, so a bare "5k run" is untouched.
    t = t.replace(new RegExp(`${symbol}(${CURRENCY_AMOUNT})k\\b`, 'gi'), `$1 thousand ${unit}s`);
    t = t.replace(new RegExp(`${symbol}(${CURRENCY_AMOUNT})m\\b`, 'gi'), `$1 million ${unit}s`);
    t = t.replace(new RegExp(`${symbol}(${CURRENCY_AMOUNT})(?:bn|b)\\b`, 'gi'), `$1 billion ${unit}s`);
    // 4. The plain form. The trailing guard leaves any OTHER glued suffix
    //    ("$100x") and a decimal comma ("€12,50", "$1,20") alone entirely —
    //    unspoken beats mangled. A hyphen still ends the amount: "£10-20" is
    //    a whole amount then a second number, not one value split by its unit.
    t = t.replace(
      new RegExp(`${symbol}(${CURRENCY_AMOUNT}${CURRENCY_MAGNITUDE})(?!\\w|,\\d)`, 'gi'),
      `$1 ${unit}s`,
    );
  }
  t = t.replace(/(\d)\s*mph\b/gi, '$1 miles per hour');
  t = t.replace(/(\d)\s*km\/h\b/gi, '$1 kilometers per hour');
  // "&" reads as "and" everywhere — that's the spoken form even inside names
  // ("Florence & the Machine", "R&B") — EXCEPT when it opens an entity-shaped
  // sequence we didn't decode above ("&lt;"): mangling those into "and lt;"
  // is worse than leaving them.
  t = t.replace(/\s*&(?!(?:#\d+|[a-zA-Z]+);)\s*/g, ' and ');

  // --- station branding: TTS engines read "SUB/WAVE" as "sub slash wave" ---
  t = t.replace(/\bSUB\s*(?:\/|slash)\s*WAVE\b/gi, 'Subwave');

  return collapseSpace(t);
}

function wordCount(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

// Convert a SPOKEN-word ceiling into the equivalent DISPLAY-word ceiling.
//
// The talk-within-the-intro budget (llm enforceIntroBudget) is a DURATION
// budget, so its word ceiling has to be counted on what the engine will
// actually read — the pronunciation layer changes the count ("$5 million" is
// two words that become four, a "Twenty88" → "twenty eighty-eight" rule turns
// one into three). But the trim itself has to land on the DISPLAY text, whose
// sentence and clause boundaries are the ones a listener will read back. So
// rather than budget one string and trim another, fold the difference into the
// pace scale: multiply by display÷spoken words and the ceiling stays a
// spoken-word ceiling while the cut lands on display words.
//
// 1 when either side is empty (nothing to scale) or the two agree — the
// overwhelmingly common case, which keeps an un-corrected station's budget
// byte-identical to before the split. Clamped to a sane band so one
// pathological rule (a correction that eats a whole sentence) can't collapse
// or balloon every line's budget.
export function spokenWordScale(display: string, spoken: string): number {
  const d = wordCount(display);
  const s = wordCount(spoken);
  if (!d || !s) return 1;
  return Math.min(4, Math.max(0.25, d / s));
}
