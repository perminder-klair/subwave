// Normalize language names/native names/ISO codes; unknown languages use the English sample.
// Keep SUB/WAVE untranslated (#349). Static samples need no working LLM.

interface PreviewEntry {
  // Normalized match keys: English name FIRST (languageName returns it), then
  // native name(s) and the ISO 639-1 code.
  keys: string[];
  sample: string;
}

const ENTRIES: PreviewEntry[] = [
  { keys: ['spanish', 'espanol', 'castellano', 'es'],
    sample: 'Estás escuchando SUB/WAVE. Esta es una prueba de voz.' },
  { keys: ['french', 'francais', 'fr'],
    sample: 'Vous écoutez SUB/WAVE. Ceci est un essai de voix.' },
  { keys: ['german', 'deutsch', 'de'],
    sample: 'Du hörst SUB/WAVE. Dies ist eine Sprachvorschau.' },
  { keys: ['italian', 'italiano', 'it'],
    sample: "Stai ascoltando SUB/WAVE. Questa è un'anteprima vocale." },
  { keys: ['portuguese', 'portugues', 'brazilian portuguese', 'pt', 'pt-br'],
    sample: 'Você está ouvindo SUB/WAVE. Esta é uma amostra de voz.' },
  { keys: ['dutch', 'nederlands', 'nl'],
    sample: 'Je luistert naar SUB/WAVE. Dit is een stemvoorbeeld.' },
  { keys: ['turkish', 'turkce', 'tr'],
    sample: 'SUB/WAVE dinliyorsunuz. Bu bir ses önizlemesidir.' },
  { keys: ['polish', 'polski', 'pl'],
    sample: 'Słuchasz SUB/WAVE. To jest próbka głosu.' },
  { keys: ['russian', 'russkij', 'русский', 'ru'],
    sample: 'Вы слушаете SUB/WAVE. Это образец голоса.' },
  { keys: ['ukrainian', 'украинська', 'українська', 'uk'],
    sample: 'Ви слухаєте SUB/WAVE. Це зразок голосу.' },
  { keys: ['czech', 'cestina', 'cs'],
    sample: 'Posloucháte SUB/WAVE. Toto je ukázka hlasu.' },
  // 'slovencina' is the normalized form of "slovenčina" (diacritics stripped).
  { keys: ['slovak', 'slovencina', 'sk'],
    sample: 'Počúvate SUB/WAVE. Toto je ukážka hlasu.' },
  { keys: ['swedish', 'svenska', 'sv'],
    sample: 'Du lyssnar på SUB/WAVE. Det här är ett röstprov.' },
  { keys: ['norwegian', 'norsk', 'no', 'nb'],
    sample: 'Du hører på SUB/WAVE. Dette er en stemmeprøve.' },
  { keys: ['danish', 'dansk', 'da'],
    sample: 'Du lytter til SUB/WAVE. Dette er en stemmeprøve.' },
  { keys: ['finnish', 'suomi', 'fi'],
    sample: 'Kuuntelet SUB/WAVE-kanavaa. Tämä on ääninäyte.' },
  { keys: ['greek', 'ellinika', 'ελληνικα', 'el'],
    sample: 'Ακούτε το SUB/WAVE. Αυτή είναι μια δοκιμή φωνής.' },
  { keys: ['romanian', 'romana', 'ro'],
    sample: 'Ascultați SUB/WAVE. Aceasta este o mostră de voce.' },
  { keys: ['hungarian', 'magyar', 'hu'],
    sample: 'A SUB/WAVE adását hallgatod. Ez egy hangminta.' },
  { keys: ['japanese', 'nihongo', '日本語', 'ja'],
    sample: 'SUB/WAVEをお聴きいただいています。これは音声プレビューです。' },
  { keys: ['chinese', 'mandarin', 'zhongwen', '中文', '普通话', 'zh', 'zh-cn'],
    sample: '您正在收听 SUB/WAVE。这是一段语音试听。' },
  { keys: ['korean', 'hangugeo', '한국어', 'ko'],
    sample: 'SUB/WAVE를 듣고 계십니다. 이것은 음성 미리듣기입니다.' },
  { keys: ['hindi', 'हिन्दी', 'हिंदी', 'hi'],
    sample: 'आप SUB/WAVE सुन रहे हैं। यह एक आवाज़ का नमूना है।' },
  { keys: ['marathi', 'मराठी', 'mr'],
    sample: 'तुम्ही SUB/WAVE ऐकत आहात. हा आवाजाचा नमुना आहे.' },
  { keys: ['kannada', 'ಕನ್ನಡ', 'kn'],
    sample: 'ನೀವು SUB/WAVE ಕೇಳುತ್ತಿದ್ದೀರಿ. ಇದು ಧ್ವನಿಯ ಮಾದರಿ.' },
  { keys: ['tamil', 'தமிழ்', 'ta'],
    sample: 'நீங்கள் SUB/WAVE கேட்கிறீர்கள். இது குரல் மாதிரி.' },
  { keys: ['malayalam', 'മലയാളം', 'ml'],
    sample: 'നിങ്ങൾ SUB/WAVE കേൾക്കുകയാണ്. ഇതൊരു ശബ്ദ മാതൃകയാണ്.' },
  { keys: ['telugu', 'తెలుగు', 'te'],
    sample: 'మీరు SUB/WAVE వింటున్నారు. ఇది స్వర నమూనా.' },
  { keys: ['punjabi', 'panjabi', 'ਪੰਜਾਬੀ', 'pa'],
    sample: 'ਤੁਸੀਂ SUB/WAVE ਸੁਣ ਰਹੇ ਹੋ। ਇਹ ਇੱਕ ਆਵਾਜ਼ ਦਾ ਨਮੂਨਾ ਹੈ।' },
  { keys: ['arabic', 'العربية', 'ar'],
    sample: 'أنت تستمع إلى SUB/WAVE. هذه معاينة صوتية.' },
  { keys: ['hebrew', 'עברית', 'he'],
    sample: 'אתם מאזינים ל-SUB/WAVE. זוהי דוגמת קול.' },
  { keys: ['vietnamese', 'tieng viet', 'vi'],
    sample: 'Bạn đang nghe SUB/WAVE. Đây là bản nghe thử giọng nói.' },
  { keys: ['thai', 'ไทย', 'th'],
    sample: 'คุณกำลังฟัง SUB/WAVE นี่คือตัวอย่างเสียง' },
  { keys: ['indonesian', 'bahasa indonesia', 'id'],
    sample: 'Anda sedang mendengarkan SUB/WAVE. Ini adalah contoh suara.' },
  // English is the caller's fallback anyway, but an explicit "English" should
  // match rather than read as an unknown language.
  { keys: ['english', 'en', 'en-gb', 'en-us'],
    sample: "You're listening to SUB/WAVE. This is a voice preview." },
];

// "Türkçe" → "turkce": lowercase, strip combining marks, collapse whitespace.
function normalizeLanguage(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const LOOKUP = new Map<string, PreviewEntry>();
// Names only, for finding a language inside a longer phrase: a two-letter code
// is also an ordinary word ("it", "no", "de"), so codes match whole or not at all.
const BY_WORD = new Map<string, PreviewEntry>();
for (const entry of ENTRIES) {
  for (const key of entry.keys) {
    const k = normalizeLanguage(key);
    LOOKUP.set(k, entry);
    if (!/^[a-z]{2}(-[a-z]{2})?$/.test(k)) BY_WORD.set(k, entry);
  }
}

// The one entry a free-text language names, or null. Whole text first, then a
// code with a region ("fr-CA", "de_AT"), then the single language named in a
// phrase ("Brazilian Portuguese", "English (UK)"). A phrase naming two is not
// placed: "English and French" says nothing about which one a line is in.
function placeLanguage(language: unknown): PreviewEntry | null {
  if (typeof language !== 'string') return null;
  const text = normalizeLanguage(language);
  if (!text) return null;
  const whole = LOOKUP.get(text);
  if (whole) return whole;
  const code = /^([a-z]{2})[-_][a-z0-9_-]+$/.exec(text);
  if (code) return LOOKUP.get(code[1]) ?? null;
  const named = new Set<PreviewEntry>();
  for (const word of text.match(/[\p{L}\p{M}]+/gu) ?? []) {
    const entry = BY_WORD.get(word);
    if (entry) named.add(entry);
  }
  return named.size === 1 ? [...named][0] : null;
}

/** The lowercase English name of the language, or null when it can't be placed.
 *  PocketTTS picks its model from this (audio/pocket-tts-language.ts), so the
 *  preview sentence and the model that reads it always agree. */
export function languageName(language: unknown): string | null {
  return placeLanguage(language)?.keys[0] ?? null;
}

// The localized preview sentence, or null when empty/unrecognized.
export function localizedPreviewText(language?: string): string | null {
  return placeLanguage(language)?.sample ?? null;
}
