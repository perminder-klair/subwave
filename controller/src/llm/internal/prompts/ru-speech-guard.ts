// Russian FM speech-quality guard for Underground Hall (RADIO-39 / RADIO-39b).
// Pure, side-effect-free helpers: track title/artist cleanup, humanized Russian
// genre & instrument formatters, speaker-prefix sanitizer, consecutive-turn
// merger for free-length exchanges, cliché/parasite & recap repetition detector
// with targeted retry note, exchange structural guards (chat & double-signoff),
// rotating link styles, and deterministic country-mention gating.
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

const LEADING_TRACK_NUM_RE = /^(?:[-–—]\s*)?\d{1,2}\s*(?:[-–—.]\s+|\s+[-–—]\s+)/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const RU_PLACEHOLDER_ALBUMS = new Set([
  '[unknown album]', 'unknown album', 'unknown', 'untitled',
  'selftitled', 'self-titled', 'self titled',
  'single', 'ep', 'lp', 'demo', 'promo',
  'jamendo', 'ccmixter', 'dogmazic', 'openverse',
]);

function normRuToken(v: unknown): string {
  return String(v ?? '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normRuCompact(v: unknown): string {
  return normRuToken(v).replace(/\s+/g, '');
}

/** Reject placeholder albums (Selftitled, DEMO, [Unknown Album], bare years, or artist/title duplicates). */
export function isRuPlaceholderAlbum(album: unknown, artist?: unknown, title?: unknown): boolean {
  const raw = String(album ?? '').trim();
  if (!raw) return true;
  const low = raw.toLowerCase();
  if (RU_PLACEHOLDER_ALBUMS.has(low)) return true;
  if (/^\[?unknown/i.test(low)) return true;
  if (/^\d{4}$/.test(raw)) return true;
  const normAlb = normRuToken(raw);
  if (!normAlb) return true;
  if (artist && normAlb === normRuToken(artist)) return true;
  if (title && normAlb === normRuToken(title)) return true;
  return false;
}

function stripArtistFromSlug(spaced: string, cleanArtist: string): string {
  const normArtist = normRuToken(cleanArtist);
  const compactArtist = normRuCompact(cleanArtist);
  if (!normArtist) return spaced;
  const words = spaced.split(/\s+/).filter(Boolean);
  const artistWords = normArtist.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return spaced;

  // Leading / trailing multi-word artist match
  if (words.length > artistWords.length) {
    if (normRuToken(words.slice(0, artistWords.length).join(' ')) === normArtist) {
      return words.slice(artistWords.length).join(' ').trim();
    }
    if (normRuToken(words.slice(words.length - artistWords.length).join(' ')) === normArtist) {
      return words.slice(0, words.length - artistWords.length).join(' ').trim();
    }
  }
  // Leading / trailing compact handle match (e.g. BassManu51 <-> bassmanu51)
  if (compactArtist.length >= 3) {
    if (normRuCompact(words[0]) === compactArtist) return words.slice(1).join(' ').trim();
    if (normRuCompact(words[words.length - 1]) === compactArtist) return words.slice(0, -1).join(' ').trim();
  }
  return spaced;
}

/** Clean track titles before handing them to Russian DJ prompts / TTS. */
export function cleanRuTrackTitle(title: unknown, artist?: unknown): string {
  const raw = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  let out = raw;
  const cleanArtist = cleanRuArtistName(artist);

  // Strip leading track numbers with explicit punctuation separator ("- 01 - Song", "03. Song").
  out = out.replace(LEADING_TRACK_NUM_RE, '').trim();

  // Strip duplicated "Artist - Title" / "Artist — Title" prefix.
  if (cleanArtist.length >= 2) {
    const prefixRe = new RegExp(`^${escapeRe(cleanArtist)}\\s*[-–—]\\s+`, 'i');
    out = out.replace(prefixRe, '');
  }

  // Strip track number if it followed the artist prefix ("Artist - 02. Song").
  out = out.replace(LEADING_TRACK_NUM_RE, '').trim();

  // Strip technical / SEO suffixes in parentheses or brackets.
  out = out.replace(TECH_PARENS_RE, '').trim();

  // Turn raw snake_case filenames or multi-hyphen slugs (no spaces) into words
  // and drop leading/trailing artist tokens if present.
  if (!out.includes(' ') && out.includes('_')) {
    let spaced = out.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanArtist.length >= 2) spaced = stripArtistFromSlug(spaced, cleanArtist);
    if (spaced && spaced === spaced.toLowerCase()) {
      spaced = spaced.charAt(0).toUpperCase() + spaced.slice(1);
    }
    out = spaced;
  } else if (!out.includes(' ') && (out.match(/-/g)?.length ?? 0) >= 2) {
    let spaced = out.replace(/-+/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanArtist.length >= 2) spaced = stripArtistFromSlug(spaced, cleanArtist);
    if (spaced && spaced === spaced.toLowerCase()) {
      spaced = spaced.charAt(0).toUpperCase() + spaced.slice(1);
    }
    out = spaced;
  }

  out = out.replace(/\s+/g, ' ').trim();
  return out || raw;
}

const RU_GENERIC_INSTRUMENT_KEYS = new Set([
  'guitar', 'chitarra', 'gitarre',
  'electricguitar', 'acousticguitar',
  'drums', 'bass', 'bassguitar', 'electricbass',
  'synthesizer', 'synth',
]);

const RU_INSTRUMENT_MAP: Record<string, string> = {
  guitar: 'гитара',
  chitarra: 'гитара',
  gitarre: 'гитара',
  electricguitar: 'электрогитара',
  acousticguitar: 'акустическая гитара',
  drums: 'ударные',
  bass: 'бас-гитара',
  bassguitar: 'бас-гитара',
  electricbass: 'бас-гитара',
  synthesizer: 'синтезатор',
  synth: 'синтезатор',
  strings: 'струнные',
  piano: 'фортепиано',
  electricpiano: 'электропиано',
  saxophone: 'саксофон',
  wind: 'духовые',
  brass: 'медные духовые',
  percussion: 'перкуссия',
  drummachine: 'драм-машина',
  classicalguitar: 'классическая гитара',
  slideguitar: 'слайд-гитара',
  acousticbass: 'акустический бас',
  doublebass: 'контрабас',
  banjo: 'банджо',
  harmonica: 'губная гармоника',
  sampler: 'сэмплер',
  organ: 'орган',
  electricorgan: 'орган',
  hammond: 'орган Хаммонд',
  flute: 'флейта',
  mandolin: 'мандолина',
  trumpet: 'труба',
  cello: 'виолончель',
  glockenspiel: 'колокольчики',
  bells: 'колокола',
  ukulele: 'укулеле',
  orchestra: 'оркестр',
};

/**
 * Map raw Jamendo / club-track-meta instrument tags into clean Russian names.
 * Drops non-instruments (`electroamplified`, `computer`, `voice`, `beat`) and
 * unmapped raw ASCII tags so they never leak on air.
 */
export function formatRuInstruments(
  rawList?: readonly string[] | null,
  opts: { notableOnly?: boolean } = {},
): string[] {
  if (!Array.isArray(rawList)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    const key = String(raw ?? '').trim().toLowerCase();
    if (!key) continue;
    if (opts.notableOnly && RU_GENERIC_INSTRUMENT_KEYS.has(key)) continue;
    const mapped = RU_INSTRUMENT_MAP[key];
    if (!mapped || seen.has(mapped)) continue;
    seen.add(mapped);
    out.push(mapped);
  }
  return out;
}

const RU_GENRE_MAP: Record<string, string> = {
  rock: 'рок',
  rock_and_roll: 'рок-н-ролл',
  'rock-and-roll': 'рок-н-ролл',
  punk: 'панк',
  post_punk: 'пост-панк',
  'post-punk': 'пост-панк',
  new_wave: 'нью-вейв',
  'new-wave': 'нью-вейв',
  indie: 'инди',
  alternative: 'альтернатива',
  metal: 'метал',
  blues: 'блюз',
  jazz: 'джаз',
  reggae: 'регги',
  dub: 'даб',
  folk: 'фолк',
  bard: 'авторская песня',
  country: 'кантри',
  electronic: 'электроника',
  ambient: 'эмбиент',
  trip_hop: 'трип-хоп',
  'trip-hop': 'трип-хоп',
  triphop: 'трип-хоп',
  hip_hop: 'хип-хоп',
  'hip-hop': 'хип-хоп',
  hiphop: 'хип-хоп',
  pop: 'поп',
  classical: 'классика',
  world: 'этническая сцена',
  funk: 'фанк',
  soul: 'соул',
};

/**
 * Format internal SUB/WAVE genre slugs into natural Russian labels.
 * Disambiguates `funk_soul` using `clubTags` so DeepSeek never says «фанк с соулом».
 */
export function formatRuGenres(
  genres?: readonly string[] | null,
  clubTags?: readonly string[] | null,
): string[] {
  if (!Array.isArray(genres)) return [];
  const tags = new Set((Array.isArray(clubTags) ? clubTags : []).map((t) => String(t ?? '').trim().toLowerCase()));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of genres) {
    const key = String(raw ?? '').trim().toLowerCase();
    if (!key) continue;
    let label: string;
    if (key === 'funk_soul' || key === 'funk / soul') {
      const hasFunk = tags.has('funk') || tags.has('afrobeat') || tags.has('disco');
      const hasSoul = tags.has('soul') || tags.has('rnb');
      label = hasFunk && !hasSoul ? 'фанк' : hasSoul && !hasFunk ? 'соул' : 'соул-фанк';
    } else {
      label = RU_GENRE_MAP[key] ?? key.replace(/_/g, ' ');
    }
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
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
  {
    label: 'тот самый / тот случай',
    match: /(?:^|[^а-яё])(?:(?:(?:ровно|как\s+раз|это|вот|именно)\s+)?тот\s+случай(?:,\s*когда)?|тот\s+сам[а-яё]*|та\s+сам[а-яё]*|то\s+сам[а-яё]*|те\s+сам[а-яё]*|того\s+сам[а-яё]*|той\s+сам[а-яё]*|(?:с|в|на)\s+тем\s+самым|(?:в|на)\s+том\s+самом)(?![а-яё])/iu,
  },
  { label: 'дикторский штамп «а теперь»', match: /(?:^|[.!?…]\s+)(?:а\s+теперь(?:\s+у\s+нас)?|далее\s+в\s+эфире)(?=[\s,:;—-])/iu },
  { label: 'как раз то, что нужно', match: /(?:как\s+раз|ровно)\s+то,\s*что\s+нужно/iu },
  { label: 'именно / вот именно', match: /(?:^|\n)\s*(?:вот\s+именно|именно(?=[.,!?;:—–\s]|$)|тут\s+не\s+поспорю|полностью\s+соглас[а-яё]*)/imu },
  { label: 'врываемся', match: /врыва/iu },
  { label: 'врубай / врубаем', match: /вруба/iu },
  { label: 'погнали', match: /погнал/iu },
  { label: 'погромче', match: /погромч|громкость\s+повыш/iu },
  { label: 'на полную / по полной', match: /(?:на\s+полную|по\s+полной)(?![а-яё])/iu },
  { label: 'встряхнитесь', match: /встряхн/iu },
  { label: 'не сбавляем обороты', match: /сбавля[а-яё]*\s+оборот/iu },
  { label: 'без лишних слов / без лишней…', match: /(?:^|[^а-яё])без\s+лишн[а-яё]+/iu },
  { label: 'вайб', match: /(?:^|[^а-яё])вайб/iu },
  { label: 'мурашки', match: /мурашк/iu },
  {
    label: 'калька про ухо/уши',
    match: /(?:став|держ|востр)[а-яё]*\s+(?:[^\s.,!?;:()«»"]+\s+){0,2}ух[оа]|держ[а-яё]*\s+уши\s+(?:открыт[а-яё]*|на\s+месте|востро)/iu,
  },
  { label: 'доживи остаток', match: /дожив[а-яё]*\s+остаток/iu },
  { label: 'на воздухе', match: /(?:звуч|трек|игра)[а-яё]*\s+на\s+воздухе/iu },
  { label: 'с низкой/высокой энергией', match: /с\s+(?:низкой|высокой|средней)\s+энергией/iu },
  { label: 'гитарный нерв', match: /гитарн[а-яё]*\s+нерв/iu },
  { label: 'честный звук / по совести', match: /честн[а-яё]*\s+(?:звук|шум|дисторшн)|не\s+по\s+календарю,\s*а\s+по\s+совести/iu },
  { label: 'переносимся в страну', match: /переносимся\s+в\s+[А-ЯЁ]|прыгаем\s+прямиком/u },
  { label: 'год в кривом падеже', match: /год\s+две\s+тысячи\s+[а-яё]+ого/iu },
  { label: 'приветствие по времени суток', match: /(?:^|[^а-яё])добр(?:ое\s+утр|ого\s+утр|ый\s+ден|ого\s+дн|ый\s+вечер|ого\s+вечер|ой\s+ноч|ая\s+ноч)/iu },
  {
    label: 'пустой зал/эфир',
    match: /(?:зал|клуб|бар|лобби|эфир)[а-яё]*\s+(?:[^\s.,!?;:()«»"]+\s+){0,2}пуст[а-яё]*|пуст[а-яё]+\s+(?:[^\s.,!?;:()«»"]+\s+){0,2}(?:зал|клуб|бар|лобби|эфир)[а-яё]*|никого\s+нет|ни\s+души|пока\s+(?:народ|люди|гости)\s+не\s+подтян/iu,
  },
  { label: 'вводный паразит', match: /кстати,\s*слушател|слушател[а-яё]*,\s*кстати|честно\s+говоря/iu },
  {
    label: 'дежурные благодарности',
    match: /спасибо\s+(?:тебе\s+)?за\s+(?:компан|эфир|разговор)|спасибо,\s*(?:джимми|марта)|спасибо,\s*что\s+(?:были|оставал[а-яё]*)\s+с\s+нами/iu,
  },
  { label: 'штамп «не про X, а про Y»', match: /не\s+про\s+[а-яё]+,\s*а\s+про\s+[а-яё]+/iu },
  {
    label: 'мета-комментарий про поиск в сети',
    match: /(?:в\s+сети|в\s+интернете|в\s+поиске)\s+про\s+(?:эту\s+группу|них|него|неё|нее|артиста|команду)|поиск\s+выда[её]т/iu,
  },
  { label: 'сырой тег electroamplified', match: /electroamplified|electricguitar|acousticguitar|drummachine/i },
  { label: 'утечка сырых тегов карточки', match: /(?:^|[^а-яё])тег[иаов]?\s+[a-z][a-z\s,&-]{2,}/iu },
  { label: 'тихо и по делу', match: /тихо\s+и\s+по\s+делу/iu },
  { label: 'без спешки / без суеты', match: /(?:^|[^а-яё])без\s+(?:спешк[а-яё]*|сует[а-яё]*)/iu },
  { label: 'штамп про воздух/дыхание комнаты', match: /(?:воздух[а-яё]*|дыхани[а-яё]*)\s+(?:в\s+)?комнат[а-яё]*|жив[её]т\s+в\s+помещени[а-яё]*|слышно\s+(?:само\s+)?помещени[а-яё]*/iu },
  { label: 'штамп про паузы/тишину в нотах', match: /(?:пауз[а-яё]*|расстояни[а-яё]*)\s+между\s+нотами|тишин[а-яё]*\s+(?:в\s+запис[а-яё]*|и\s+чистая)|вед[её]т\s+(?:всю\s+)?эту\s+тишин/iu },
  { label: 'описание музыки через отрицание', match: /(?:не\s+пытается|не\s+старается)\s+(?:тебя\s+)?(?:ничем\s+|кому-то\s+|никому\s+)?(?:быть\s+громче|казаться|удив[а-яё]*|доказ[а-яё]*)|без\s+желания\s+кому-то\s+что-то\s+доказать|оставляет\s+место,\s*чтобы\s+услышать\s+собственные\s+мысли|песня\s+сама\s+себя\s+не\s+объясняет/iu },
  { label: 'шаблонное поддакивание', match: /(?:^|\n)\s*(?:вот\s+и\s+я\s+про\s+то|вот\s+и\s+славно|да,\s*там\s+тембр)(?=[.,!?;:—–\s]|$)/imu },
  { label: 'кривая мизансцена / галлюцинация', match: /садись\s+поближе|бумаж[а-яё]*\s+на\s+полях|кто\s+на\s+волне|ночной\s+камерный\s+час,\s*значит/iu },
  { label: 'упоминание барной стойки/реквизита', match: /(?:^|[^а-яё])(?:(?:на|у|за|в|к|со|по)\s+стойк[а-яё]*|хозяин[а-яё]*\s+стойк[а-яё]*|барн[а-яё]+\s+стойк[а-яё]*|постав[а-яё]+\s+(?:[^\s.,!?;:()«»"]+\s+){0,2}табличк[а-яё]*|фолк[а-яё]*\s+с\s+гирлянд[а-яё]*)/iu },
  { label: 'ложное обещание ответа в чате', match: /тебе\s+там\s+(?:точно\s+|обязательно\s+)?ответят|точно\s+ответим/iu },
  { label: 'обрыв соведущего / псевдофилософия', match: /рассказывай,\s*только\s+коротко|переста[её]т\s+быть\s+[а-яё]+\s+и\s+становится|честнее\s+люб[а-яё]+\s+слов/iu },
  { label: 'выдуманная аудиокритика', match: /внутренн[а-яё]+\s+пульс|не\s+отпускает\s+до\s+(?:самого\s+)?конца|звучит\s+(?:очень\s+)?по-своему|слышна\s+своя\s+интонация|мелодия\s+держит|(?:плотн|мягк|тягуч)[а-яё]+\s+грув[а-яё]*|держат\s+друг\s+друга\s+за\s+руки|мне\s+нравится,\s*(?:что|как)\s+/iu },
  { label: 'поучения слушателю / самооценка эфира', match: /слушать\s+внимательно|о\s+ч[её]м\s+послушать\s+и\s+подумать|настройся\s+на\s+|было\s+тепло\s+и\s+по-домашнему|подборка\s+(?:сегодня\s+)?получилась/iu },
];

const STEM_STOPWORDS = new Set([
  'андег', 'прогр', 'музык', 'слуша', 'альбо', 'групп', 'песня', 'песен',
  'песне', 'песню', 'трека', 'треко', 'студи', 'джимм', 'марта', 'марты',
  'марте', 'марту', 'эфире', 'эфира', 'клуба', 'клубе', 'сегод', 'сейча',
  'прост', 'очень', 'более', 'котор', 'можно', 'нужно', 'будет', 'здесь',
  'после', 'перед', 'между', 'через', 'дальш', 'потом', 'снова', 'опять',
  'всегд', 'никог', 'когда', 'почти', 'вмест', 'рядом', 'тольк', 'вообщ',
  'кстат', 'знаеш', 'давай', 'звучи', 'звуча', 'играе', 'играл', 'гитар',
  'вокал', 'голос', 'ритма', 'жанра', 'сцена', 'сцены', 'сцене',
]);

const BIGRAM_STOPWORDS = new Set([
  'анде', 'холл', 'прог', 'музы', 'слуш', 'альб', 'груп', 'песн', 'трек',
  'студ', 'джим', 'март', 'эфир', 'клуб', 'сего', 'сейч', 'прос', 'очен',
  'боле', 'кото', 'можн', 'нужн', 'буде', 'здес', 'посл', 'пере', 'межд',
  'чере', 'даль', 'снов', 'опят', 'всег', 'когд', 'почт', 'вмес', 'рядо',
  'толь', 'вооб', 'кста', 'знае', 'дава', 'звуч', 'игра', 'гита', 'вока',
  'голо', 'ритм', 'жанр', 'сцен', 'след', 'выпу', 'часа', 'часе', 'стой',
  'лобб', 'этот', 'этой', 'этом', 'этих', 'наши', 'наше', 'ваши', 'ваше',
  'свои', 'свое', 'свой', 'если', 'ведь', 'даже', 'было', 'были', 'быть',
  'меня', 'тебя', 'себя', 'него', 'ними', 'один', 'одна', 'одно', 'пару',
]);

function cyrWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .match(/[а-я]{6,}/g) ?? [];
}

function extractContentBigrams(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const clauses = text.toLowerCase().replace(/ё/g, 'е').split(/[.!?;:—–\n]+/);
  for (const clause of clauses) {
    const words = clause.match(/[а-я]+/g) ?? [];
    for (let i = 0; i < words.length - 1; i += 1) {
      const w1 = words[i];
      const w2 = words[i + 1];
      const biStem = (w: string) => w.slice(0, w.length <= 6 ? 3 : 4);
      if (w1 === 'без' && w2.length >= 5 && !STEM_STOPWORDS.has(w2.slice(0, 5))) {
        const key = `без_${biStem(w2)}`;
        if (!out.has(key)) out.set(key, `${w1} ${w2}`);
      } else if (
        w1.length >= 4 &&
        w2.length >= 4 &&
        !BIGRAM_STOPWORDS.has(w1.slice(0, 4)) &&
        !BIGRAM_STOPWORDS.has(w2.slice(0, 4))
      ) {
        const key = `${biStem(w1)}_${biStem(w2)}`;
        if (!out.has(key)) out.set(key, `${w1} ${w2}`);
      }
    }
  }
  return out;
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
    const m = rule.match.exec(cleaned);
    if (m) {
      const snippet = m[0].replace(/^[^\p{L}\p{N}«»"“”]+/u, '').trim().slice(0, 60);
      found.push(snippet ? `${rule.label} («${snippet}»)` : rule.label);
    }
  }

  if (opts.recap) {
    const recapLines = String(opts.recap)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const stemCounts = new Map<string, { word: string; lines: number }>();
    const recapBigrams = new Map<string, string>();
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
      for (const [k, phrase] of extractContentBigrams(stripped)) {
        if (!recapBigrams.has(k)) recapBigrams.set(k, phrase);
      }
    }
    const ownStems = new Set(cyrWords(cleaned).map((w) => w.slice(0, 5)));
    let stemHits = 0;
    for (const [stem, info] of stemCounts) {
      if (info.lines >= 2 && ownStems.has(stem)) {
        found.push(`повтор «${info.word}»`);
        stemHits += 1;
        if (stemHits >= 2) break;
      }
    }
    let bigramHits = 0;
    for (const [k, phrase] of extractContentBigrams(cleaned)) {
      if (recapBigrams.has(k)) {
        found.push(`повтор оборота «${phrase}»`);
        bigramHits += 1;
        if (bigramHits >= 2) break;
      }
    }
  }

  return found;
}

const CHAT_MENTION_RE = /(?:^|[^а-яё])(?:чат[а-яё]*|лобби|заявк[а-яё]*|заказывай[а-яё]*)(?![а-яё])/iu;
const SIGNOFF_RE =
  /(?:^|[^а-яё])(?:до\s+(?:встречи|следующ[а-яё]+\s+(?:раз[а-яё]*|выпуск[а-яё]*|эфир[а-яё]*)|связи|скорого)|увидимся|услышимся|прощаемся|всего\s+доброго)(?![а-яё])/iu;

export function countRuChatMentions(lines: readonly { text: string }[]): number {
  let count = 0;
  for (const l of lines) {
    if (CHAT_MENTION_RE.test(String(l?.text ?? ''))) count += 1;
  }
  return count;
}

export function hasRuDoubleSignoff(lines: readonly { text: string }[]): boolean {
  let count = 0;
  for (const l of lines) {
    if (SIGNOFF_RE.test(String(l?.text ?? ''))) count += 1;
  }
  return count >= 2;
}

export function ruSpeechRetryNote(violations: readonly string[], draftText?: string): string {
  const draftBlock = draftText && draftText.trim()
    ? `\nОТКЛОНЁННЫЙ ЧЕРНОВИК:\n${draftText.trim()}\n`
    : '';
  return `\n\nРЕДАКТУРА ЭФИРА:${draftBlock}В черновике найдены нарушения: ${violations.join('; ')}. Перепиши реплику/диалог живым, естественным языком профессионального FM-ведущего — сохрани смысл и обязательные элементы (название программы в интро, проверенные факты), но полностью убери перечисленные нарушения, штампы и повторы.`;
}

/** Accept a Russian guard retry only when it strictly lowers the violation count. */
export function shouldAcceptRuRetry(
  initialViolations: readonly string[],
  retryViolations: readonly string[],
): boolean {
  return retryViolations.length < initialViolations.length;
}

const RU_LINK_STYLES: readonly string[] = [
  'Подача подводки: лаконичный FM-анонс — назови исполнителя и трек в эфире, добавь 1 сухой факт из Sleeve Notes (альбом или год выпуска, если есть). Без оценки звука и без метафор.',
  'Подача подводки: короткий фактологический переход от предыдущего артиста к новому треку в эфире (кто звучит сейчас + год или страна из Sleeve Notes, если указаны). Никаких выдуманных описаний мелодии, вокала или ритма.',
  'Подача подводки: одна чёткая фраза радиоведущего — кто сейчас в эфире, название композиции и деталь из карточки (альбом, год, инструментал или первая ротация). Без личных оценок («мне нравится») и без обыгрывания перевода названия.',
  'Подача подводки: сухо и профессионально в 1 короткое предложение — объяви артиста и трек в эфире (плюс альбом или год из Sleeve Notes, если есть), и сразу дай звучать музыке.',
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
