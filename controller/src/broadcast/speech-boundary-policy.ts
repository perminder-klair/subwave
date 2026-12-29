// One fail-closed boundary for model-written speech. Prompt labels, service
// identifiers and editorial uncertainty language may guide production, but
// none of them may be read to a listener.

export type SpeechBoundaryDrop = 'prompt-leak' | null;

const FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'service field', pattern: /\b(?:episodeBrief|openingHook|closingCallback|evidenceRef|track\.[A-Za-z_]+|preparation\.[A-Za-z_]+|show\.[A-Za-z_]+|facts?|uncertainties?)\b/i },
  { label: 'metadata wording', pattern: /(?:\bmetadata\b|метаданн[а-яё]*)/iu },
  { label: 'editorial certainty', pattern: /(?:держимся\s+за\s+подтверждённ[а-яё]*|документально\s+подтвердить)/iu },
  { label: 'editorial observation', pattern: /(?:это\s+наблюдение,\s*а\s+не\s+факт|наблюдение\s*,?\s*не\s+факт)/iu },
  { label: 'silent card', pattern: /карточк[а-яё]*\s+молчит/iu },
  { label: 'unsupported uncertainty', pattern: /(?:(?:предмет|детал[а-яё]*|происхожд[а-яё]*(?:\s+[а-яё]+)?)\s+(?:не\s+)?подтвержд(?:ён|ен)[аоы]?|не\s+подтвержд(?:ён|ен)[аоы]?\s+(?:предмет|детал[а-яё]*|происхожд[а-яё]*)|за\s+пределами\s+рамки\s+программы)/iu },
  { label: 'editorial field label', pattern: /(?:подтверждённый\s+предмет\s+выпуска|основной\s+вопрос\s+выпуска|контрольн[а-яё]*\s+точк[а-яё]*|редакционн[а-яё]*\s+(?:задач[а-яё]*|угол|аргумент[а-яё]*|пол[ея])|метк[а-яё]*\s+источник[а-яё]*|способ[а-яё]*\s+проверк[а-яё]*)/iu },
  { label: 'serialized object', pattern: /["'][A-Za-z_]+["']\s*:\s*["'{[]|[[{]\s*["'](?:topic|title|artist|text|ref)["']/i },
];

export function speechBoundaryDrop(text: unknown): SpeechBoundaryDrop {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  return FORBIDDEN_PATTERNS.some(({ pattern }) => pattern.test(line)) ? 'prompt-leak' : null;
}

export function speechBoundaryReason(text: unknown): string | null {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  return FORBIDDEN_PATTERNS.find(({ pattern }) => pattern.test(line))?.label ?? null;
}
