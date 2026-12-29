import assert from 'node:assert/strict';
import {
  MIDSHOW_MAX_LINES,
  MIDSHOW_MIN_LINES,
  midshowDialogueRules,
  midshowDialogueSchema,
} from '../src/llm/internal/prompts/dialogue.js';
import {
  episodeBriefSchema,
} from '../src/broadcast/episode-brief.js';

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
    { speaker: 'host', turnKind: 'fact', evidenceRef: 'tracks.current', text: 'В карточке записи указан 2001 год.' },
    { speaker: 'guest', turnKind: 'impression', evidenceRef: null, text: 'Меня зацепило, как эта деталь меняет слушание.' },
    { speaker: 'host', turnKind: 'transition', evidenceRef: null, text: 'А что тогда остаётся вопросом выпуска?' },
    { speaker: 'guest', turnKind: 'impression', evidenceRef: null, text: 'Для меня вопрос теперь в самом переходе.' },
  ],
});
assert.equal(valid.lines.length >= MIDSHOW_MIN_LINES, true);
assert.equal(valid.lines.length <= MIDSHOW_MAX_LINES, true);

for (const raw of [
  {
    lines: [
      { speaker: 'host', turnKind: 'transition', text: 'Один.' },
      { speaker: 'guest', turnKind: 'transition', text: 'Два.' },
      { speaker: 'host', turnKind: 'transition', text: 'Три.' },
    ],
  },
  {
    lines: Array.from({ length: 4 }, (_, index) => ({
      speaker: 'host', turnKind: 'transition', text: `Только ведущий ${index}.`,
    })),
  },
  {
    lines: [
      { speaker: 'host', turnKind: 'fact', evidenceRef: 'memory', text: 'В 1999-м он встретил гостя.' },
      { speaker: 'guest', turnKind: 'transition', text: 'И что?' },
      { speaker: 'host', turnKind: 'transition', text: 'Продолжаем.' },
      { speaker: 'guest', turnKind: 'transition', text: 'Финал.' },
    ],
  },
  {
    lines: [
      { speaker: 'host', turnKind: 'impression', text: 'Этот концерт звучал прекрасно.' },
      { speaker: 'guest', turnKind: 'transition', text: 'Почему?' },
      { speaker: 'host', turnKind: 'transition', text: 'Потому.' },
      { speaker: 'guest', turnKind: 'transition', text: 'Финал.' },
    ],
  },
]) {
  assert.equal(schema.safeParse(raw).success, false);
}

const rules = midshowDialogueRules();
for (const marker of ['мне кажется', 'меня зацепило', 'для меня']) assert.match(rules, new RegExp(marker));
assert.match(rules, /Never invent biography/);
assert.match(rules, /structured output/i);
assert.doesNotMatch(rules, /evidenceRef|turnKind/i);
assert.equal(brief.formatKind, 'pervy-signal-notes');

console.log('programme-dialogue: OK');
