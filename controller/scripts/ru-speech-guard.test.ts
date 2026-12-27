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
  isRuPlaceholderAlbum,
  ruSpeechRetryNote,
  shouldAcceptRuRetry,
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
assert.equal(cleanRuTrackTitle('jeffos_dream_small_things', "Jeffo's Dream"), 'Small things');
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
assert.ok(findRuSpeechViolations('Ну что, поехали в новый час!').some((v) => v.startsWith('ну что')), 'expected ну что');
assert.ok(findRuSpeechViolations('Это был тот самый трек, который держит.').some((v) => v.startsWith('тот самый / тот случай')), 'expected тот самый / тот случай');
assert.ok(findRuSpeechViolations('Панк без наворотов, ровно тот случай, когда группе хватает пары аккордов.').some((v) => v.startsWith('тот самый / тот случай')), 'expected тот самый / тот случай');
assert.ok(findRuSpeechViolations('Predator отыграл, и это тот случай, когда название простенькое.').some((v) => v.startsWith('тот самый / тот случай')), 'expected тот самый / тот случай');
assert.ok(findRuSpeechViolations('Джимми сказал фразу.\nИменно. RIDDIMPERIALISM держали ритм.').some((v) => v.startsWith('именно / вот именно')), 'expected именно / вот именно');
assert.ok(findRuSpeechViolations('Держит крепко, без лишних украшений.').some((v) => v.startsWith('без лишних слов')), 'expected без лишних слов');
assert.ok(findRuSpeechViolations('А теперь Sinkhole с новым треком.').some((v) => v.startsWith('дикторский штамп «а теперь»')), 'expected дикторский штамп «а теперь»');
assert.ok(findRuSpeechViolations('Как раз то, что нужно для субботы.').some((v) => v.startsWith('как раз то, что нужно')), 'expected как раз то, что нужно');
assert.ok(findRuSpeechViolations('Держим гитары погромче!').some((v) => v.startsWith('погромче')), 'expected погромче');
assert.ok(findRuSpeechViolations('Ставь на неё ухо — она ответит.').some((v) => v.startsWith('калька про ухо/уши')), 'expected калька про ухо/уши');
assert.ok(findRuSpeechViolations('Слушатель, держи уши открытыми.').some((v) => v.startsWith('калька про ухо/уши')), 'expected калька про ухо/уши');
assert.ok(findRuSpeechViolations('Доживи остаток дня в том же темпе.').some((v) => v.startsWith('доживи остаток')), 'expected доживи остаток');
assert.ok(findRuSpeechViolations('Добрый вечер, ты в эфире.').some((v) => v.startsWith('приветствие по времени суток')), 'expected приветствие по времени суток');
assert.ok(findRuSpeechViolations('А теперь переносимся в Австралию.').some((v) => v.startsWith('переносимся в страну')), 'expected переносимся в страну');
assert.ok(findRuSpeechViolations('Вот именно, гитара тут главная.').some((v) => v.startsWith('именно / вот именно')), 'expected именно / вот именно');
assert.ok(findRuSpeechViolations('Хорошая нота для пустого эфира.').some((v) => v.startsWith('пустой зал/эфир')), 'expected пустой зал/эфир');
assert.ok(findRuSpeechViolations('И дышать, честно говоря, некогда.').some((v) => v.startsWith('вводный паразит')), 'expected вводный паразит');
assert.ok(findRuSpeechViolations('Спасибо за компанию, было круто.').some((v) => v.startsWith('дежурные благодарности')), 'expected дежурные благодарности');
assert.ok(findRuSpeechViolations('Эта музыка не про форму, а про суть.').some((v) => v.startsWith('штамп «не про X, а про Y»')), 'expected штамп «не про X, а про Y»');
assert.ok(findRuSpeechViolations('А в сети про эту группу только фильмы.').some((v) => v.startsWith('мета-комментарий про поиск в сети')), 'expected мета-комментарий про поиск в сети');
assert.ok(findRuSpeechViolations('Здесь звук electroamplified и плотный бас.').some((v) => v.startsWith('сырой тег electroamplified')), 'expected сырой тег electroamplified');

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

// RADIO-40: hyphen-slug cleanup & preserving normal hyphenated titles
assert.equal(cleanRuTrackTitle('dixieland-en-sol-majeur-bassmanu51', 'BassManu51'), 'Dixieland en sol majeur');
assert.equal(cleanRuTrackTitle('Dr.Jazz - Dreams', 'Tunguska Electronic Music Society'), 'Dr.Jazz - Dreams');
assert.equal(cleanRuTrackTitle('Lo-Fi', 'Some Artist'), 'Lo-Fi');

// RADIO-40: placeholder album detection
assert.equal(isRuPlaceholderAlbum('Selftitled', 'Bayard Russell', "A Candle That's Burning"), true);
assert.equal(isRuPlaceholderAlbum('Self-Titled', 'Artist', 'Song'), true);
assert.equal(isRuPlaceholderAlbum('2015', 'UletarnO', 'Друг'), true);
assert.equal(isRuPlaceholderAlbum('DEMO', 'Artist', 'Song'), true);
assert.equal(isRuPlaceholderAlbum('[Unknown Album]', 'Artist', 'Song'), true);
assert.equal(isRuPlaceholderAlbum('The Beautiful Machine', 'Josh Woodward', 'California Lullabye'), false);
assert.equal(isRuPlaceholderAlbum('Our Native Tongue', 'Caleb Lemond', 'Daughter of Eve'), false);
assert.equal(isRuPlaceholderAlbum('Magnolia Soul', 'Seth Power', 'Only Life'), false);

// RADIO-40: pseudo-chamber clichés & snippet reporting
const vChamber = findRuSpeechViolations('Ночной камерный час, значит. Садись поближе, Марта, тут всё будет тихо и по делу — без спешки.');
assert.ok(vChamber.some((v) => v.startsWith('тихо и по делу') && v.includes('«')), String(vChamber));
assert.ok(vChamber.some((v) => v.startsWith('без спешки / без суеты')), String(vChamber));
assert.ok(vChamber.some((v) => v.startsWith('кривая мизансцена / галлюцинация')), String(vChamber));
assert.ok(findRuSpeechViolations('Ночные записи любят воздух в комнате.').some((v) => v.startsWith('штамп про воздух/дыхание комнаты')));
assert.ok(findRuSpeechViolations('Здесь слышно дыхание комнаты, вещь живёт в помещении.').some((v) => v.startsWith('штамп про воздух/дыхание комнаты')));
assert.ok(findRuSpeechViolations('Важна пауза между нотами.').some((v) => v.startsWith('штамп про паузы/тишину в нотах')));
assert.ok(findRuSpeechViolations('Песня не старается тебя ничем удивить и не пытается доказать правоту.').some((v) => v.startsWith('описание музыки через отрицание')));
assert.ok(findRuSpeechViolations('И без бумажек на полях.').some((v) => v.startsWith('кривая мизансцена / галлюцинация')));
assert.ok(findRuSpeechViolations('Вот и славно, поехали дальше.').some((v) => v.startsWith('шаблонное поддакивание')));

// RADIO-40: retry note includes draft & shouldAcceptRuRetry rejects worse/equal retries
const rNote = ruSpeechRetryNote(['тихо и по делу («тихо и по делу»)'], 'Джимми: Тут тихо и по делу.');
assert.match(rNote, /ОТКЛОНЁННЫЙ ЧЕРНОВИК/);
assert.match(rNote, /Джимми: Тут тихо и по делу\./);
assert.equal(shouldAcceptRuRetry(['a'], []), true);
assert.equal(shouldAcceptRuRetry(['a', 'b'], ['a']), true);
assert.equal(shouldAcceptRuRetry(['a'], ['a']), false);
assert.equal(shouldAcceptRuRetry(['a'], ['a', 'b']), false);

assert.ok(findRuSpeechViolations('Тот случай, когда гитара говорит громче слов.').some((v) => v.startsWith('тот самый / тот случай')));
assert.ok(findRuSpeechViolations('Теги peaceful и downtempo тут читаются прямо по звуку.').some((v) => v.startsWith('утечка сырых тегов карточки')));

assert.ok(findRuSpeechViolations('У меня на стойке гитары звучат громко.').some((v) => v.startsWith('упоминание барной стойки/реквизита')));
assert.deepEqual(findRuSpeechViolations('В эфире «Блюз за стойкой» на Андеграунд Холле.', { ignoreNames: ['Блюз за стойкой'] }), []);
assert.ok(findRuSpeechViolations('Пиши в чат, тебе там точно ответят.').some((v) => v.startsWith('ложное обещание ответа в чате')));
assert.ok(findRuSpeechViolations('Рассказывай, только коротко.').some((v) => v.startsWith('обрыв соведущего / псевдофилософия')));
assert.ok(findRuSpeechViolations('Где блюз перестаёт быть блюзом и становится настроением.').some((v) => v.startsWith('обрыв соведущего / псевдофилософия')));

assert.ok(findRuSpeechViolations('Подборка получилась спокойная, без лишней суеты.').some((v) => v.startsWith('без лишних слов')));
assert.ok(findRuSpeechViolations('Подборка получилась спокойная, без лишней суеты.').some((v) => v.startsWith('поучения слушателю / самооценка эфира')));
assert.ok(findRuSpeechViolations('Всё собранно, без лишней громкости.').some((v) => v.startsWith('без лишних слов')));
assert.ok(findRuSpeechViolations('Мелодия держит мягко, а голос звучит очень по-своему.').some((v) => v.startsWith('выдуманная аудиокритика')));
assert.ok(findRuSpeechViolations('У трека есть внутренний пульс, который не отпускает до конца.').some((v) => v.startsWith('выдуманная аудиокритика')));
assert.ok(findRuSpeechViolations('Место для плотного грува.').some((v) => v.startsWith('выдуманная аудиокритика')));
assert.ok(findRuSpeechViolations('Музыка, которую приятно слушать внимательно.').some((v) => v.startsWith('поучения слушателю / самооценка эфира')));

console.log('ru-speech-guard: OK');
