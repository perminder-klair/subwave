// Which spoken lines a speech correction (settings.tts.corrections) applies to.
//
// A rule respells a word for a voice reading one language: "Manolo X" →
// "Μανόλο Ίξ" is right only when the line is voiced as Greek, and handed to an
// English line it gives the English voice Greek letters. So a rule may carry a
// `language`, and then applies only to lines spoken in that language. A rule
// without one applies to every line, which is how every rule behaved before
// the field existed, so an upgrade is byte-identical.
//
// The language is the LINE's, not the DJ's: what the voice is told to read
// (audio/tts.ts takes it from the speaker's persona as each line is voiced;
// the station's own voices speak '' = English). A DJ whose language changes
// therefore stops getting the old language's rules from the next line voiced,
// and a rule whose language nobody speaks any more keeps that language: it is
// never widened to "all languages", which would hand its spellings to every
// other voice (the admin shows it as not spoken on air).
//
// Languages compare as base ISO 639-1 codes through util/language-locale.ts,
// so "Greek", "Ελληνικά", "el" and "Greek (Cyprus)" are one language. A
// persona's mix (`alsoSpeaks`) does not count: a line is voiced in the
// persona's main language, so only that language's rules apply to it.
//
// Fails toward not applying: a line in a language the matcher cannot place
// gets only the all-language rules, and a stored rule language it cannot
// place is kept as written and matches no line.

import { languageLocale } from '../util/language-locale.js';

const ENGLISH_RE = /^(?:english\b|en(?:$|[-_]))/i;
// A stored language as written when the matcher cannot place it (lenient load).
export const CORRECTION_LANGUAGE_MAX = 60;

/** The base code a line or rule language compares as ('' is English), or null when unknown. */
export function correctionLanguageOf(language: unknown): string | null {
  const raw = String(language ?? '').trim();
  if (!raw || ENGLISH_RE.test(raw)) return 'en';
  const locale = languageLocale(raw);
  return locale ? locale.split('-')[0].toLowerCase() : null;
}

/** Whether a rule applies to a line spoken in `lineLanguage` (its key from correctionLanguageOf). */
export function correctionApplies(rule: { language?: unknown }, lineKey: string | null): boolean {
  const lang = typeof rule?.language === 'string' ? rule.language : '';
  if (!lang) return true;
  return lineKey !== null && lang === lineKey;
}

/**
 * The rules a line in `lineLanguage` gets, as rules for every line: the admin
 * test reads a line as one language in a voice that may speak another, so the
 * line's language picks the rules here and the voice's never filters them again.
 */
export function correctionsForLine<T extends { from: string; to: string; language?: unknown }>(
  corrections: readonly T[], lineLanguage: unknown,
): { from: string; to: string }[] {
  const lineKey = correctionLanguageOf(lineLanguage);
  return corrections
    .filter((c) => correctionApplies(c, lineKey))
    .map((c) => ({ from: c.from, to: c.to }));
}

/** Load path: absent or blank is no language; a recognised one its code; anything else kept as written. */
export function normalizeCorrectionLanguage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const t = raw.trim();
  if (!t) return undefined;
  return correctionLanguageOf(t) ?? t.slice(0, CORRECTION_LANGUAGE_MAX);
}

/** Save path: absent or blank is no language; a recognised one its code; anything else throws. */
export function validateCorrectionLanguageStrict(raw: unknown, at: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw new Error(`${at}.language must be a string`);
  const t = raw.trim();
  if (!t) return undefined;
  const code = correctionLanguageOf(t);
  if (!code) throw new Error(`${at}.language "${t.slice(0, CORRECTION_LANGUAGE_MAX)}" is not a language the station recognises`);
  return code;
}

export interface CorrectionLanguageOnAir {
  code: string;
  label: string;
  // The personas whose lines are voiced in it; English also covers the station's own voices.
  personas: string[];
}

/**
 * The languages lines are voiced in, for the admin's per-rule pick list:
 * English always (the station's own voices speak it), then each persona's main
 * language in roster order. A persona's mix is left out, since no line is
 * voiced in it; an unplaceable language is left out, since no rule can name it.
 */
export function correctionLanguagesOnAir(personas: readonly unknown[]): CorrectionLanguageOnAir[] {
  const out = new Map<string, CorrectionLanguageOnAir>([['en', { code: 'en', label: correctionLanguageLabel('en'), personas: [] }]]);
  for (const p of personas) {
    const persona = p as { name?: unknown; language?: unknown } | null;
    const code = correctionLanguageOf(persona?.language);
    if (!code) continue;
    let entry = out.get(code);
    if (!entry) {
      entry = { code, label: correctionLanguageLabel(code), personas: [] };
      out.set(code, entry);
    }
    const name = String(persona?.name ?? '').trim();
    if (name) entry.personas.push(name);
  }
  return [...out.values()];
}

export interface CorrectionLanguageChange {
  from: { code: string | null; label: string };
  to: { code: string | null; label: string };
  // Rules set for the old language: they stop applying to this persona's lines.
  stopping: number;
  // Rules set for the new language: they start applying.
  starting: number;
  // Rules for every language: they apply in both, now to the new language too.
  everyLanguage: number;
}

/** What a persona's language change does to the corrections, or null when both name one language. */
export function correctionLanguageChange(
  fromLanguage: unknown, toLanguage: unknown, corrections: readonly { from: string; language?: unknown }[],
): CorrectionLanguageChange | null {
  const from = correctionLanguageOf(fromLanguage);
  const to = correctionLanguageOf(toLanguage);
  if (from === to) return null;
  const count = (code: string | null) => (code === null ? 0 : corrections.filter((c) => c?.language === code).length);
  const side = (code: string | null, raw: unknown) => ({ code, label: code ? correctionLanguageLabel(code) : String(raw ?? '').trim() });
  return {
    from: side(from, fromLanguage),
    to: side(to, toLanguage),
    stopping: count(from),
    starting: count(to),
    everyLanguage: corrections.filter((c) => !(typeof c?.language === 'string' && c.language)).length,
  };
}

const displayNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

/** "Greek" for 'el': the English name the admin lists a code under, else the code. */
export function correctionLanguageLabel(code: string): string {
  try {
    return displayNames.of(code) || code;
  } catch {
    return code;
  }
}
