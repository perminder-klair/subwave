import assert from 'node:assert/strict';
import {
  impressionGroundingRule,
  MIDSHOW_MAX_LINES,
  MIDSHOW_MIN_LINES,
  midshowDialogueRules,
  midshowDialogueSchema,
} from '../src/llm/internal/prompts/dialogue.js';
import { episodeBriefSchema } from '../src/broadcast/episode-brief.js';

const brief = episodeBriefSchema.parse({
  version: 1,
  formatKind: 'pervy-signal-notes',
  topic: 'Новая деталь в знакомой записи',
  mainQuestion: 'Какая деталь меняет слышание записи?',
  blocks: ['контекст', 'контраст', 'возврат'],
  facts: [{ ref: 'preparation.subject', text: 'Проверенный предмет выпуска' }],
  uncertainties: [],
  openingHook: 'Начнём с одного наблюдения.',
  closingCallback: 'Вернёмся к детали, которая меняет слышание.',
  occurrenceId: 'occ-1',
  preparationStamp: 'stamp-1',
});

const schema = midshowDialogueSchema(['host', 'guest'], ['preparation.subject', 'tracks.current']);
const valid = schema.parse({
  lines: [
    { speaker: 'host', turnKind: 'fact', intent: 'reaction', replyTo: null, evidenceRef: 'tracks.current', text: 'В карточке записи указан 2001 год.' },
    { speaker: 'guest', turnKind: 'transition', intent: 'question', replyTo: 1, text: 'А какая деталь тогда меняет наше слушание?' },
    { speaker: 'host', turnKind: 'fact', intent: 'answer', replyTo: 2, evidenceRef: 'preparation.subject', text: 'Подтверждённый предмет выпуска меняет контекст этой детали.' },
    { speaker: 'guest', turnKind: 'impression', intent: 'reaction', replyTo: 3, text: 'Меня зацепило, как детали теперь читаются вместе.' },
    { speaker: 'host', turnKind: 'impression', intent: 'callback', replyTo: 4, text: 'Для меня вопрос выпуска возвращается к этому первому наблюдению.' },
  ],
});
assert.equal(valid.lines.length >= MIDSHOW_MIN_LINES, true);
assert.equal(valid.lines.length <= MIDSHOW_MAX_LINES, true);

const turn = (
  speaker: string,
  intent: 'question' | 'answer' | 'reaction' | 'challenge' | 'callback' | 'cta',
  replyTo: number | null,
  text = 'Продолжаем одну мысль.',
) => ({ speaker, turnKind: 'transition' as const, intent, replyTo, text });

const rejects = (lines: unknown[]) => assert.equal(schema.safeParse({ lines }).success, false);

// 2026-12-29 regressions: accepted and rejected programme-dialogue states.
assert.equal(schema.safeParse({
  lines: [
    turn('host', 'reaction', null),
    turn('guest', 'challenge', 1),
    turn('host', 'reaction', 2),
    turn('guest', 'callback', 3),
  ],
}).success, true, 'a linked alternating exchange can have no question');

rejects(Array.from({ length: 3 }, (_, index) => turn(index % 2 ? 'guest' : 'host', 'reaction', index === 0 ? null : index)));
rejects(Array.from({ length: 7 }, (_, index) => turn(index % 2 ? 'guest' : 'host', 'reaction', index === 0 ? null : index)));
rejects([
  turn('host', 'reaction', null),
  turn('guest', 'question', 1, 'А что здесь меняется?'),
  turn('host', 'answer', 2, 'Меняется контекст.'),
  turn('host', 'callback', 3),
]);
rejects([
  turn('host', 'question', null, 'Что мы проверили?'),
  turn('guest', 'answer', 1, 'Проверили контекст.'),
  turn('host', 'question', 2, 'А что ещё?'),
  turn('guest', 'answer', 3, 'Ещё один пункт.'),
]);
rejects([
  turn('host', 'reaction', null),
  turn('guest', 'answer', 1, 'Потому что так устроено.'),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'question', null, 'Что подтверждает карточка?'),
  turn('guest', 'reaction', 1, 'Это другой поворот.'),
  turn('host', 'answer', 2, 'Карточка подтверждает дату.'),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'question', null, 'Что подтверждает карточка?'),
  turn('guest', 'cta', 1, 'Подписывайтесь и пишите заявки.'),
  turn('host', 'answer', 2, 'Карточка подтверждает дату.'),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null),
  turn('guest', 'reaction', 1, 'Subscribe and send us your requests.'),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null),
  turn('guest', 'reaction', 1, 'Подписывайтесь и оставляйте комментарии.'),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null),
  turn('guest', 'reaction', 0),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'question', null, 'Так ведь всё уже ясно?'),
  turn('host', 'reaction', 1),
  turn('guest', 'reaction', 2),
  turn('host', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null),
  turn('guest', 'reaction', 1, 'Разве это не меняет всё?'),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null),
  turn('guest', 'reaction', 1),
  turn('host', 'reaction', 2),
  turn('guest', 'question', 3, 'Так какой смысл в этом вопросе?'),
]);
rejects([
  { speaker: 'host', turnKind: 'fact', intent: 'reaction', replyTo: null, evidenceRef: 'memory', text: 'В 1999-м он встретил гостя.' },
  turn('guest', 'reaction', 1),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
assert.equal(schema.safeParse({
  lines: [
    { speaker: 'host', turnKind: 'impression', intent: 'reaction', replyTo: null, text: 'Этот рифф звучал прекрасно.' },
    turn('guest', 'reaction', 1),
    turn('host', 'reaction', 2),
    turn('guest', 'callback', 3),
  ],
}).success, true, 'an impression can sound natural without a forced marker');

const rules = midshowDialogueRules({
  host: { id: 'p_jimmy', name: 'Джимми' },
  guests: [{ id: 'p_marta', name: 'Марта' }],
});
assert.match(rules, /HOST, Джимми \(p_jimmy\), opens with a concise human reaction/);
assert.match(rules, /react to the answer/);
assert.match(rules, /steer the conversation back to the music/);
assert.match(rules, /GUEST CO-HOSTS, Марта \(p_marta\), answer and make the idea concrete first/);
assert.match(rules, /one musical detail supported by verified evidence/);
assert.match(rules, /gently challenge the host/);
assert.match(rules, /at most one light hedge/);
assert.doesNotMatch(rules, /мне кажется|для меня|согласен|может быть|это наблюдение, а не факт|explicit opinion marker/i);
assert.match(rules, /never recite audit, policy, schema, source-checking, or other meta language/i);
const russianImpressionRule = impressionGroundingRule('Russian');
assert.match(russianImpressionRule, /не больше одной лёгкой оговорки/);
assert.doesNotMatch(russianImpressionRule, /мне кажется|для меня|согласен|может быть|это наблюдение, а не факт/i);
assert.match(rules, /Never invent biography/);
assert.match(rules, /question, answer, reaction, challenge, or callback/);
assert.match(rules, /CTA is not a valid turn/);
assert.match(rules, /replyTo/);
assert.doesNotMatch(rules, /evidenceRef|turnKind/i);
assert.equal(brief.formatKind, 'pervy-signal-notes');

console.log('programme-dialogue: OK');
