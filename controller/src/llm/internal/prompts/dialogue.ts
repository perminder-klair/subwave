import { z } from 'zod';

export const MIDSHOW_MIN_LINES = 4;
export const MIDSHOW_MAX_LINES = 6;
export const MIDSHOW_MAX_TURN_CHARS = 240;
export const MIDSHOW_MAX_TURN_SENTENCES = 2;

export const MIDSHOW_TURN_INTENTS = ['question', 'answer', 'reaction', 'challenge', 'callback', 'cta'] as const;
const CTA_CUE = /(?:\b(?:subscribe|follow us|leave a comment|send us|share this|sign up|call in|request a song|link in bio|visit our)\b|(?:^|[^\p{L}])(?:подпишитесь|подписывайтесь|напишите|пишите нам|оставьте заявку|оставляйте комментарии|закажите|заказывайте|делитесь|переходите по ссылке)(?=$|[^\p{L}]))/iu;
const WORD_RE = /[\p{L}\p{N}]+/gu;
const REPETITION_STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'and', 'are', 'because', 'been', 'being', 'but',
  'can', 'could', 'does', 'from', 'have', 'here', 'into', 'just', 'more', 'most',
  'now', 'only', 'one', 'our', 'really', 'same', 'some', 'that', 'the', 'their',
  'then', 'there', 'they', 'this', 'those', 'very', 'was', 'were', 'what', 'when',
  'where', 'which', 'while', 'with', 'would', 'you', 'your',
  'весь', 'вот', 'для', 'если', 'есть', 'как', 'котор', 'между', 'может', 'мы',
  'надо', 'нам', 'наш', 'она', 'они', 'оно', 'очень', 'потом', 'при', 'сейчас',
  'так', 'там', 'тоже', 'только', 'уже', 'что', 'чтобы', 'это', 'этот',
]);
const MEANING_GROUPS: readonly { label: string; words: RegExp }[] = [
  {
    label: 'boundary/border',
    words: /^(?:boundar\p{L}*|border\p{L}*|edge\p{L}*|threshold\p{L}*|limit\p{L}*|рубеж\p{L}*|границ\p{L}*|грани\p{L}*|предел\p{L}*|черта\p{L}*)$/iu,
  },
  {
    label: 'intention/design',
    words: /^(?:intent\p{L}*|design\p{L}*|concept\p{L}*|idea\p{L}*|plan\p{L}*|intend\p{L}*|замысел\p{L}*|замысл\p{L}*|задум\p{L}*|идея\p{L}*|идеи|намерен\p{L}*)$/iu,
  },
  {
    label: 'chance/randomness',
    words: /^(?:chance\p{L}*|random\p{L}*|accident\p{L}*|coincidence\p{L}*|happenstance\p{L}*|случайн\p{L}*|случайност\p{L}*|совпаден\p{L}*|стечени\p{L}*|стечен\p{L}*)$/iu,
  },
];

export interface MidshowDialogueOptions {
  priorText?: string | readonly string[] | null;
}

export function impressionGroundingRule(language?: string): string {
  return /^ru/i.test(String(language || ''))
    ? 'Выражай впечатления естественно и в характере, без обязательной формулы. Личное впечатление не становится фактом и не добавляет сведений к проверенным данным. Допускай не больше одной лёгкой оговорки за весь выпускной кусок, и только там, где есть реальная неопределённость; не комментируй правила, проверку источников или способ генерации.'
    : 'Express impressions naturally and in character, without a mandatory label. A personal impression never becomes a fact or adds to the supplied evidence. Use at most one light hedge for the whole exchange, and only where genuine uncertainty requires it; do not narrate rules, source checks, policy, or the generation process.';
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

type DialogueTurn = {
  speaker: string;
  text: string;
  turnKind: 'fact' | 'impression' | 'transition';
  intent: typeof MIDSHOW_TURN_INTENTS[number];
  replyTo: number | null;
  evidenceRef?: string | null;
};

function lineSchema(castIds: string[]) {
  const ids = castIds as [string, ...string[]];
  return z.object({
    speaker: z.enum(ids),
    text: z.string().trim().min(1).max(MIDSHOW_MAX_TURN_CHARS)
      .superRefine((text, ctx) => {
        if (countSpokenSentences(text) > MIDSHOW_MAX_TURN_SENTENCES) {
          ctx.addIssue({
            code: 'custom',
            message: `a dialogue turn may contain at most ${MIDSHOW_MAX_TURN_SENTENCES} sentences`,
          });
        }
      }),
    turnKind: z.enum(['fact', 'impression', 'transition']),
    intent: z.enum(MIDSHOW_TURN_INTENTS)
      .describe('the turn action: question, answer, reaction, challenge, or callback; cta is emitted only so validation can reject it'),
    replyTo: z.number().int().positive().nullable()
      .describe('one-based index of the immediately preceding turn, or null only for the opening turn'),
    evidenceRef: z.string().trim().nullable().optional(),
  });
}

export function countSpokenSentences(text: string): number {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 0;
  return clean.split(/[.!?…]+(?=\s|$|[^\d])/u).filter(part => part.trim()).length;
}

function stemWord(word: string): string {
  const clean = word.toLocaleLowerCase().normalize('NFKC');
  if (clean.length <= 4) return clean;
  return /\p{Script=Cyrillic}/u.test(clean) ? clean.slice(0, 5) : clean.slice(0, 6);
}

function meaningfulTokens(text: string): Set<string> {
  const words = String(text || '').match(WORD_RE) || [];
  return new Set(words
    .map(word => word.toLocaleLowerCase().normalize('NFKC'))
    .filter(word => word.length > 2 && !REPETITION_STOPWORDS.has(word) && !REPETITION_STOPWORDS.has(stemWord(word)))
    .map(stemWord));
}

function overlapRatio(a: Set<string>, b: Set<string>): { shared: number; ratio: number } {
  const smaller = a.size <= b.size ? a : b;
  const larger = smaller === a ? b : a;
  let shared = 0;
  for (const token of smaller) if (larger.has(token)) shared += 1;
  return { shared, ratio: smaller.size ? shared / smaller.size : 0 };
}

function priorFragments(priorText: MidshowDialogueOptions['priorText']): string[] {
  const values = Array.isArray(priorText) ? priorText : priorText ? [priorText] : [];
  return values
    .flatMap(value => String(value).split(/\n+|(?<=[.!?…])\s+/u))
    .map(value => value.trim())
    .filter(Boolean);
}

function repeatedPriorContent(text: string, priorText: MidshowDialogueOptions['priorText']): boolean {
  const own = meaningfulTokens(text);
  if (own.size < 2) return false;
  return priorFragments(priorText).some((fragment) => {
    const prior = meaningfulTokens(fragment);
    if (prior.size < 2) return false;
    const { shared, ratio } = overlapRatio(own, prior);
    return shared >= 2 && ratio >= 0.6;
  });
}

function refineLines(
  value: DialogueTurn[],
  refs: string[],
  hostId: string,
  ctx: z.RefinementCtx,
  path: (string | number)[] = [],
  options: MidshowDialogueOptions = {},
) {
  if (value[0] && value[0].speaker !== hostId) {
    ctx.addIssue({
      code: 'custom',
      path: [...path, 'lines', 0, 'speaker'],
      message: 'the host must open the programme dialogue',
    });
  }
  if (new Set(value.map(line => line.speaker)).size < 2) {
    ctx.addIssue({ code: 'custom', path: [...path, 'lines'], message: 'a dialogue needs at least two speakers' });
  }
  let questionCount = 0;
  const meaningOwners = new Map<string, number>();
  const tokenSets: Array<Set<string> | null> = [];
  value.forEach((line, index) => {
    const expectedReply = index === 0 ? null : index;
    if (line.replyTo !== expectedReply) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'lines', index, 'replyTo'],
        message: index === 0 ? 'the opening turn cannot reply to another turn' : `replyTo must link to the immediately preceding turn ${index}`,
      });
    }
    const previous = value[index - 1];
    if (previous && previous.speaker === line.speaker) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'lines', index, 'speaker'],
        message: 'programme dialogue speakers must alternate',
      });
    }
    if (line.intent === 'cta' || CTA_CUE.test(line.text)) {
      ctx.addIssue({ code: 'custom', path: [...path, 'lines', index, 'intent'], message: 'a CTA is not a valid programme dialogue turn' });
    }
    const words = String(line.text).match(WORD_RE) || [];
    for (const group of MEANING_GROUPS) {
      if (!words.some(word => group.words.test(word))) continue;
      const previousIndex = meaningOwners.get(group.label);
      if (previousIndex !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'lines', index, 'text'],
          message: `the dialogue repeats the ${group.label} idea introduced in turn ${previousIndex + 1}`,
        });
      } else {
        meaningOwners.set(group.label, index);
      }
    }
    const tokens = meaningfulTokens(line.text);
    const repeated = tokenSets.findIndex((earlier) => {
      if (!earlier) return false;
      const { shared, ratio } = overlapRatio(tokens, earlier);
      return shared >= 2 && ratio >= 0.6;
    });
    if (repeated >= 0) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'lines', index, 'text'],
        message: `the turn restates the meaning of turn ${repeated + 1}`,
      });
    }
    tokenSets.push(tokens);
    if (repeatedPriorContent(line.text, options.priorText)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'lines', index, 'text'],
        message: 'the midshow dialogue restates an opening topic that was already given to the listener',
      });
    }
    if (line.intent === 'question') {
      questionCount += 1;
      const next = value[index + 1];
      if (!next || next.intent !== 'answer' || next.replyTo !== index + 1) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'lines', index, 'intent'],
          message: 'a question must be followed immediately by a linked answer',
        });
      }
    }
    if (line.intent === 'answer' && previous?.intent !== 'question') {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'lines', index, 'intent'],
        message: 'an answer without an immediately preceding question is orphaned',
      });
    }
    if (line.intent !== 'question' && /[?？]/u.test(line.text)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'lines', index, 'intent'],
        message: 'a rhetorical question cannot be disguised as a reaction, challenge, callback, or CTA',
      });
    }
    if (line.turnKind === 'fact' && (!line.evidenceRef || !refs.includes(line.evidenceRef))) {
      ctx.addIssue({ code: 'custom', path: [...path, 'lines', index, 'evidenceRef'], message: 'a fact turn must name a supplied evidence reference' });
    }
  });
  if (questionCount > 1) {
    ctx.addIssue({ code: 'custom', path: [...path, 'lines'], message: 'a dialogue may contain at most one question' });
  }
}

function allowedRefs(evidenceRefs: string[]) {
  return [...new Set(evidenceRefs.map(ref => ref.trim()).filter(Boolean))];
}

export function midshowDialogueSchema(
  castIds: string[],
  evidenceRefs: string[],
  options: MidshowDialogueOptions = {},
) {
  const refs = [...new Set(evidenceRefs.map(ref => ref.trim()).filter(Boolean))];
  return z.object({
    lines: z.array(lineSchema(castIds)).min(MIDSHOW_MIN_LINES).max(MIDSHOW_MAX_LINES),
  }).superRefine((value, ctx) => {
    refineLines(value.lines, refs, castIds[0], ctx, [], options);
  });
}

export function midshowSkillDialogueSchema(
  castIds: string[],
  evidenceRefs: string[],
  options: MidshowDialogueOptions = {},
) {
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
    refineLines(value.lines, refs, castIds[0], ctx, [], options);
  });
}

interface DialoguePersona {
  id: string;
  name?: string;
}

function castRole(persona: DialoguePersona | null | undefined, fallback: string): string {
  if (!persona) return fallback;
  const name = String(persona.name || '').trim();
  return name ? `${name} (${persona.id})` : persona.id;
}

export function midshowDialogueRules(
  cast: { host?: DialoguePersona | null; guests?: DialoguePersona[] } = {},
): string {
  const host = castRole(cast.host, 'the host');
  const guests = cast.guests?.length
    ? cast.guests.map(guest => castRole(guest, 'guest co-host')).join(', ')
    : 'the guest co-hosts';
  const roleGuidance = `- The HOST, ${host}, opens with a concise human reaction. They may ask the exchange's one question, react to the answer, and steer the conversation back to the music.
- The GUEST CO-HOSTS, ${guests}, answer and make the idea concrete first. Notice one musical detail supported by verified evidence, may gently challenge the host, and speak like a listener in the room — never recite audit, policy, schema, source-checking, or other meta language.`;
  return `Dialogue contract:
- Return ${MIDSHOW_MIN_LINES}–${MIDSHOW_MAX_LINES} short turns with at least two different live speakers. Alternate speakers on every turn. Each turn is at most ${MIDSHOW_MAX_TURN_SENTENCES} sentences and ${MIDSHOW_MAX_TURN_CHARS} characters.
${roleGuidance}
- Give each line an intent: question, answer, reaction, challenge, or callback. Mark the opening turn with replyTo: null, then set replyTo to the immediately preceding turn's one-based index.
- Ask at most one direct question. If a question appears, the next turn must be an answer from the other speaker, linked to that question. Mark any line ending in a question as question intent. Do not end on a question, insert a CTA between a question and its answer, or use an orphan answer. Never use a standalone rhetorical question or an unrelated next turn.
- A CTA is not a valid turn and must not be written for this placement. There is no deterministic CTA instruction or call-to-action insertion here.
- Build a real conversation: react, allow mild disagreement, and call back to the episode's main question. Each turn responds to the one before it.
- Do not restate the same meaning twice, especially the boundary, intention/design, or chance/randomness idea. Continue from details the opening already gave listeners instead of repeating the intro topic.
- The structured output keeps each turn's role and source separate from its spoken text. A factual statement uses exactly one supplied source; never read the source label aloud. A conversational turn does not need a source. ${impressionGroundingRule('English')}
- Never invent biography, credit, quote, meeting, concert, personal experience, release, guest presence, listener message, future playout, or physical studio event. Never infer them from a show title or persona name.`;
}
