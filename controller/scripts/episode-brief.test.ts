import assert from 'node:assert/strict';
import {
  buildEpisodeBrief,
  episodeBriefIsCurrent,
  episodeBriefSchema,
  episodeBriefPrompt,
  normalizeEpisodeBrief,
} from '../src/broadcast/episode-brief.js';
import { PROGRAMME_FORMAT_KINDS, resolveProgrammeFormat } from '../src/broadcast/programme-format.js';

const expected = [
  ['pervy-signal-notes', 'Первый сигнал'],
  ['blyuz-stoyka-vinyl', 'Блюз за стойкой'],
  ['bez-granits-dossier', 'Без границ'],
  ['jimmy-club-session', 'В гостях у Джимми'],
  ['podval-underground-dig', 'Вечерний подвал'],
  ['posledniy-seans-archive', 'Последний сеанс'],
] as const;

assert.deepEqual(PROGRAMME_FORMAT_KINDS, expected.map(([kind]) => kind));
for (const [kind, name] of expected) {
  assert.equal(resolveProgrammeFormat({ segmentSkill: kind })?.showName, name);
}
assert.equal(resolveProgrammeFormat({ name: 'Первый сигнал' }), null, 'mutable titles are not the format authority');
assert.equal(resolveProgrammeFormat({ segmentSkill: 'unknown' }), null);

const format = resolveProgrammeFormat({ segmentSkill: 'bez-granits-dossier' });
const brief = buildEpisodeBrief({
  show: {
    id: 's_borders',
    name: 'Без границ',
    topic: 'Граница между записью и памятью',
    segmentSkill: 'bez-granits-dossier',
  },
  format,
  preparationSubject: 'Локальный архив',
  occurrenceId: 'occurrence-1',
  preparationStamp: 'stamp-1',
  draft: {
    topic: 'Граница между записью и памятью',
    mainQuestion: 'Где заканчивается документ и начинается впечатление?',
    blocks: [
      'опорный контекст записи',
      'контраст двух подтверждённых деталей',
      'возврат к вопросу о границе',
    ],
    uncertainties: ['Происхождение одной детали не подтверждено.'],
    openingHook: 'Начнём с одного документа и одного сомнения.',
    closingCallback: 'Вернёмся к границе между документом и впечатлением.',
  },
});

assert.equal(episodeBriefSchema.safeParse(brief).success, true);
assert.equal(brief.blocks.length, 3);
assert.deepEqual(brief.facts.map(fact => fact.ref), ['show.name', 'preparation.subject']);
const prompt = episodeBriefPrompt(brief);
assert.match(prompt, /Где заканчивается документ/);
assert.match(prompt, /Программа: Без границ/);
assert.doesNotMatch(prompt, /EpisodeBrief|show\.name|preparation\.subject|openingHook|closingCallback|facts\b|uncertainties\b/i);
assert.doesNotMatch(prompt, /Происхождение одной детали не подтверждено/);
assert.doesNotMatch(prompt, /Начнём с одного документа/);
assert.doesNotMatch(prompt, /опорный контекст записи/);
assert.deepEqual(normalizeEpisodeBrief(brief), brief);
assert.equal(episodeBriefIsCurrent(brief, { occurrenceId: 'occurrence-1', preparationStamp: 'stamp-1' }), true);
assert.equal(episodeBriefIsCurrent(brief, { occurrenceId: 'later-occurrence', preparationStamp: 'stamp-1' }), false);
assert.equal(episodeBriefIsCurrent(brief, { occurrenceId: 'occurrence-1', preparationStamp: 'later-stamp' }), false);
assert.equal(normalizeEpisodeBrief({ ...brief, version: 2 }), null);
assert.equal(normalizeEpisodeBrief({ ...brief, blocks: ['only one'] }), null);

const legacy = buildEpisodeBrief({
  show: { name: 'Программа', segmentSkill: 'jimmy-club-session' },
  format: resolveProgrammeFormat({ segmentSkill: 'jimmy-club-session' }),
  plan: {
    angle: 'Честный разговор о найденном контексте',
    introNote: 'Поставить вопрос',
    outroNote: 'Вернуться к вопросу',
    features: [{ topic: 'Проверенный контекст' }],
  },
  occurrenceId: 'legacy',
  preparationStamp: null,
});
assert.equal(legacy.mainQuestion.includes('Говор') || legacy.mainQuestion.includes('тема'), true);
assert.equal(legacy.blocks.length, 3);
assert.ok(legacy.uncertainties.length > 0);

const longStandingBrief = buildEpisodeBrief({
  show: {
    name: 'Блюз за стойкой',
    topic: 'Очень длинная рамка выпуска '.repeat(40),
    segmentSkill: 'blyuz-stoyka-vinyl',
  },
  format: resolveProgrammeFormat({ segmentSkill: 'blyuz-stoyka-vinyl' }),
  occurrenceId: 'long-topic',
  preparationStamp: null,
});
assert.equal(episodeBriefSchema.safeParse(longStandingBrief).success, true);
assert.ok(longStandingBrief.mainQuestion.length <= 240);
assert.ok(longStandingBrief.openingHook.length <= 320);
assert.ok(longStandingBrief.closingCallback.length <= 320);

console.log('episode-brief: OK');
