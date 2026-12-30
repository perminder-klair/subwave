// One editorial CTA for the end of a programme episode. Model output may
// repeat, relocate or paraphrase a call to action; it never owns the final
// wording or placement.
export const EPISODE_CTA_CONFIG = Object.freeze({
  ru: {
    text: 'Пишите в чат лобби клуба.',
    signOff: 'До встречи.',
  },
  en: {
    text: 'Send us a message in the lobby chat.',
    signOff: 'Until next time.',
  },
});

export interface EpisodeCtaSpeaker {
  persona: unknown;
  text: string;
  [key: string]: unknown;
}

const CTA_CUE = /(?:\b(?:subscribe|follow us|leave (?:us )?a comment|comment below|send us|share your thoughts|share this|sign up|join us|tell us|call in|request a song|link in bio|visit our|lobby chat|stay tuned)\b|(?:^|[^\p{L}])(?:подпишитесь|подписывайтесь|напиш(?:и|ите)|пиш(?:и|ите)(?: нам| в чат)?|остав(?:ьте|ляйте)?(?: заявку| комментарий| комментарии)|закаж(?:и|ите)|заказывайте|делитесь|переходите по ссылке|чат(?:а|е|ом|у)?|лобби|комментари(?:й|и|ях)?|заявк(?:а|и|у)?)(?=$|[^\p{L}]))/iu;

export function containsEpisodeCta(text: unknown): boolean {
  return CTA_CUE.test(String(text ?? ''));
}

export function stripEpisodeCta(text: unknown): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean || !containsEpisodeCta(clean)) return clean;
  return (clean.match(/[^.!?…]+(?:[.!?…]+|$)/gu) || [clean])
    .map(part => part.trim())
    .filter(part => part && !containsEpisodeCta(part))
    .join(' ');
}

export function episodeCtaCopy(language?: unknown): { text: string; signOff: string } {
  return /^ru/i.test(String(language || '')) ? EPISODE_CTA_CONFIG.ru : EPISODE_CTA_CONFIG.en;
}

export function finalizeEpisodeText(
  text: unknown,
  persona: { language?: unknown } | null | undefined,
): string {
  const body = stripEpisodeCta(text);
  const copy = episodeCtaCopy(persona?.language);
  return [body, copy.text, copy.signOff].filter(Boolean).join(' ');
}

export function finalizeEpisodeLines<T extends EpisodeCtaSpeaker>(
  lines: readonly T[],
  persona: unknown,
): T[] {
  const clean = lines
    .map(line => ({ ...line, text: stripEpisodeCta(line.text) }))
    .filter(line => line.text) as T[];
  const language = (persona as { language?: unknown } | null | undefined)?.language;
  const copy = episodeCtaCopy(language);
  return [
    ...clean,
    { persona, text: copy.text } as T,
    { persona, text: copy.signOff } as T,
  ];
}
