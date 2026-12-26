import assert from 'node:assert/strict';
import {
  isRussianPersona,
  cleanRuArtistName,
  cleanRuTrackTitle,
  formatRuInstruments,
  formatRuGenres,
  sanitizeRuSpokenLine,
  normalizeRuExchangeLines,
  findRuSpeechViolations,
  countRuChatMentions,
  hasRuDoubleSignoff,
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
assert.equal(cleanRuTrackTitle('- 01 - Quien Sabe', 'ZAPATRUS'), 'Quien Sabe');
assert.equal(cleanRuTrackTitle('03. Night Train', 'Some Band'), 'Night Train');
assert.equal(cleanRuTrackTitle('7 Seconds', 'Youssou N Dour'), '7 Seconds');

// Instruments & genres formatting
assert.deepEqual(
  formatRuInstruments(['electricguitar', 'electroamplified', 'saxophone', 'computer']),
  ['электрогитара', 'саксофон'],
);
assert.deepEqual(
  formatRuInstruments(['electricguitar', 'electroamplified', 'saxophone'], { notableOnly: true }),
  ['саксофон'],
);
assert.deepEqual(formatRuGenres(['funk_soul'], ['funk', 'groove']), ['фанк']);
assert.deepEqual(formatRuGenres(['funk_soul'], ['soul']), ['соул']);
assert.deepEqual(formatRuGenres(['rock_and_roll', 'new_wave']), ['рок-н-ролл', 'нью-вейв']);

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

// Cliché & parasite detection (Wave 1 + Wave 2)
assert.ok(findRuSpeechViolations('Ну что, поехали в новый час!').includes('ну что'));
assert.ok(findRuSpeechViolations('Это был тот самый трек, который держит.').includes('тот самый / тот случай'));
assert.ok(findRuSpeechViolations('Панк без наворотов, ровно тот случай, когда группе хватает пары аккордов.').includes('тот самый / тот случай'));
assert.ok(findRuSpeechViolations('Predator отыграл, и это тот случай, когда название простенькое.').includes('тот самый / тот случай'));
assert.ok(findRuSpeechViolations('Джимми сказал фразу.\nИменно. RIDDIMPERIALISM держали ритм.').includes('именно / вот именно'));
assert.ok(findRuSpeechViolations('Держит крепко, без лишних украшений.').includes('без лишних слов'));
assert.ok(findRuSpeechViolations('А теперь Sinkhole с новым треком.').includes('дикторский штамп «а теперь»'));
assert.ok(findRuSpeechViolations('Как раз то, что нужно для субботы.').includes('как раз то, что нужно'));
assert.ok(findRuSpeechViolations('Держим гитары погромче!').includes('погромче'));
assert.ok(findRuSpeechViolations('Ставь на неё ухо — она ответит.').includes('калька про ухо/уши'));
assert.ok(findRuSpeechViolations('Слушатель, держи уши открытыми.').includes('калька про ухо/уши'));
assert.ok(findRuSpeechViolations('Доживи остаток дня в том же темпе.').includes('доживи остаток'));
assert.ok(findRuSpeechViolations('Добрый вечер, ты в эфире.').includes('приветствие по времени суток'));
assert.ok(findRuSpeechViolations('А теперь переносимся в Австралию.').includes('переносимся в страну'));
assert.ok(findRuSpeechViolations('Вот именно, гитара тут главная.').includes('именно / вот именно'));
assert.ok(findRuSpeechViolations('Хорошая нота для пустого эфира.').includes('пустой зал/эфир'));
assert.ok(findRuSpeechViolations('И дышать, честно говоря, некогда.').includes('вводный паразит'));
assert.ok(findRuSpeechViolations('Спасибо за компанию, было круто.').includes('дежурные благодарности'));
assert.ok(findRuSpeechViolations('Эта музыка не про форму, а про суть.').includes('штамп «не про X, а про Y»'));
assert.ok(findRuSpeechViolations('А в сети про эту группу только фильмы.').includes('мета-комментарий про поиск в сети'));
assert.ok(findRuSpeechViolations('Здесь звук electroamplified и плотный бас.').includes('сырой тег electroamplified'));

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

// Stem repetition across recap (2+ lines)
const recapStems = [
  'Какая неожиданная пластинка в эфире.',
  'Ещё одна неожиданная работа из Австралии.',
].join('\n');
assert.ok(findRuSpeechViolations('Совсем неожиданная концовка трека.', { recap: recapStems }).some((v) => v.includes('повтор')));

// Bigram repetition across recap (even 1 prior line)
const recapBigrams = [
  'Если что, я за иронию, без соплей.',
  'Гитары шершавые, бочка дышит.',
].join('\n');
assert.ok(
  findRuSpeechViolations('Гитары гудели, бочка дышала.', { recap: recapBigrams }).some((v) => v.includes('повтор оборота')),
);
assert.ok(
  findRuSpeechViolations('Час прошёл без соплей.', { recap: recapBigrams }).some((v) => v.includes('повтор оборота')),
);

// Exchange structural guards
assert.equal(
  countRuChatMentions([
    { text: 'Пиши в чат лобби клуба.' },
    { text: 'Да, заявки там читаем.' },
  ]),
  2,
);
assert.equal(
  countRuChatMentions([
    { text: 'Пиши в чат лобби клуба.' },
    { text: 'Поехали слушать музыку.' },
  ]),
  1,
);
assert.equal(
  hasRuDoubleSignoff([
    { text: 'До следующего выпуска, слушатель.' },
    { text: 'Увидимся в подвале.' },
  ]),
  true,
);
assert.equal(
  hasRuDoubleSignoff([
    { text: 'Час вышел плотный и громкий.' },
    { text: 'Увидимся в подвале.' },
  ]),
  false,
);

// Retry note & link style rotation
assert.match(ruSpeechRetryNote(['ну что']), /РЕДАКТУРА ЭФИРА/);
const s1 = pickRuLinkStyle('track-a');
const s2 = pickRuLinkStyle('track-a');
assert.notEqual(s1, s2, 'consecutive picks never repeat the same style');

console.log('ru-speech-guard: OK');
