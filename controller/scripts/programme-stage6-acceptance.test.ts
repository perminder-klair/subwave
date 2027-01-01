// Stage 6 local acceptance: one production-shaped replay matrix for every
// configured programme format. The fixtures use the real 2026-12-29 facts
// where those exist and synthetic, explicitly labeled context elsewhere.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-programme-stage6-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const { djExchangePayload } = await import('../src/broadcast/webhooks.js');
const {
  PROGRAMME_FORMAT_KINDS,
  programmeFormatPrompt,
  resolveProgrammeFormat,
} = await import('../src/broadcast/programme-format.js');
const {
  EPISODE_CTA_CONFIG,
  finalizeEpisodeLines,
} = await import('../src/broadcast/episode-cta.js');
const {
  exchangeCompletesInTime,
  exchangeDeliveryDeadline,
  exchangeFirstVoiceInTime,
} = await import('../src/broadcast/exchange-delivery-policy.js');
const {
  exchangeContextLines,
  featureTask,
  introTask,
  outroTask,
} = await import('../src/llm/internal/prompts/programme.js');
const { groundingDecision } = await import('../src/skills/abstain-policy.js');
const { buildEpisodeBrief } = await import('../src/broadcast/episode-brief.js');

type Persona = { id: string; name: string; language: string };
type Turn = { persona: Persona; text: string };
type Beat = 'intro' | 'feature' | 'outro';
type ReplayFixture = {
  kind: string;
  showName: string;
  source: '2026-12-29' | 'synthetic';
  subject: string;
  evidence: string;
  host: Persona;
  guest: Persona;
  beats: Record<Beat, Turn[]>;
  timing: Record<Beat, { firstVoiceMs: number; completeMs: number }>;
};

const jimmy = { id: 'p_jimmy', name: 'Джимми', language: 'Russian' };
const marta = { id: 'p_marta', name: 'Марта', language: 'Russian' };
const host = (kind: string) => ({ id: `host-${kind}`, name: `Ведущий ${kind}`, language: 'Russian' });
const guest = (kind: string) => ({ id: `guest-${kind}`, name: `Слушатель ${kind}`, language: 'Russian' });
const line = (persona: Persona, text: string): Turn => ({ persona, text });

const fixtures: ReplayFixture[] = [
  {
    kind: 'pervy-signal-notes',
    showName: 'Первый сигнал',
    source: '2026-12-29',
    subject: 'Пауза перед припевом',
    evidence: 'Проверенная карточка называет версию 2001 года и укороченный вход припева.',
    host: jimmy,
    guest: marta,
    beats: {
      intro: [
        line(jimmy, 'Начнём с одного вопроса: как пауза перед припевом меняет ожидание?'),
        line(marta, 'Я буду слушать, где выдержка становится частью ответа.'),
        line(jimmy, 'У этой записи есть конкретная версия для проверки.'),
        line(marta, 'Тогда сравним её вход с тем, что обещает начало фразы.'),
      ],
      feature: [
        line(jimmy, 'У этой версии есть ясный ход: пауза перед припевом держит внимание.'),
        line(marta, 'Звучит почти как задержка дыхания, но трек при этом не останавливается.'),
        line(jimmy, 'Что именно подтверждает карточка об этом месте?'),
        line(marta, 'В данных указан укороченный вход второго припева в этой версии.'),
        line(jimmy, 'Тогда слушаем возврат к припеву уже через эту выдержанную паузу.'),
      ],
      outro: [
        line(jimmy, 'Вопрос о паузе свёлся к тому, как ожидание входит в форму.'),
        line(marta, 'Именно выдержка, а не остановка, стала слышимым контрастом.'),
        line(jimmy, 'Пишите в чат лобби клуба.'),
        line(marta, 'Вернёмся к этой детали в следующей записи, если она даст новый поворот.'),
      ],
    },
    timing: {
      intro: { firstVoiceMs: 18_400, completeMs: 38_600 },
      feature: { firstVoiceMs: 27_500, completeMs: 43_200 },
      outro: { firstVoiceMs: 31_700, completeMs: 44_100 },
    },
  },
  {
    kind: 'blyuz-stoyka-vinyl',
    showName: 'Блюз за стойкой',
    source: 'synthetic',
    subject: 'Сухой микс и пустое пространство',
    evidence: 'Лейбловая карточка называет переиздание и подтверждает мастер 1997 года.',
    host: host('blyuz-stoyka-vinyl'),
    guest: guest('blyuz-stoyka-vinyl'),
    beats: {
      intro: [
        line(host('blyuz-stoyka-vinyl'), 'Открываем выпуск с вопроса о сухом миксе, а не с картинки комнаты.'),
        line(guest('blyuz-stoyka-vinyl'), 'Такой звук оставляет пустоту, которая тоже влияет на ритм.'),
        line(host('blyuz-stoyka-vinyl'), 'Проверим этот контраст на данных о мастере.'),
        line(guest('blyuz-stoyka-vinyl'), 'И оставим впечатление впечатлением, а не фактом.'),
      ],
      feature: [
        line(host('blyuz-stoyka-vinyl'), 'Карточка выпуска подтверждает мастер 1997 года.'),
        line(guest('blyuz-stoyka-vinyl'), 'Мне слышится больше воздуха между ударом и затуханием.'),
        line(host('blyuz-stoyka-vinyl'), 'Этот контекст не доказывает впечатление, но объясняет, что мы сравниваем.'),
        line(guest('blyuz-stoyka-vinyl'), 'Возвращаемся к музыке с конкретной разницей в расположении деталей.'),
      ],
      outro: [
        line(host('blyuz-stoyka-vinyl'), 'Мы обсудили подтверждённый мастер и субъективно сухой контур.'),
        line(guest('blyuz-stoyka-vinyl'), 'Пустота между деталями так и осталась спорной, но теперь она названа.'),
        line(host('blyuz-stoyka-vinyl'), 'Подписывайтесь на программу.'),
        line(guest('blyuz-stoyka-vinyl'), 'К этому впечатлению можно вернуться при следующем сравнении.'),
      ],
    },
    timing: {
      intro: { firstVoiceMs: 16_900, completeMs: 36_800 },
      feature: { firstVoiceMs: 26_200, completeMs: 41_700 },
      outro: { firstVoiceMs: 30_400, completeMs: 43_300 },
    },
  },
  {
    kind: 'bez-granits-dossier',
    showName: 'Без границ',
    source: 'synthetic',
    subject: 'Ритм в двух несмежных музыкальных языках',
    evidence: 'Два источника подтверждают релизные годы и инструментальный состав обеих записей.',
    host: host('bez-granits-dossier'),
    guest: guest('bez-granits-dossier'),
    beats: {
      intro: [
        line(host('bez-granits-dossier'), 'Сегодня проверяем не географию, а способ слышать повторение ритма.'),
        line(guest('bez-granits-dossier'), 'Граница здесь может зависеть от роли одной и той же детали.'),
        line(host('bez-granits-dossier'), 'У обеих записей есть подтверждённые опорные данные.'),
        line(guest('bez-granits-dossier'), 'Сравним их без обещаний о сценах и происхождении.'),
      ],
      feature: [
        line(host('bez-granits-dossier'), 'В обеих записях подтверждён инструментальный состав.'),
        line(guest('bez-granits-dossier'), 'Но повтор один раз держит форму, а другой ведёт внимание внутрь звучания.'),
        line(host('bez-granits-dossier'), 'Где именно наше сравнение перестаёт быть симметричным?'),
        line(guest('bez-granits-dossier'), 'В роли паузы: у одной она разделяет фразы, у другой меняет центр.'),
      ],
      outro: [
        line(host('bez-granits-dossier'), 'Исходная граница между языками оказалась вопросом о роли ритма.'),
        line(guest('bez-granits-dossier'), 'Часть ответа осталась открытой: повтор не тождествен функции.'),
        line(host('bez-granits-dossier'), 'Напишите в чат.'),
        line(guest('bez-granits-dossier'), 'Возвращаемся к границе без попытки объявить её исчезнувшей.'),
      ],
    },
    timing: {
      intro: { firstVoiceMs: 20_100, completeMs: 39_900 },
      feature: { firstVoiceMs: 29_800, completeMs: 42_600 },
      outro: { firstVoiceMs: 33_100, completeMs: 44_500 },
    },
  },
  {
    kind: 'jimmy-club-session',
    showName: 'В гостях у Джимми',
    source: '2026-12-29',
    subject: 'AIRE — Dusty Words и гитарная рамка шоу',
    evidence: 'Локальный факт о треке не содержит разрешения привязывать нерелевантную трубу к теме гитары.',
    host: jimmy,
    guest: marta,
    beats: {
      intro: [
        line(jimmy, 'Открываем сессию вопросом о том, где гитарный контур остаётся главным.'),
        line(marta, 'Без обещаний встречи, гостя или концерта.'),
        line(jimmy, 'Проверим только то, что дано записью и темой выпуска.'),
        line(marta, 'А впечатление оставим ответом на исходный вопрос.'),
      ],
      feature: [
        line(jimmy, 'AIRE и Dusty Words можно обсудить без добавления нерелевантной трубы.'),
        line(marta, 'Гитарная тема задаёт рамку, но не переписывает карточку записи.'),
        line(jimmy, 'Что из звучания отвечает нашей сессии?'),
        line(marta, 'Только проверенная деталь и наше впечатление от неё, без биографических выдумок.'),
      ],
      outro: [
        line(jimmy, 'К исходному вопросу вернуло именно различие между темой и карточкой.'),
        line(marta, 'Сессия не стала выдуманной встречей и сохранила музыкальный предмет.'),
        line(jimmy, 'Оставляйте комментарии.'),
        line(marta, 'Следующий шаг слушателя — услышать, где рамка действительно выдерживается.'),
      ],
    },
    timing: {
      intro: { firstVoiceMs: 19_200, completeMs: 37_700 },
      feature: { firstVoiceMs: 28_300, completeMs: 42_900 },
      outro: { firstVoiceMs: 32_800, completeMs: 44_000 },
    },
  },
  {
    kind: 'podval-underground-dig',
    showName: 'Вечерний подвал',
    source: 'synthetic',
    subject: 'Шум ленты и незакрытый авторский вопрос',
    evidence: 'Архивное описание подтверждает самостоятельный релиз и аналоговую мастер-ленту.',
    host: host('podval-underground-dig'),
    guest: guest('podval-underground-dig'),
    beats: {
      intro: [
        line(host('podval-underground-dig'), 'Углубляемся в один вопрос: что шум ленты добавляет к форме записи.'),
        line(guest('podval-underground-dig'), 'Без легенды о месте и без выдуманной ночной истории.'),
        line(host('podval-underground-dig'), 'Опора — подтверждённая аналоговая лента.'),
        line(guest('podval-underground-dig'), 'Неясным оставим то, что источник действительно не объясняет.'),
      ],
      feature: [
        line(host('podval-underground-dig'), 'Описание релиза подтверждает аналоговую мастер-ленту.'),
        line(guest('podval-underground-dig'), 'Шум здесь кажется полем, но это впечатление, а не атрибуция.'),
        line(host('podval-underground-dig'), 'Почему этот остаток важнее чистого исправления?'),
        line(guest('podval-underground-dig'), 'Он показывает границу, где техническая среда влияет на слушание, не называя автора решения.'),
      ],
      outro: [
        line(host('podval-underground-dig'), 'Мы вернулись к исходному вопросу через подтверждённую среду записи.'),
        line(guest('podval-underground-dig'), 'Незакрытой осталась причина конкретного решения, и мы её не додумывали.'),
        line(host('podval-underground-dig'), 'Подписывайтесь и пишите.'),
        line(guest('podval-underground-dig'), 'Следующее углубление должно начать с этого предела знания.'),
      ],
    },
    timing: {
      intro: { firstVoiceMs: 17_600, completeMs: 37_900 },
      feature: { firstVoiceMs: 28_900, completeMs: 43_500 },
      outro: { firstVoiceMs: 34_000, completeMs: 44_700 },
    },
  },
  {
    kind: 'posledniy-seans-archive',
    showName: 'Последний сеанс',
    source: '2026-12-29',
    subject: 'Запретный рейс — Секунды без выдуманного архивного факта',
    evidence: 'Справочная запись не дала дополнительной заметки; выпуск может говорить только о доступном названии и контексте.',
    host: host('posledniy-seans-archive'),
    guest: guest('posledniy-seans-archive'),
    beats: {
      intro: [
        line(host('posledniy-seans-archive'), 'Начнём с вопроса, что можно собрать без выдуманной архивной находки.'),
        line(guest('posledniy-seans-archive'), 'Название записи — доступная опора, но не доказательство истории.'),
        line(host('posledniy-seans-archive'), 'Будем связывать только наблюдения выпуска.'),
        line(guest('posledniy-seans-archive'), 'Возвращение к вопросу станет финальной проверкой монтажа.'),
      ],
      feature: [
        line(host('posledniy-seans-archive'), 'У Запретного рейса группы Секунды нет безопасной дополнительной справки.'),
        line(guest('posledniy-seans-archive'), 'Это не повод объявлять находку: доступно только название и контекст выпуска.'),
        line(host('posledniy-seans-archive'), 'Какое наблюдение всё же связано с последовательностью?'),
        line(guest('posledniy-seans-archive'), 'Переход к следующей детали можно объяснить монтажом, не приписывая записи историю.'),
      ],
      outro: [
        line(host('posledniy-seans-archive'), 'Вопрос выпуска остаётся вопросом: какие детали действительно связаны.'),
        line(guest('posledniy-seans-archive'), 'Мы отделили наблюдение от отсутствующей архивной заметки.'),
        line(host('posledniy-seans-archive'), 'Пишите в чат лобби.'),
        line(guest('posledniy-seans-archive'), 'Callback к началу завершает сеанс без общего вывода о всей эпохе.'),
      ],
    },
    timing: {
      intro: { firstVoiceMs: 21_300, completeMs: 40_200 },
      feature: { firstVoiceMs: 30_500, completeMs: 43_800 },
      outro: { firstVoiceMs: 34_600, completeMs: 44_800 },
    },
  },
];

await settings.load();
after(async () => {
  queue.djLog = [];
  await removeTempDir(root);
});

function beatKind(beat: Beat): string {
  return `programme-${beat}`;
}

function replayBeat(fixture: ReplayFixture, beat: Beat) {
  const cast = [fixture.host, fixture.guest];
  const cleaned = fixture.beats[beat].map(turn => {
    const verdict = queue.speakableLine(turn.text, beatKind(beat), {
      persona: turn.persona as never,
      cast: cast as never[],
      names: cast.map(persona => persona.name),
    });
    assert.equal(verdict.dropped, null, `${fixture.kind}/${beat}: ${turn.text}`);
    return { persona: turn.persona, text: verdict.text };
  });
  const aired = beat === 'outro'
    ? finalizeEpisodeLines(cleaned, fixture.host)
    : cleaned;
  const payload = djExchangePayload(aired, beatKind(beat));
  const deadline = exchangeDeliveryDeadline(beatKind(beat), 1_000_000);
  const timing = fixture.timing[beat];
  assert.equal(
    exchangeFirstVoiceInTime(deadline, 0, deadline.triggeredAtMs + timing.firstVoiceMs),
    true,
    `${fixture.kind}/${beat}: first voice misses its deadline`,
  );
  assert.equal(
    exchangeCompletesInTime(deadline, 0, deadline.triggeredAtMs + timing.completeMs),
    true,
    `${fixture.kind}/${beat}: completion misses its deadline`,
  );
  assert.equal(
    exchangeFirstVoiceInTime(deadline, 0, deadline.firstVoiceByMs + 1),
    false,
    `${fixture.kind}/${beat}: first-voice boundary is closed`,
  );
  assert.equal(
    exchangeCompletesInTime(deadline, 0, deadline.completeByMs + 1),
    false,
    `${fixture.kind}/${beat}: completion boundary is closed`,
  );
  return { aired, payload, deadline, timing };
}

test('the Stage 6 matrix names the six configured formats exactly once', () => {
  assert.deepEqual(fixtures.map(fixture => fixture.kind), PROGRAMME_FORMAT_KINDS);
  assert.equal(new Set(fixtures.map(fixture => fixture.source)).has('2026-12-29'), true);
  assert.equal(fixtures.filter(fixture => fixture.source === '2026-12-29').length, 3);
  assert.equal(fixtures.filter(fixture => fixture.source === 'synthetic').length, 3);
});

for (const fixture of fixtures) {
  test(`${fixture.kind} replays stable transcripts, turns, timing, CTA and loops`, () => {
    const show = {
      id: `show-${fixture.kind}`,
      name: fixture.showName,
      topic: fixture.subject,
      segmentSkill: fixture.kind,
    };
    const format = resolveProgrammeFormat(show);
    assert.equal(format?.kind, fixture.kind);
    assert.match(programmeFormatPrompt(show), new RegExp(fixture.showName));
    const brief = buildEpisodeBrief({
      show,
      format,
      plan: { angle: fixture.subject, introNote: 'Open on the question.', outroNote: 'Return to it.' },
      preparationSubject: fixture.subject,
      occurrenceId: `${fixture.kind}-stage6`,
      preparationStamp: `${fixture.kind}-2026-12-29`,
      draft: {
        topic: fixture.subject,
        mainQuestion: `Что меняет ${fixture.subject.toLowerCase()}?`,
        blocks: [...fixture.beats.intro.map(turn => turn.text)].slice(0, 3),
        uncertainties: [],
        openingHook: `Начнём с вопроса о ${fixture.subject.toLowerCase()}.`,
        closingCallback: `Вернёмся к вопросу о ${fixture.subject.toLowerCase()}.`,
      },
    });

    const prompts = [
      introTask({ show, plan: { angle: fixture.subject, introNote: 'Open.' }, episodeBrief: brief }),
      featureTask({ show, topic: fixture.subject, plan: { angle: fixture.subject }, episodeBrief: brief }),
      outroTask({ show, plan: { angle: fixture.subject, outroNote: 'Close.' }, episodeBrief: brief }),
      ...exchangeContextLines({ beat: 'intro', show, episodeBrief: brief }),
    ];
    for (const prompt of prompts) {
      assert.doesNotMatch(prompt, /episodeBrief|openingHook|closingCallback|evidenceRef|preparation\./i);
    }
    assert.match(prompts.join('\n'), /Что меняет/);

    const replays = [0, 1, 2].map(() => Object.fromEntries(
      (['intro', 'feature', 'outro'] as Beat[]).map(beat => [beat, replayBeat(fixture, beat)]),
    ));
    assert.deepEqual(replays[1], replays[0], 'the replay matrix is loop-stable');
    assert.deepEqual(replays[2], replays[0], 'a repeated replay cannot grow transcript state');

    for (const [beat, result] of Object.entries(replays[0])) {
      const spoken = fixture.beats[beat as Beat];
      const expected = beat === 'outro'
        ? finalizeEpisodeLines(spoken, fixture.host)
        : spoken;
      assert.deepEqual(result.aired, expected, `${fixture.kind}/${beat}: exact transcript order`);
      assert.equal(result.payload.text, expected.map(turn => `${turn.persona.name}: ${turn.text}`).join('\n'));
      assert.deepEqual(result.payload.turns, expected.map((turn, position) => ({
        speakerId: turn.persona.id,
        speakerName: turn.persona.name,
        text: turn.text,
        kind: beatKind(beat as Beat),
        position,
      })));
      assert.deepEqual(result.payload.turns?.map(turn => turn.position), expected.map((_turn, index) => index));
    }

    const outro = replays[0].outro.payload.turns!;
    assert.deepEqual(outro.slice(-2).map(turn => turn.text), [
      EPISODE_CTA_CONFIG.ru.text,
      EPISODE_CTA_CONFIG.ru.signOff,
    ]);
    assert.equal(outro.filter(turn => turn.text === EPISODE_CTA_CONFIG.ru.text).length, 1);
    assert.equal(outro.at(-2)?.speakerId, fixture.host.id);
    assert.equal(outro.at(-1)?.speakerId, fixture.host.id);
  });

  test(`${fixture.kind} fails closed on invalid evidence and prompt language`, () => {
    const capability = { kind: fixture.kind, toolFn: () => fixture.evidence };
    assert.deepEqual(
      groundingDecision(capability, { found: false, webAnswer: null, webSources: [] }),
      { reason: 'no external artist source data', issue: 'no_data', evidence: 'none' },
    );
    assert.deepEqual(
      groundingDecision(capability, { found: false, error: 'provider offline', webAnswer: null, webSources: [] }),
      { reason: 'no external artist source data', issue: 'source_failure', evidence: 'none' },
    );
    assert.deepEqual(
      groundingDecision(capability, {
        found: true,
        webAnswer: fixture.evidence,
        webSources: [{ title: `${fixture.showName} source` }],
      }),
      { reason: null, issue: null, evidence: 'web' },
    );
    const leaked = queue.speakableLine(
      'episodeBrief: {"openingHook":"internal"}',
      'programme-feature',
      { persona: fixture.host as never, cast: [fixture.host, fixture.guest] as never[] },
    );
    assert.deepEqual(leaked, { text: '', dropped: 'prompt-leak' });
  });
}
