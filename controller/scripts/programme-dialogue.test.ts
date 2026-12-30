import assert from 'node:assert/strict';
import {
  countSpokenSentences,
  impressionGroundingRule,
  MIDSHOW_MAX_LINES,
  MIDSHOW_MAX_TURN_CHARS,
  MIDSHOW_MAX_TURN_SENTENCES,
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

const jimmyMartaSchema = midshowDialogueSchema(
  ['p_jimmy', 'p_marta'],
  ['tracks.current', 'preparation.subject'],
  { priorText: 'Граница между замыслом и случайностью в новой записи' },
);
const jimmyMartaGolden = {
  lines: [
    {
      speaker: 'p_jimmy',
      turnKind: 'fact',
      intent: 'reaction',
      replyTo: null,
      evidenceRef: 'tracks.current',
      text: 'У этой версии есть ясный ход: пауза перед припевом держит внимание.',
    },
    {
      speaker: 'p_marta',
      turnKind: 'impression',
      intent: 'reaction',
      replyTo: 1,
      text: 'Звучит почти как задержка дыхания, но трек при этом не останавливается.',
    },
    {
      speaker: 'p_jimmy',
      turnKind: 'transition',
      intent: 'question',
      replyTo: 2,
      text: 'Что именно подтверждает карточка об этом месте?',
    },
    {
      speaker: 'p_marta',
      turnKind: 'fact',
      intent: 'answer',
      replyTo: 3,
      evidenceRef: 'preparation.subject',
      text: 'В данных указан укороченный вход второго припева в этой версии.',
    },
    {
      speaker: 'p_jimmy',
      turnKind: 'transition',
      intent: 'callback',
      replyTo: 4,
      text: 'Тогда слушаем возврат к припеву уже через эту выдержанную паузу.',
    },
  ],
};
const parsedGolden = jimmyMartaSchema.parse(jimmyMartaGolden);
assert.equal(parsedGolden.lines.length, 5);
assert.equal(parsedGolden.lines[0].speaker, 'p_jimmy');
assert.equal(parsedGolden.lines[0].intent, 'reaction');
assert.equal(parsedGolden.lines.filter(line => line.speaker === 'p_marta').length, 2);
assert.equal(parsedGolden.lines.filter(line => line.intent === 'question').length, 1);
assert.equal(parsedGolden.lines.every(line => line.text.length <= MIDSHOW_MAX_TURN_CHARS), true);
assert.equal(parsedGolden.lines.every(line => countSpokenSentences(line.text) <= MIDSHOW_MAX_TURN_SENTENCES), true);
assert.doesNotMatch(
  parsedGolden.lines.map(line => line.text).join('\n'),
  /мне кажется|меня зацепило|для меня|источник проверен|правила схемы/i,
  'the golden is natural without required hedge or policy vocabulary',
);
assert.equal(
  parsedGolden.lines[parsedGolden.lines.findIndex(line => line.intent === 'question') + 1]?.intent,
  'answer',
  'Marta answers Jimmy immediately in the linked golden exchange',
);

const turn = (
  speaker: string,
  intent: 'question' | 'answer' | 'reaction' | 'challenge' | 'callback' | 'cta',
  replyTo: number | null,
  text?: string,
) => {
  const varied = [
    'В записи появляется новый оттенок.',
    'Этот сдвиг становится слышим в ритме.',
    'Контекст делает деталь конкретнее.',
    'Здесь возникает другой взгляд слушателя.',
    'Теперь контраст читается яснее.',
    'Возвращаемся к первому музыкальному наблюдению.',
    'Последняя деталь меняет общий ракурс.',
  ];
  return {
    speaker,
    turnKind: 'transition' as const,
    intent,
    replyTo,
    text: text ?? varied[Math.max(0, replyTo ?? 0) % varied.length],
  };
};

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
  turn('guest', 'reaction', null),
  turn('host', 'challenge', 1),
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

assert.equal(schema.safeParse({
  lines: [
    turn('host', 'reaction', null, 'Открываем одну деталь. Второе предложение уточняет её.'),
    turn('guest', 'challenge', 1),
    turn('host', 'reaction', 2),
    turn('guest', 'callback', 3),
  ],
}).success, true, 'two short sentences are allowed in one turn');
rejects([
  turn('host', 'reaction', null, 'Первое предложение. Второе добавляет деталь. Третье тянет речь дальше.'),
  turn('guest', 'challenge', 1),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null, `Короткий текст. ${'а'.repeat(MIDSHOW_MAX_TURN_CHARS)}`),
  turn('guest', 'challenge', 1),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);

rejects([
  turn('host', 'reaction', null, 'Здесь проходит граница между музыкой и жизнью.'),
  turn('guest', 'reaction', 1, 'Этот рубеж снова меняет наше слушание.'),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null, 'Замысел записи становится слышимым.'),
  turn('guest', 'reaction', 1, 'Та же задумка возвращается во второй половине.'),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);
rejects([
  turn('host', 'reaction', null, 'Случайность дала записи неожиданный поворот.'),
  turn('guest', 'reaction', 1, 'Стечение обстоятельств повторило тот же поворот.'),
  turn('host', 'reaction', 2),
  turn('guest', 'callback', 3),
]);

const introBoundSchema = midshowDialogueSchema(
  ['host', 'guest'],
  ['preparation.subject', 'tracks.current'],
  { priorText: 'Граница между замыслом и случайностью в новой записи' },
);
assert.equal(introBoundSchema.safeParse({
  lines: [
    turn('host', 'reaction', null, 'Граница между замыслом и случайностью в новой записи уже поставлена.'),
    turn('guest', 'reaction', 1, 'В басе слышно, как меняется пространство трека.'),
    turn('host', 'reaction', 2, 'Этот переход делает паузу особенно заметной.'),
    turn('guest', 'callback', 3, 'Возвращаемся к этой паузе как к ручной работе.'),
  ],
}).success, false, 'the feature may not repeat the intro topic');
assert.equal(introBoundSchema.safeParse({
  lines: [
    turn('host', 'reaction', null, 'В басе слышно, как меняется пространство трека.'),
    turn('guest', 'reaction', 1, 'Пауза после куплета становится почти отдельным голосом.'),
    turn('host', 'challenge', 2, 'А может быть, тишина здесь важнее самого повторения.'),
    turn('guest', 'callback', 3, 'Именно эта ручная работа держит наше внимание.'),
  ],
}).success, true, 'concise variation develops the topic without restating the intro');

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
assert.doesNotMatch(rules, /CTA|call-to-action|чат|заявк/i);
assert.match(rules, /replyTo/);
assert.match(rules, new RegExp(`${MIDSHOW_MAX_TURN_CHARS}`));
assert.match(rules, new RegExp(`${MIDSHOW_MAX_TURN_SENTENCES} sentences`));
assert.match(rules, /Do not restate the same meaning twice/);
assert.match(rules, /boundary, intention\/design, or chance\/randomness/);
assert.doesNotMatch(rules, /evidenceRef|turnKind/i);
assert.equal(brief.formatKind, 'pervy-signal-notes');

console.log('programme-dialogue: OK');
