// Russian FM speech-quality guard for Underground Hall (RADIO-39).
// Pure, side-effect-free helpers: track title/artist cleanup, speaker-prefix
// sanitizer, consecutive-turn merger for free-length exchanges, cliché/parasite
// and stem-repetition detector with targeted retry note, rotating link styles,
// and deterministic country-mention gating.
//
// Scoped strictly to Russian-language personas (`isRussianPersona`) so all
// upstream English SUB/WAVE unit tests stay byte-identical.

export function isRussianPersona(persona: unknown): boolean {
  const lang = String((persona as { language?: unknown } | null | undefined)?.language ?? '').trim();
  return /^(?:russian|русск)/i.test(lang);
}

export function isRussianShowName(name: unknown): boolean {
  return /[А-Яа-яЁё]/.test(String(name ?? ''));
}

/** Strip YouTube auto-channel suffixes (" - Topic") and normalise whitespace. */
export function cleanRuArtistName(artist: unknown): string {
  return String(artist ?? '')
    .replace(/\s+[-–—]\s*Topic\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const TECH_PARENS_RE =
  /\s*(?:\([^)]*(?:\bremaster\w*|\bdemo\b|\bfull\s+track\b|\bradio\s+edit\b|\bclean\s+version\b|\bbonus\s+track\b|\btake\s*\d+\b|\b80s\b|\bretro\s*wave\b|\bsynthwave\b|\bofficial\b|\baudio\b|\bvideo\b|\boriginal\s+mix\b|\bextended\s+mix\b)[^)]*\)|\[[^\]]*(?:\bremaster\w*|\bdemo\b|\bfull\s+track\b|\bradio\s+edit\b|\bclean\s+version\b|\bbonus\s+track\b|\btake\s*\d+\b|\bep\b|\bofficial\b)[^\]]*\])/gi;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Clean track titles before handing them to Russian DJ prompts / TTS. */
export function cleanRuTrackTitle(title: unknown, artist?: unknown): string {
  const raw = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  let out = raw;
  const cleanArtist = cleanRuArtistName(artist);

  // Strip duplicated "Artist - Title" / "Artist — Title" prefix.
  if (cleanArtist.length >= 2) {
    const prefixRe = new RegExp(`^${escapeRe(cleanArtist)}\\s*[-–—]\\s+`, 'i');
    out = out.replace(prefixRe, '');
  }

  // Strip technical / SEO suffixes in parentheses or brackets.
  out = out.replace(TECH_PARENS_RE, '').trim();

  // Turn raw snake_case filenames (no spaces, contains underscores) into words
  // and drop a leading snake_case artist prefix if present.
  if (!out.includes(' ') && out.includes('_')) {
    let spaced = out.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanArtist.length >= 2) {
      const normArtist = cleanArtist.toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      const normSpaced = spaced.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if (normArtist && normSpaced.startsWith(normArtist + ' ')) {
        const artistTokens = normArtist.split(/\s+/).length;
        const rest = spaced.split(/\s+/).slice(artistTokens).join(' ').trim();
        if (rest) spaced = rest;
      }
    }
    out = spaced;
  }

  out = out.replace(/\s+/g, ' ').trim();
  return out || raw;
}

const SPEAKER_PREFIX_RE = /^\s*(?:Джимми|Марта|Jimmy|Marta|Ведущий|Ведущая|DJ)\s*:\s*/gimu;

/** Strip leaked speaker labels, wrapping quotes, and markdown asterisks. */
export function sanitizeRuSpokenLine(raw: unknown): string {
  let t = String(raw ?? '')
    .replace(SPEAKER_PREFIX_RE, '')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const wrapped = /^["“«](.*)["”»]$/.exec(t);
  if (wrapped && !/[«»"“”]/.test(wrapped[1])) {
    t = wrapped[1].trim();
  }
  return t;
}

/**
 * Sanitize and merge consecutive turns spoken by the exact same persona id.
 * Use ONLY for free-length exchanges (banter, programme intro/outro) — never
 * for cohosted.ts where `lines.length === cast.length` is schema-required.
 */
export function normalizeRuExchangeLines<
  T extends { persona?: { id?: string } | null; text: string },
>(lines: readonly T[]): T[] {
  const out: T[] = [];
  for (const item of lines) {
    const text = sanitizeRuSpokenLine(item?.text);
    if (!text) continue;
    const prev = out[out.length - 1];
    const pid = item?.persona?.id;
    if (prev && pid && prev.persona?.id === pid) {
      prev.text = `${prev.text} ${text}`.replace(/\s+/g, ' ').trim();
    } else {
      out.push({ ...item, text });
    }
  }
  return out;
}

export const RU_SPEECH_CLICHES: readonly { label: string; match: RegExp }[] = [
  { label: 'ну что', match: /(?:^|[.!?…]\s+)ну\s+что(?=[\s,!.:;—-]|$)/iu },
  { label: 'тот самый случай', match: /(?:тот\s+самый|ровно\s+тот|как\s+раз\s+тот|это\s+тот)\s+случай/iu },
  { label: 'как раз то, что нужно', match: /(?:как\s+раз|ровно)\s+то,\s*что\s+нужно/iu },
  { label: 'именно / вот именно', match: /^\s*(?:вот\s+именно|именно[.,!]|тут\s+не\s+поспорю)(?=[\s,!.:;—-]|$)/iu },
  { label: 'врываемся', match: /врыва/iu },
  { label: 'врубай / врубаем', match: /вруба/iu },
  { label: 'погнали', match: /погнал/iu },
  { label: 'погромче', match: /погромч|громкость\s+повыш/iu },
  { label: 'на полную / по полной', match: /(?:на\s+полную|по\s+полной)(?![а-яё])/iu },
  { label: 'встряхнитесь', match: /встряхн/iu },
  { label: 'не сбавляем обороты', match: /сбавля[а-яё]*\s+оборот/iu },
  { label: 'без лишних слов', match: /без\s+лишних\s+(?:слов|расшаркиван)/iu },
  { label: 'вайб', match: /(?:^|[^а-яё])вайб/iu },
  { label: 'мурашки', match: /мурашк/iu },
  { label: 'ставь ухо', match: /став[а-яё]*\s+(?:на\s+[а-яё]+\s+)?ухо/iu },
  { label: 'доживи остаток', match: /дожив[а-яё]*\s+остаток/iu },
  { label: 'на воздухе', match: /(?:звуч|трек|игра)[а-яё]*\s+на\s+воздухе/iu },
  { label: 'с низкой/высокой энергией', match: /с\s+(?:низкой|высокой|средней)\s+энергией/iu },
  { label: 'гитарный нерв', match: /гитарн[а-яё]*\s+нерв/iu },
  { label: 'честный звук / по совести', match: /честн[а-яё]*\s+(?:звук|шум|дисторшн)|не\s+по\s+календарю,\s*а\s+по\s+совести/iu },
  { label: 'переносимся в страну', match: /переносимся\s+в\s+[А-ЯЁ]|прыгаем\s+прямиком/u },
  { label: 'год в кривом падеже', match: /год\s+две\s+тысячи\s+[а-яё]+ого/iu },
  { label: 'приветствие по времени суток', match: /(?:^|[^а-яё])добр(?:ое\s+утр|ого\s+утр|ый\s+ден|ого\s+дн|ый\s+вечер|ого\s+вечер|ой\s+ноч|ая\s+ноч)/iu },
  { label: 'пустой зал', match: /(?:зал|клуб|бар|лобби|эфир)[а-яё]*\s+пуст|пуст[а-яё]*\s+(?:зал|клуб|бар|лобби)|никого\s+нет|ни\s+души|пока\s+(?:народ|люди|гости)\s+не\s+подтян/iu },
];

const STEM_STOPWORDS = new Set([
  'андег', 'прогр', 'музык', 'слуша', 'альбо', 'групп', 'песня', 'песен',
  'песне', 'песню', 'трека', 'треко', 'студи', 'джимм', 'марта', 'марты',
  'марте', 'марту', 'эфире', 'эфира', 'клуба', 'клубе', 'сегод', 'сейча',
  'прост', 'очень', 'более', 'котор', 'можно', 'нужно', 'будет', 'здесь',
  'после', 'перед', 'между', 'через', 'дальш', 'потом', 'снова', 'опять',
  'всегд', 'никог', 'когда', 'потом', 'почти', 'вмест', 'рядом', 'только',
  'вообщ', 'кстат', 'знаеш', 'давай', 'звучи', 'звуча', 'играе', 'играл',
  'гитар', 'вокал', 'голос', 'ритма', 'жанра', 'сцена', 'сцены', 'сцене',
]);

function cyrWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .match(/[а-я]{6,}/g) ?? [];
}

function stripIgnored(text: string, ignoreNames: readonly string[]): string {
  let out = text;
  for (const raw of ignoreNames) {
    const n = String(raw ?? '').trim();
    if (n.length < 3) continue;
    out = out.replace(new RegExp(escapeRe(n), 'giu'), ' ');
  }
  return out;
}

export function findRuSpeechViolations(
  text: string,
  opts: { recap?: string | null; ignoreNames?: readonly string[] } = {},
): string[] {
  const cleaned = stripIgnored(String(text ?? ''), opts.ignoreNames ?? []);
  const found: string[] = [];
  for (const rule of RU_SPEECH_CLICHES) {
    if (rule.match.test(cleaned)) found.push(rule.label);
  }

  if (opts.recap) {
    const recapLines = String(opts.recap)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const stemCounts = new Map<string, { word: string; lines: number }>();
    for (const line of recapLines) {
      const stripped = stripIgnored(line, opts.ignoreNames ?? []);
      const seenInLine = new Map<string, string>();
      for (const w of cyrWords(stripped)) {
        const stem = w.slice(0, 5);
        if (STEM_STOPWORDS.has(stem)) continue;
        if (!seenInLine.has(stem)) seenInLine.set(stem, w);
      }
      for (const [stem, word] of seenInLine) {
        const cur = stemCounts.get(stem);
        stemCounts.set(stem, { word: cur?.word ?? word, lines: (cur?.lines ?? 0) + 1 });
      }
    }
    const ownStems = new Set(cyrWords(cleaned).map((w) => w.slice(0, 5)));
    let stemHits = 0;
    for (const [stem, info] of stemCounts) {
      if (info.lines >= 3 && ownStems.has(stem)) {
        found.push(`повтор «${info.word}»`);
        stemHits += 1;
        if (stemHits >= 2) break;
      }
    }
  }

  return found;
}

export function ruSpeechRetryNote(violations: readonly string[]): string {
  return `\n\nРЕДАКТУРА ЭФИРА: В черновике проскочили заезженные штампы или запрещённые обороты (${violations.join(', ')}). Перепиши заново живым, естественным языком профессионального FM-ведущего БЕЗ этих слов и их прямых синонимов.`;
}

const RU_LINK_STYLES: readonly string[] = [
  'Заход этой подводки: начни сразу с нового трека и одной конкретной детали из карточки (прошлую песню можешь вообще не упоминать).',
  'Заход этой подводки: короткий живой мостик на контрасте настроения или жанра от прошлого артиста к новому — БЕЗ перечисления стран и без «переносимся в…».',
  'Заход этой подводки: опирайся на деталь из карточки (альбом, год или заметный инструмент, если указаны) — естественно вплети её в 1–2 разговорных предложения.',
  'Заход этой подводки: лаконично и сухо — одна-две короткие точные фразы, кто звучит и одно живое наблюдение, без воды.',
];

let lastLinkStyleIdx = -1;

function fnv1a(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function pickRuLinkStyle(seedStr: string): string {
  let idx = fnv1a(seedStr) % RU_LINK_STYLES.length;
  if (idx === lastLinkStyleIdx) idx = (idx + 1) % RU_LINK_STYLES.length;
  lastLinkStyleIdx = idx;
  return RU_LINK_STYLES[idx];
}

export function ruCountryEligible(seedStr: string, showId?: string | null): boolean {
  const divisor = showId === 'bez_granits' ? 2 : 3;
  return fnv1a(seedStr) % divisor === 0;
}
