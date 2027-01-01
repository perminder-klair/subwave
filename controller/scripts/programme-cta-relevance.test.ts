import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-cta-relevance-'));
process.env.STATE_DIR = root;
writeFileSync(join(root, 'club-track-meta.json'), JSON.stringify({
  byKey: {
    'aire||dusty words': { instruments: ['trumpet'] },
  },
  byFile: {},
}), 'utf8');

const settings = await import('../src/settings.js');
const {
  EPISODE_CTA_CONFIG,
  finalizeEpisodeIntroLines,
  finalizeEpisodeLines,
  finalizeEpisodeText,
  stripEpisodeCta,
} = await import('../src/broadcast/episode-cta.js');
const { linkPrompt } = await import('../src/llm/internal/prompts/scripts.js');
const { buildContextLines } = await import('../src/llm/internal/prompts/context.js');
const {
  selectSleeveNotes,
  sleeveNotesFor,
} = await import('../src/llm/internal/prompts/sleeve-notes.js');

try {
  await settings.load();
  await settings.update({ djHouseRules: 'Speak warmly. Пишите в чат лобби клуба.' });
  const persona = (id: string) => ({ id, language: 'Russian', name: id });
  const host = persona('host');
  const guest = persona('guest');
  const finalized = finalizeEpisodeLines([
    { persona: host, text: 'Какой выбор меняет слушание?' },
    { persona: guest, text: 'Такая пауза делает вход заметнее.' },
    { persona: host, text: 'Пишите в чат лобби клуба.' },
    { persona: guest, text: 'Тогда возвращаемся к этому контрасту.' },
    { persona: host, text: 'Подписывайтесь и оставляйте комментарии.' },
  ], host);

  assert.deepEqual(finalized.map(line => line.text), [
    'Какой выбор меняет слушание?',
    'Такая пауза делает вход заметнее.',
    'Тогда возвращаемся к этому контрасту.',
    EPISODE_CTA_CONFIG.ru.text,
    EPISODE_CTA_CONFIG.ru.signOff,
  ], 'the finalizer preserves question/answer content and moves one CTA to the terminal edge');
  assert.equal(finalized.filter(line => line.text === EPISODE_CTA_CONFIG.ru.text).length, 1);
  assert.equal(finalized.at(-1)?.text, EPISODE_CTA_CONFIG.ru.signOff);
  assert.equal(
    finalizeEpisodeText('Продолжение. Пишите в чат лобби клуба. Финальная мысль.', host),
    `Продолжение. Финальная мысль. ${EPISODE_CTA_CONFIG.ru.text} ${EPISODE_CTA_CONFIG.ru.signOff}`,
  );
  assert.equal(stripEpisodeCta('Пишите в чат лобби клуба. Остаётся вывод.'), 'Остаётся вывод.');
  assert.equal(stripEpisodeCta('That is the callback. Tell us what you think in the lobby chat.'), 'That is the callback.');
  assert.deepEqual(finalizeEpisodeIntroLines([
    { persona: host, text: 'Открываем программу.' },
    { persona: guest, text: 'Вот вопрос выпуска.' },
    { persona: host, text: 'Пишите в чат лобби клуба.' },
  ], host).map(line => line.text), [
    'Открываем программу.',
    'Вот вопрос выпуска.',
    EPISODE_CTA_CONFIG.ru.text,
  ], 'a CTA-only closing host turn becomes the canonical intro CTA without breaking the exchange');
  const personaPrompt = settings.renderDjPrompt({
    id: 'host',
    name: 'Host',
    language: 'Russian',
    soul: 'Точный ведущий. Подписывайтесь и оставляйте комментарии.',
  });
  assert.doesNotMatch(personaPrompt, /Пишите|Подписывайтесь|чат|комментари/i);
  const scenario = buildContextLines({
    activeShow: { name: 'Тема часа', topic: 'Гитара важна. Пиши в чат лобби клуба.' },
  }, { contextFields: ['show'] }).join('\n');
  assert.match(scenario, /Гитара важна/);
  assert.doesNotMatch(scenario, /Пиши|чат|лобби/i);

  const notes = [
    'Album: Archive Collection.',
    'Country: Finland.',
    'Release year: 1998.',
    'Notable instruments: trumpet.',
  ];
  assert.deepEqual(selectSleeveNotes(notes), ['Album: Archive Collection.'], 'a normal link gets only one supplemental fact');
  assert.deepEqual(
    selectSleeveNotes(['Notable instruments: trumpet.'], true, { showTopic: 'гитара и гитарная музыка' }),
    [],
    'AIRE — Dusty Words must not inherit the trumpet into the Jimmy guitar show',
  );
  assert.deepEqual(
    selectSleeveNotes(['Notable instruments: trumpet.'], true, { showTopic: 'духовые инструменты' }),
    ['Notable instruments: trumpet.'],
    'an instrument can enter only a topically relevant show',
  );
  assert.deepEqual(selectSleeveNotes([], true, { showTopic: '' }), [], 'absent context adds no fact');

  const trumpetPrompt = linkPrompt({
    current: { title: 'Dusty Words', artist: 'AIRE' },
    context: { activeShow: { id: 'jimmy', name: 'В гостях у Джимми', topic: 'гитара и гитарная музыка' } },
    persona: host,
  });
  assert.doesNotMatch(trumpetPrompt, /Notable instruments:|труб/i);
  assert.match(trumpetPrompt, /Track on air:\n- Dusty Words by AIRE/);

  const missing = { title: 'Запретный рейс', artist: 'Секунды' };
  assert.deepEqual(sleeveNotesFor(missing, 2026, { russian: true }), []);
  const missingPrompt = linkPrompt({
    current: missing,
    context: { activeShow: { id: 'show', name: 'Последний сеанс', topic: '' } },
    persona: host,
  });
  assert.match(missingPrompt, /No additional track fact was supplied/);
  assert.match(missingPrompt, /do not explain what is not known or speculate/);
  assert.doesNotMatch(missingPrompt, /Sleeve Notes:\n- (?!None selected)/);

  console.log('programme-cta-relevance: OK');
} finally {
  await removeTempDir(root);
}
