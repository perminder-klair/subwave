import { z } from 'zod';
import type { ProgrammeFormat } from './programme-format.js';
import { stripEpisodeCta } from './episode-cta.js';

const TEXT_MAX = 320;
const QUESTION_MAX = 240;
const FACT_MAX = 600;
const FACTS_MAX = 8;
const UNCERTAINTIES_MAX = 5;

function textSchema(max: number) {
  return z.string().trim().min(1).max(max);
}

export const episodeBriefDraftSchema = z.object({
  topic: textSchema(TEXT_MAX),
  mainQuestion: textSchema(QUESTION_MAX),
  blocks: z.tuple([textSchema(TEXT_MAX), textSchema(TEXT_MAX), textSchema(TEXT_MAX)]),
  uncertainties: z.array(textSchema(TEXT_MAX)).max(UNCERTAINTIES_MAX),
  openingHook: textSchema(TEXT_MAX),
  closingCallback: textSchema(TEXT_MAX),
});

const factSchema = z.object({
  ref: textSchema(80),
  text: textSchema(FACT_MAX),
});

export const episodeBriefSchema = episodeBriefDraftSchema.extend({
  version: z.literal(1),
  formatKind: textSchema(80),
  facts: z.array(factSchema).max(FACTS_MAX),
  occurrenceId: z.string().trim().min(1).nullable(),
  preparationStamp: z.string().trim().min(1).nullable(),
});

export type EpisodeBriefDraft = z.infer<typeof episodeBriefDraftSchema>;
export type EpisodeBrief = z.infer<typeof episodeBriefSchema>;
export type EpisodeBriefFact = z.infer<typeof factSchema>;

export interface EpisodeBriefPromptView {
  topic: string;
  mainQuestion: string;
  facts: string[];
}

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return stripEpisodeCta(value).slice(0, max);
}

export function clipEpisodeBriefDraft(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const value = raw as Record<string, unknown>;
  const blocks = Array.isArray(value.blocks)
    ? value.blocks.slice(0, 3).map(item => clip(item, TEXT_MAX))
    : value.blocks;
  return {
    ...value,
    topic: clip(value.topic, TEXT_MAX),
    mainQuestion: clip(value.mainQuestion, QUESTION_MAX),
    blocks,
    uncertainties: Array.isArray(value.uncertainties)
      ? value.uncertainties.slice(0, UNCERTAINTIES_MAX).map(item => clip(item, TEXT_MAX))
      : value.uncertainties,
    openingHook: clip(value.openingHook, TEXT_MAX),
    closingCallback: clip(value.closingCallback, TEXT_MAX),
  };
}

export function normalizeEpisodeBrief(raw: unknown): EpisodeBrief | null {
  const parsed = episodeBriefSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function verifiedEpisodeFacts({
  show,
  preparationSubject,
}: {
  show: { name?: unknown; topic?: unknown };
  preparationSubject?: unknown;
}): EpisodeBriefFact[] {
  const facts: EpisodeBriefFact[] = [];
  const name = clip(show.name, TEXT_MAX);
  const subject = clip(preparationSubject, TEXT_MAX);
  if (name) facts.push({ ref: 'show.name', text: `Программа: ${name}` });
  if (subject) facts.push({ ref: 'preparation.subject', text: `Тема разговора: ${subject}` });
  return facts;
}

export function buildEpisodeBrief({
  show,
  format,
  plan,
  draft,
  preparationSubject,
  occurrenceId,
  preparationStamp,
}: {
  show: { id?: unknown; name?: unknown; topic?: unknown; segmentSkill?: unknown };
  format: ProgrammeFormat | null;
  plan?: { angle?: unknown; introNote?: unknown; outroNote?: unknown; features?: Array<{ topic?: unknown }> | null } | null;
  draft?: unknown;
  preparationSubject?: unknown;
  occurrenceId?: string | null;
  preparationStamp?: string | null;
}): EpisodeBrief {
  const parsedDraft = episodeBriefDraftSchema.safeParse(clipEpisodeBriefDraft(draft));
  const supplied = parsedDraft.success ? parsedDraft.data : null;
  const showName = clip(show.name, 120) || 'Программа';
  const topic = supplied?.topic
    || clip(plan?.angle, TEXT_MAX)
    || clip(show.topic, TEXT_MAX)
    || `Авторская музыкальная тема «${showName}»`;
  const mainQuestion = supplied?.mainQuestion
    || clip(`Как в музыке этого выпуска раскрывается тема «${topic}»?`, QUESTION_MAX);
  const featureTopics = (plan?.features || []).map(item => clip(item?.topic, TEXT_MAX)).filter(Boolean);
  const blocks: [string, string, string] = supplied?.blocks || [
    featureTopics[0] || format?.blockLenses[0] || 'сформулировать исходное наблюдение',
    featureTopics[1] || format?.blockLenses[1] || 'проверить контраст в музыке',
    featureTopics[2] || format?.blockLenses[2] || 'свести наблюдения к исходному вопросу',
  ];
  const facts = verifiedEpisodeFacts({ show, preparationSubject });
  const uncertainties = supplied?.uncertainties?.slice(0, UNCERTAINTIES_MAX) || (
    preparationSubject ? [] : ['За пределами рамки программы и выданных источников детали выпуска не подтверждены.']
  );
  return episodeBriefSchema.parse({
    version: 1,
    formatKind: format?.kind || clip(show.segmentSkill, 80) || 'generic-programme',
    topic,
    mainQuestion,
    blocks,
    facts,
    uncertainties,
    openingHook: supplied?.openingHook
      || clip(plan?.introNote, TEXT_MAX)
      || clip(mainQuestion, TEXT_MAX),
    closingCallback: supplied?.closingCallback
      || clip(plan?.outroNote, TEXT_MAX)
      || clip(`Вернуться к вопросу: ${mainQuestion}`, TEXT_MAX),
    occurrenceId: occurrenceId || null,
    preparationStamp: preparationStamp || null,
  });
}

export function episodeBriefIsCurrent(
  brief: EpisodeBrief,
  { occurrenceId, preparationStamp }: { occurrenceId?: string | null; preparationStamp?: string | null },
): boolean {
  return brief.occurrenceId === (occurrenceId || null)
    && brief.preparationStamp === (preparationStamp || null);
}

export function episodeBriefForPrompt(brief: EpisodeBrief): EpisodeBriefPromptView {
  return {
    topic: stripEpisodeCta(brief.topic),
    mainQuestion: stripEpisodeCta(brief.mainQuestion),
    facts: brief.facts.map(fact => stripEpisodeCta(fact.text)).filter(Boolean),
  };
}

export function episodeBriefEvidenceRefs(brief: EpisodeBrief | EpisodeBriefPromptView | null | undefined): string[] {
  if (!brief || !Array.isArray(brief.facts)) return [];
  return brief.facts.map((fact) => typeof fact === 'string' ? fact : fact.text).filter(Boolean);
}

export function episodeBriefPrompt(brief: EpisodeBrief | EpisodeBriefPromptView): string {
  const view = 'version' in brief ? episodeBriefForPrompt(brief) : brief;
  const facts = view.facts.length
    ? view.facts.map(fact => `- ${fact}`).join('\n')
    : '- Сегодня можно говорить только о теме и музыке программы.';
  return `Материал этого выпуска:
Тема: ${view.topic}
Вопрос для разговора: ${view.mainQuestion}
Известные детали:
${facts}
Говори об этом обычными словами слушателя, не называй редакционные поля, метки источников или способы проверки.`;
}
