import assert from 'node:assert/strict';
import { speechBoundaryDrop, speechBoundaryReason } from '../src/broadcast/speech-boundary-policy.js';

const forbidden = [
  'Карточка молчит, поэтому вернёмся к музыке.',
  'Поле track.title сейчас пустое.',
  'Держимся за подтверждённое и идём дальше.',
  'Это наблюдение, а не факт, но оно задаёт тон.',
  'Нам нужно документально подтвердить происхождение.',
  'Метаданные не позволяют назвать автора.',
  'EpisodeBrief повторяет openingHook и closingCallback.',
  'Доступные facts и uncertainties всё ещё спорны.',
  'Происхождение детали не подтверждено, поэтому предположим.',
];

for (const line of forbidden) {
  assert.equal(speechBoundaryDrop(line), 'prompt-leak', line);
  assert.ok(speechBoundaryReason(line), line);
}

for (const line of [
  'У этой записи остаётся особенная воздушность.',
  'Название программы «Без границ» задаёт вопрос о памяти.',
  'Год альбома неизвестен, поэтому я не буду его называть.',
]) {
  assert.equal(speechBoundaryDrop(line), null, line);
}

console.log('speech-boundary-policy: OK');
