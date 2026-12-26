import assert from 'node:assert/strict';
import {
  isRussianPersona,
  cleanRuArtistName,
  cleanRuTrackTitle,
  sanitizeRuSpokenLine,
  normalizeRuExchangeLines,
  findRuSpeechViolations,
  ruSpeechRetryNote,
  pickRuLinkStyle,
} from '../src/llm/internal/prompts/ru-speech-guard.js';

// Persona detection
assert.equal(isRussianPersona({ language: 'Russian' }), true);
assert.equal(isRussianPersona({ language: 'Русский' }), true);
assert.equal(isRussianPersona({ language: 'English' }), false);
assert.equal(isRussianPersona({}), false);

// Artist & title cleaning
assert.equal(cleanRuArtistName('Perfume of Static - Topic'), 'Perfume of Static');
assert.equal(cleanRuTrackTitle('лЕ-мУр - В-означает весна', 'лЕ-мУр'), 'В-означает весна');
assert.equal(
  cleanRuTrackTitle('Aries Beats - Turbo Rush (80s Synthwave Space Retro Wave)', 'Aries Beats'),
  'Turbo Rush',
);
assert.equal(cleanRuTrackTitle('More Like Aqua (take 03)', 'The James Quintet'), 'More Like Aqua');
assert.equal(cleanRuTrackTitle('Gratitude (Full Track)', 'AudioSphere'), 'Gratitude');
assert.equal(cleanRuTrackTitle('Burning Man (Demo)', 'Paper Plane Pilots'), 'Burning Man');
assert.equal(cleanRuTrackTitle('jeffos_dream_small_things', "Jeffo's Dream"), 'small things');
assert.equal(
  cleanRuTrackTitle('Walk alone (The Red Stone and The Last Stop)', 'Ground & Leaves'),
  'Walk alone (The Red Stone and The Last Stop)',
);

// Speaker prefix sanitizer & exchange merger
assert.equal(sanitizeRuSpokenLine('Марта: Привет, слушатели.'), 'Привет, слушатели.');
assert.equal(sanitizeRuSpokenLine('Джимми: «Хороший рифф.»'), 'Хороший рифф.');
const merged = normalizeRuExchangeLines([
  { persona: { id: 'p_marta' }, text: 'Марта: Первая фраза.' },
  { persona: { id: 'p_marta' }, text: 'Вторая фраза.' },
  { persona: { id: 'p_jimmy' }, text: 'Джимми: Ответ Джимми.' },
]);
assert.equal(merged.length, 2);
assert.equal(merged[0].text, 'Первая фраза. Вторая фраза.');
assert.equal(merged[1].text, 'Ответ Джимми.');

// Cliché & parasite detection
assert.ok(findRuSpeechViolations('Ну что, поехали в новый час!').includes('ну что'));
assert.ok(findRuSpeechViolations('Это был тот самый случай, когда песня держит.').includes('тот самый случай'));
assert.ok(findRuSpeechViolations('Как раз то, что нужно для субботы.').includes('как раз то, что нужно'));
assert.ok(findRuSpeechViolations('Держим гитары погромче!').includes('погромче'));
assert.ok(findRuSpeechViolations('Ставь на неё ухо — она ответит.').includes('ставь ухо'));
assert.ok(findRuSpeechViolations('Доживи остаток дня в том же темпе.').includes('доживи остаток'));
assert.ok(findRuSpeechViolations('Добрый вечер, ты в эфире.').includes('приветствие по времени суток'));
assert.ok(findRuSpeechViolations('А теперь переносимся в Австралию.').includes('переносимся в страну'));
assert.ok(findRuSpeechViolations('Вот именно, гитара тут главная.').includes('именно / вот именно'));

// Legal song titles are ignored when passed in ignoreNames
assert.deepEqual(
  findRuSpeechViolations('Сейчас звучит «Добрый вечер» от нашей группы.', { ignoreNames: ['Добрый вечер'] }),
  [],
);

// Clean line passes with zero violations
assert.deepEqual(
  findRuSpeechViolations('После итальянского рока — фанк от Майкла Джеймсона с альбома 2007 года.'),
  [],
);

// Stem repetition across recap
const recap = [
  'Какая неожиданная пластинка в эфире.',
  'Ещё одна неожиданная работа из Австралии.',
  'Очень неожиданная подача у вокалиста.',
].join('\n');
assert.ok(findRuSpeechViolations('Совсем неожиданная концовка трека.', { recap }).some((v) => v.includes('повтор')));

// Retry note & link style rotation
assert.match(ruSpeechRetryNote(['ну что']), /РЕДАКТУРА ЭФИРА/);
const s1 = pickRuLinkStyle('track-a');
const s2 = pickRuLinkStyle('track-a');
assert.notEqual(s1, s2, 'consecutive picks never repeat the same style');

console.log('ru-speech-guard: OK');
