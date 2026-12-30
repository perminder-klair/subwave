import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-episode-arc-'));
process.env.STATE_DIR = root;
const settings = await import('../src/settings.js');
const {
  exchangeContextLines,
  featureTask,
  introTask,
  outroTask,
  programmePlanSystem,
} = await import('../src/llm/internal/prompts/programme.js');
const { buildEpisodeBrief } = await import('../src/broadcast/episode-brief.js');
const { PROGRAMME_FORMAT_KINDS, resolveProgrammeFormat } = await import('../src/broadcast/programme-format.js');
const { banterSystem } = await import('../src/llm/internal/prompts/banter.js');
const { handoffGreetingPrompt } = await import('../src/llm/internal/prompts/scripts.js');

try {
  await settings.load();
  for (const kind of PROGRAMME_FORMAT_KINDS) {
    const show = { id: `show-${kind}`, name: 'Авторская программа', topic: 'Проверенная рамка', segmentSkill: kind };
    const format = resolveProgrammeFormat(show);
    const brief = buildEpisodeBrief({
      show,
      format,
      plan: { angle: 'Один наблюдаемый контраст', introNote: 'Поставить вопрос', outroNote: 'Вернуться к вопросу' },
      preparationSubject: 'Проверенный предмет',
      occurrenceId: `${kind}-occurrence`,
      preparationStamp: `${kind}-stamp`,
      draft: {
        topic: 'Один наблюдаемый контраст',
        mainQuestion: 'Что именно меняет это наблюдение?',
        blocks: ['исходная деталь', 'проверенный контраст', 'новое понимание'],
        uncertainties: [],
        openingHook: 'Начнём с вопроса о детали.',
        closingCallback: 'Вернёмся к вопросу о детали.',
      },
    });

    for (const prompt of [
      introTask({ show, plan: { angle: 'Угол', introNote: 'Тон' }, episodeBrief: brief }),
      featureTask({ show, topic: 'проверенный контраст', plan: { angle: 'Угол' }, episodeBrief: brief }),
      outroTask({ show, plan: { angle: 'Угол', outroNote: 'Callback' }, episodeBrief: brief }),
      exchangeContextLines({ beat: 'intro', show, plan: { angle: 'Угол' }, episodeBrief: brief }).join('\n'),
      exchangeContextLines({ beat: 'outro', show, plan: { angle: 'Угол' }, episodeBrief: brief }).join('\n'),
    ]) {
      assert.match(prompt, /Что именно меняет это наблюдение\?/);
      assert.match(prompt, /Материал этого выпуска/);
      assert.doesNotMatch(prompt, /EpisodeBrief|openingHook|closingCallback|show\.name|preparation\.subject|uncertainties|facts\b/i);
    }

    const intro = introTask({ show, plan: null, episodeBrief: brief });
    assert.match(intro, /not as a genre list|не перечисляй жанры|Set up the episode's question/i);
    assert.doesNotMatch(intro, /чат лобби|заявки можно оставить/i);
    assert.match(outroTask({ show, episodeBrief: brief }), /return to the episode's question/i);
    assert.match(programmePlanSystem('Russian', show), new RegExp(format!.showName));
    const banter = banterSystem({
      show,
      host: { id: 'host', name: 'Джимми', language: 'Russian', soul: 'точный и живой' },
      guests: [{ id: 'guest', name: 'Марта', language: 'Russian', soul: 'живой контраст' }],
      episodeBrief: brief,
    });
    assert.match(banter, /4 to 6 turns|4–6/);
    assert.match(banter, /HOST, Джимми \(host\), opens with a concise human reaction/);
    assert.match(banter, /GUEST CO-HOSTS, Марта \(guest\), answer and make the idea concrete first/);
    assert.doesNotMatch(banter, /мне кажется|для меня|это наблюдение, а не факт|явно маркир/i);
    assert.doesNotMatch(banter, /evidenceRef|turnKind|EpisodeBrief|openingHook|closingCallback/i);
    assert.doesNotMatch(banter, /бэк-анонс → середина часа/i);
    const handoff = handoffGreetingPrompt({
      personaIn: { name: 'Анна' },
      personaOut: { name: 'Марта' },
      showIn: 'Авторская программа',
      episodeBrief: brief,
    });
    assert.match(handoff, /Что именно меняет это наблюдение\?/);
    assert.match(handoff, /Introduce the episode's question naturally/i);
  }
  console.log('programme-episode-arc: OK');
} finally {
  await removeTempDir(root);
}
