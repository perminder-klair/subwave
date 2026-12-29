import { z } from 'zod';

export const MIDSHOW_MIN_LINES = 4;
export const MIDSHOW_MAX_LINES = 8;

export const OPINION_MARKERS = ['мне кажется', 'меня зацепило', 'для меня'] as const;
export const MARKED_OPINION_RULE = 'Любое впечатление или субъективное мнение явно маркируй одной из форм «мне кажется», «меня зацепило», «для меня»; не утверждай ничего сверх выданных сведений.';

export function markedOpinionRule(language?: string): string {
  return /^ru/i.test(String(language || ''))
    ? MARKED_OPINION_RULE
    : 'Explicitly mark any subjective opinion or impression as such (for example, “it seems to me” or “for me”); make no claim without supplied evidence.';
}

export function isMarkedImpression(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const normalized = text.trim().toLocaleLowerCase('ru');
  return OPINION_MARKERS.some(marker => normalized.includes(marker));
}

const EVIDENCE_CONTROL_KEYS = new Set(['mode', 'groundingRules', 'available', 'found', 'error']);

export function populatedEvidenceRefs(
  value: unknown,
  path = '',
): string[] {
  const leaf = path.split('.').at(-1);
  if (value == null || (leaf && EVIDENCE_CONTROL_KEYS.has(leaf))) return [];
  if (Array.isArray(value)) {
    return value.length ? [path].filter(Boolean) : [];
  }
  if (typeof value === 'object') {
    const refs: string[] = [];
    for (const [key, child] of Object.entries(value)) {
      if (EVIDENCE_CONTROL_KEYS.has(key)) continue;
      refs.push(...populatedEvidenceRefs(child, path ? `${path}.${key}` : key));
    }
    return [...new Set(refs.filter(ref => !ref.startsWith('episode.brief')))];
  }
  if (typeof value === 'boolean') return [];
  if (typeof value === 'string' && !value.trim()) return [];
  return path ? [path] : [];
}

function lineSchema(castIds: string[]) {
  const ids = castIds as [string, ...string[]];
  return z.object({
    speaker: z.enum(ids),
    text: z.string().trim().min(1).max(400),
    turnKind: z.enum(['fact', 'impression', 'transition']),
    evidenceRef: z.string().trim().nullable().optional(),
  });
}

function refineLines(
  value: Array<{ speaker: string; text: string; turnKind: 'fact' | 'impression' | 'transition'; evidenceRef?: string | null }>,
  refs: string[],
  ctx: z.RefinementCtx,
  path: (string | number)[] = [],
) {
  if (new Set(value.map(line => line.speaker)).size < 2) {
    ctx.addIssue({ code: 'custom', path: [...path, 'lines'], message: 'a dialogue needs at least two speakers' });
  }
  value.forEach((line, index) => {
    if (line.turnKind === 'fact' && (!line.evidenceRef || !refs.includes(line.evidenceRef))) {
      ctx.addIssue({ code: 'custom', path: [...path, 'lines', index, 'evidenceRef'], message: 'a fact turn must name a supplied evidence reference' });
    }
    if (line.turnKind === 'impression' && !isMarkedImpression(line.text)) {
      ctx.addIssue({ code: 'custom', path: [...path, 'lines', index, 'text'], message: 'an impression must contain an explicit opinion marker' });
    }
  });
}

function allowedRefs(evidenceRefs: string[]) {
  return [...new Set(evidenceRefs.map(ref => ref.trim()).filter(Boolean))];
}

export function midshowDialogueSchema(castIds: string[], evidenceRefs: string[]) {
  const refs = [...new Set(evidenceRefs.map(ref => ref.trim()).filter(Boolean))];
  return z.object({
    lines: z.array(lineSchema(castIds)).min(MIDSHOW_MIN_LINES).max(MIDSHOW_MAX_LINES),
  }).superRefine((value, ctx) => {
    refineLines(value.lines, refs, ctx);
  });
}

export function midshowSkillDialogueSchema(castIds: string[], evidenceRefs: string[]) {
  const refs = allowedRefs(evidenceRefs);
  return z.object({
    reason: z.string().trim().min(1),
    air: z.boolean(),
    lines: z.array(lineSchema(castIds)).max(MIDSHOW_MAX_LINES),
  }).superRefine((value, ctx) => {
    if (!value.air) {
      if (value.lines.length) ctx.addIssue({ code: 'custom', path: ['lines'], message: 'lines must be empty when air is false' });
      return;
    }
    if (value.lines.length < MIDSHOW_MIN_LINES) {
      ctx.addIssue({ code: 'custom', path: ['lines'], message: `programme dialogue needs at least ${MIDSHOW_MIN_LINES} turns` });
      return;
    }
    refineLines(value.lines, refs, ctx);
  });
}

export function midshowDialogueRules(): string {
  return `Dialogue contract:
- Return ${MIDSHOW_MIN_LINES}–${MIDSHOW_MAX_LINES} short turns with at least two different live speakers. A speaker may answer twice; nobody delivers a two-paragraph monologue.
- Build a real conversation: ask a question, answer it, react, allow mild disagreement, and call back to the episode's main question.
- The structured output keeps each turn's role and source separate from its spoken text. A factual statement uses exactly one supplied source; never read the source label aloud. A conversational turn does not need a source. ${MARKED_OPINION_RULE}
- Never invent biography, credit, quote, meeting, concert, personal experience, release, guest presence, listener message, future playout, or physical studio event. Never infer them from a show title or persona name.`;
}
