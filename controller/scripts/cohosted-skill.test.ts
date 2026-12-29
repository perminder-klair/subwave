// Co-hosted skills: dynamic cast validation, persona mapping and grounded tool safety.
import assert from 'node:assert/strict';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-cohosted-skill-'));

const { cohostedSkillSchema, cohostedSkillSystem } = await import('../src/llm/internal/prompts/cohosted-skill.js');
const {
  countSpokenSentences,
  MIDSHOW_MAX_TURN_CHARS,
  MIDSHOW_MAX_TURN_SENTENCES,
} = await import('../src/llm/internal/prompts/dialogue.js');
const { runCohostedCapability } = await import('../src/skills/cohosted.js');

const host = { id: 'p_host', name: 'Mara', soul: 'measured and sceptical', language: 'English', tts: { engine: 'piper' } };
const guests = [
  { id: 'p_ada', name: 'Ada', soul: 'forensic and precise', tts: { engine: 'openai' } },
  { id: 'p_sol', name: 'Sol', soul: 'empathetic and direct', tts: { engine: 'elevenlabs' } },
];
const cast = [host, ...guests];
const full = {
  reason: 'A grounded case gives the whole cast something distinct to discuss.',
  air: true,
  lines: [
    { speaker: 'p_host', text: 'The evidence changed how this case was understood. The investigation still raises difficult questions.' },
    { speaker: 'p_ada', text: 'The timeline is the part I keep returning to. It exposes where the inquiry lost focus.' },
    { speaker: 'p_sol', text: 'The family lived with that uncertainty for years. The outcome matters, but so does what the process cost them.' },
  ],
};

test('the prompt names the exact cast, skill brief, language, and 2–5 sentence contract', () => {
  const system = cohostedSkillSystem({
    capability: { kind: 'case-discussion', desc: 'Find one historical murder case and discuss the investigation.' },
    host, guests, grounded: true,
  });
  for (const p of cast) {
    assert.match(system, new RegExp(p.id));
    assert.match(system, new RegExp(p.name));
  }
  assert.match(system, /Find one historical murder case/);
  assert.match(system, /2–5 short sentences|2-5 short sentences/);
  assert.match(system, /English/);
  assert.match(system, /source data|tool/i);
  assert.match(system, /do not write speaker labels/i);
});

test('the schema accepts exactly one ordered contribution per real persona', () => {
  const schema = cohostedSkillSchema(cast);
  assert.deepEqual(schema.parse(full), full);
  assert.equal(schema.safeParse({ ...full, lines: full.lines.slice(0, 2) }).success, false, 'missing speaker');
  assert.equal(schema.safeParse({ ...full, lines: [full.lines[0], full.lines[0], full.lines[2]] }).success, false, 'duplicate speaker');
  assert.equal(schema.safeParse({ ...full, lines: [full.lines[1], full.lines[0], full.lines[2]] }).success, false, 'wrong order');
  assert.equal(schema.safeParse({ ...full, lines: [...full.lines.slice(0, 2), { speaker: 'p_fake', text: 'Invented.' }] }).success, false, 'unknown speaker');
  assert.equal(schema.safeParse({ ...full, lines: [{ ...full.lines[0], text: '' }, ...full.lines.slice(1)] }).success, false, 'empty contribution');
  assert.equal(schema.safeParse({ reason: 'No source.', air: false, lines: [] }).success, true, 'stand-down is representable');
});

test('a programme source rubric switches to a 4–6 turn linked dialogue schema', () => {
  const schema = cohostedSkillSchema(cast, {
    programmeDialogue: true,
    evidenceRefs: ['tracks.current', 'show.topic'],
  });
  const dialogue = {
    reason: 'Есть локальные данные.',
    air: true,
    lines: [
      { speaker: host.id, turnKind: 'fact', intent: 'reaction', replyTo: null, evidenceRef: 'tracks.current', text: 'Карточка называет 2001 год.' },
      { speaker: guests[0].id, turnKind: 'impression', intent: 'question', replyTo: 1, text: 'Меня зацепило это возвращение: что мы можем подтвердить?' },
      { speaker: host.id, turnKind: 'fact', intent: 'answer', replyTo: 2, evidenceRef: 'show.topic', text: 'Тема выпуска подтверждает этот контекст.' },
      { speaker: guests[1].id, turnKind: 'impression', intent: 'callback', replyTo: 3, text: 'Для меня спор возвращается к этой детали.' },
    ],
  };
  assert.equal(schema.safeParse(dialogue).success, true);
  assert.equal(schema.safeParse({ ...dialogue, lines: dialogue.lines.slice(0, 3) }).success, false);
  assert.equal(schema.safeParse({
    ...dialogue,
    lines: dialogue.lines.map((line, index) => index === 1 ? { ...line, text: 'Звучит прекрасно.' } : line),
  }).success, true, 'a subjective turn does not need a marker vocabulary');
});

test('a programme source rubric maps 4–6 turns from the active cast without changing ordinary skills', async () => {
  const programmeEvidence = {
    mode: 'local-programme-evidence',
    tracks: { current: { title: 'Track' }, previous: null, next: null },
    queue: { depth: 0, nextOrigin: null },
    picker: null,
    episode: {
      show: { id: 'show', name: 'Программа', topic: 'Вопрос' },
      featureTopic: 'Блок',
      angle: 'Угол',
      preparationSubject: null,
      editorial: null,
      brief: {
        topic: 'Вопрос',
        mainQuestion: 'Что подтверждает карточка?',
        facts: ['Проверенный предмет'],
      },
    },
  } as never;
  const object = {
    reason: 'Локальный контекст достаточен.',
    air: true,
    lines: [
      { speaker: host.id, turnKind: 'fact', intent: 'reaction', replyTo: null, evidenceRef: 'webAnswer', text: 'Источник называет запись.' },
      { speaker: guests[0].id, turnKind: 'impression', intent: 'question', replyTo: 1, text: 'Меня зацепило в этом вопросе: что можно проверить дальше?' },
      { speaker: host.id, turnKind: 'fact', intent: 'answer', replyTo: 2, evidenceRef: 'webAnswer', text: 'На этот вопрос отвечает карточка: 2001 год.' },
      { speaker: guests[1].id, turnKind: 'impression', intent: 'callback', replyTo: 3, text: 'Для меня именно здесь спор возвращается к выпуску.' },
    ],
  };
  let objectArgs: any = null;
  const result = await runCohostedCapability({
    capability: {
      kind: 'pervy-signal-notes', requiresData: false, config: { requiresData: 'false' },
      toolFn: async () => ({ found: true, webAnswer: 'Проверенная запись.', webSources: [{ title: 'Источник' }] }),
    },
    host, guests, context: {}, situation: 'Programme feature.', segmentState: {},
    forced: true, programmeEvidence,
    runAgent: async () => { throw new Error('source rubric uses the direct path'); },
    runObject: async (args) => {
      objectArgs = args;
      return object;
    },
  });
  assert.equal(result.aired, true);
  assert.equal(result.lines?.length, 4);
  assert.ok(result.lines?.some(line => line.persona.id === guests[1].id));
  assert.doesNotMatch(String(objectArgs.prompt), /tracks\.previous/);
  assert.equal(objectArgs.schema.safeParse({
    ...object,
    lines: object.lines.map((line, index) => index === 0
      ? { ...line, evidenceRef: 'tracks.previous.title' }
      : line),
  }).success, false, 'a missing track cannot become an evidence reference');
});

test('invalid programme dialogue is rewritten once, then stands down rather than airing fallback text', async () => {
  const programmeEvidence = {
    mode: 'local-programme-evidence',
    tracks: { current: { title: 'Track' }, previous: null, next: null },
    queue: { depth: 0, nextOrigin: null },
    picker: null,
    episode: {
      show: { id: 'show', name: 'Программа', topic: 'Музыка и память' },
      featureTopic: 'Форма записи',
      angle: 'Контраст деталей',
      preparationSubject: null,
      editorial: null,
      brief: {
        topic: 'Музыка и память',
        mainQuestion: 'Как конкретная деталь меняет память о записи?',
        facts: ['Программа заранее называет тему выпуска.'],
      },
    },
  } as never;
  const capability = {
    kind: 'pervy-signal-notes', requiresData: false, config: { requiresData: 'false' },
    toolFn: async () => ({ found: true, webAnswer: 'Проверенная запись.', webSources: [{ title: 'Источник' }] }),
  };
  const valid = {
    reason: 'Контекст достаточен.',
    air: true,
    lines: [
      { speaker: host.id, turnKind: 'fact', intent: 'reaction', replyTo: null, evidenceRef: 'webAnswer', text: 'Источник называет запись 2001 года.' },
      { speaker: guests[0].id, turnKind: 'impression', intent: 'reaction', replyTo: 1, text: 'Сухой тембр неожиданно приближает её к слушателю.' },
      { speaker: host.id, turnKind: 'fact', intent: 'challenge', replyTo: 2, evidenceRef: 'webAnswer', text: 'В данных эта версия связана с тем же периодом.' },
      { speaker: guests[1].id, turnKind: 'impression', intent: 'callback', replyTo: 3, text: 'Возвращаемся к этому контрасту уже без общих слов.' },
    ],
  };
  const invalid = {
    ...valid,
    lines: valid.lines.map((line, index) => index === 0
      ? { ...line, text: 'Первый факт. Второе предложение. Третье делает реплику слишком длинной.' }
      : line),
  };
  let calls = 0;
  const rewritten = await runCohostedCapability({
    capability, host, guests, context: {}, situation: 'Programme feature.', segmentState: {},
    forced: true, programmeEvidence, recap: 'Вступление: музыка и память.',
    runAgent: async () => { throw new Error('source rubric uses the direct path'); },
    runObject: async () => (++calls === 1 ? invalid : valid),
  });
  assert.equal(calls, 2);
  assert.equal(rewritten.aired, true);
  assert.deepEqual(rewritten.lines?.map(line => line.text), valid.lines.map(line => line.text));

  calls = 0;
  const refused = await runCohostedCapability({
    capability, host, guests, context: {}, situation: 'Programme feature.', segmentState: {},
    forced: true, programmeEvidence, recap: 'Вступление: музыка и память.',
    runAgent: async () => { throw new Error('source rubric uses the direct path'); },
    runObject: async () => { calls += 1; return invalid; },
  });
  assert.equal(calls, 2);
  assert.equal(refused.aired, false);
  assert.equal(refused.lines, null);
  assert.match(String(refused.reason), /spoken bounds|after one rewrite/i);
});

test('the Jimmy/Marta programme golden survives sanitization and still fails closed', async () => {
  const jimmy = { id: 'p_jimmy', name: 'Джимми', soul: 'точный ведущий, держит музыкальную нить', language: 'Russian', tts: { engine: 'piper' } };
  const marta = { id: 'p_marta', name: 'Марта', soul: 'внимательный слушатель, спорит конкретикой', language: 'Russian', tts: { engine: 'openai' } };
  const programmeEvidence = {
    mode: 'local-programme-evidence',
    tracks: { current: { title: 'Ночь' }, previous: null, next: null },
    queue: { depth: 0, nextOrigin: null },
    picker: null,
    episode: {
      show: { id: 'show', name: 'Программа', topic: 'Музыка и редактура' },
      featureTopic: 'Форма записи',
      angle: 'Пауза перед припевом',
      preparationSubject: null,
      editorial: null,
      brief: {
        topic: 'Музыка и редактура',
        mainQuestion: 'Как монтаж меняет впечатление от записи?',
        facts: ['Проверенная карточка называет версию.'],
      },
    },
  } as never;
  const capability = {
    kind: 'pervy-signal-notes',
    requiresData: false,
    config: { requiresData: 'false' },
    toolFn: async () => ({
      found: true,
      webAnswer: 'Карточка называет версию 2001 года и её укороченный вход припева.',
      webSources: [{ title: 'Проверенный источник' }],
    }),
  };
  const golden = {
    reason: 'Есть проверенные сведения о версии.',
    air: true,
    lines: [
      { speaker: jimmy.id, turnKind: 'fact', intent: 'reaction', replyTo: null, evidenceRef: 'webAnswer', text: 'Джимми: Карточка называет версию 2001 года.' },
      { speaker: marta.id, turnKind: 'impression', intent: 'reaction', replyTo: 1, text: 'Марта: Сухая пауза держит этот вход перед припевом.' },
      { speaker: jimmy.id, turnKind: 'transition', intent: 'question', replyTo: 2, text: 'Джимми: Что подтверждает запись об этой детали?' },
      { speaker: marta.id, turnKind: 'fact', intent: 'answer', replyTo: 3, evidenceRef: 'webAnswer', text: 'Марта: Источник отмечает укороченный вход второго куплета.' },
      { speaker: jimmy.id, turnKind: 'transition', intent: 'callback', replyTo: 4, text: 'Джимми: Тогда возвращаемся к короткой выдержке без лишних объяснений.' },
    ],
  };
  const aired = await runCohostedCapability({
    capability, host: jimmy, guests: [marta], context: {}, situation: 'Программа сейчас.',
    segmentState: {}, forced: true, programmeEvidence,
    runAgent: async () => { throw new Error('source rubric uses the direct path'); },
    runObject: async () => golden,
  });
  assert.equal(aired.aired, true);
  assert.deepEqual(aired.lines?.map(line => line.persona.id), [jimmy.id, marta.id, jimmy.id, marta.id, jimmy.id]);
  assert.ok(aired.lines?.every(line => !/^(?:Джимми|Марта):/u.test(line.text)));
  assert.equal(aired.lines?.every(line =>
    line.text.length <= MIDSHOW_MAX_TURN_CHARS
    && countSpokenSentences(line.text) <= MIDSHOW_MAX_TURN_SENTENCES
  ), true);

  const sanitizedStandIn = {
    ...golden,
    lines: golden.lines.map((line, index) => index === 1
      ? { ...line, text: 'Марта: placeholder' }
      : line),
  };
  const refusedAfterSanitization = await runCohostedCapability({
    capability, host: jimmy, guests: [marta], context: {}, situation: 'Программа сейчас.',
    segmentState: {}, forced: true, programmeEvidence,
    runAgent: async () => { throw new Error('source rubric uses the direct path'); },
    runObject: async () => sanitizedStandIn,
  });
  assert.equal(refusedAfterSanitization.aired, false);
  assert.equal(refusedAfterSanitization.lines, null);
  assert.equal(refusedAfterSanitization.standIn, true);
  assert.match(String(refusedAfterSanitization.reason), /speech guards/i);

  let modelCalls = 0;
  const unavailable = await runCohostedCapability({
    capability: {
      ...capability,
      toolFn: async () => ({ found: false, webAnswer: null, webSources: [] }),
    },
    host: jimmy, guests: [marta], context: {}, situation: 'Программа сейчас.',
    segmentState: {}, forced: true, programmeEvidence,
    runAgent: async () => { throw new Error('source rubric uses the direct path'); },
    runObject: async () => { modelCalls += 1; throw new Error('missing evidence must not reach the writer'); },
  });
  assert.equal(unavailable.aired, false);
  assert.equal(unavailable.outcome, 'no_data');
  assert.equal(modelCalls, 0);
});

test('a successful run maps immutable speaker ids back to the full persona objects', async () => {
  const result = await runCohostedCapability({
    capability: { kind: 'case-discussion', desc: 'Discuss one case.' },
    host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
    runAgent: async () => ({ object: full, steps: 0, toolCalls: [] }),
  });
  assert.equal(result.aired, true);
  assert.deepEqual(result.lines?.map((line: any) => line.persona), cast);
  assert.deepEqual(result.lines?.map((line: any) => line.text), full.lines.map(line => line.text));
});

test('a grounded skill must observe usable data before it may return dialogue', async () => {
  const capability = {
    kind: 'case-discussion', desc: 'Discuss one case.', toolName: 'skill_case_discussion',
    toolDesc: 'Search for one historical case.', toolInputs: { query: 'case to find' },
    toolFn: async () => ({ available: true, title: 'The case' }), config: {},
  };
  const result = await runCohostedCapability({
    capability, host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
    runAgent: async (args: any) => {
      await args.tools.skill_case_discussion.execute({ query: 'historical murder case' });
      return { object: full, steps: 1, toolCalls: [] };
    },
  });
  assert.equal(result.aired, true);
});

test('unavailable or failed grounded data stands down before any dialogue can air', async () => {
  for (const returned of [{ available: false }, { error: 'search offline' }]) {
    const capability = {
      kind: 'case-discussion', desc: 'Discuss one case.', toolName: 'skill_case_discussion',
      toolDesc: 'Search for one historical case.', toolFn: async () => returned, config: {},
    };
    const result = await runCohostedCapability({
      capability, host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
      runAgent: async (args: any) => {
        await args.tools.skill_case_discussion.execute({});
        return { object: full, steps: 1, toolCalls: [] };
      },
    });
    assert.equal(result.aired, false);
    assert.equal(result.lines, null);
    assert.ok(result.reason);
  }
});

test('the agent leg pins maxSteps at 2, never djAgent’s default of 8', async () => {
  // directorAgent's own cap documents the failure this reinstates: a taller
  // budget grows an "I already declined" trail on providers that don't comply
  // on the first forced attempt, and burned the FULL agentTimeoutMs before
  // recovery got a turn (#555).
  let seen: any = null;
  await runCohostedCapability({
    capability: { kind: 'case-discussion', desc: 'Discuss one case.' },
    host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
    runAgent: async (args: any) => { seen = args; return { object: full, steps: 1, toolCalls: [] }; },
  });
  assert.equal(seen.maxSteps, 2);
});

test('pool mode fetches in code and makes ONE structured call — never a tool loop', async () => {
  // llm.pickerAgent off means the operator's model isn't trusted with tool
  // loops. Running one anyway left a grounded co-hosted skill unable to ever
  // clear its grounding check (the tool is reachable only by a model tool
  // call), so it stood down every tick after a full wasted agent run.
  const settings = await import('../src/settings.js');
  await settings.load();
  await settings.update({ llm: { pickerAgent: false, segmentRuntime: 'direct' } });
  try {
    let toolCalls = 0;
    const capability = {
      kind: 'case-discussion', desc: 'Discuss one case.', toolName: 'skill_case_discussion',
      toolDesc: 'Search for one historical case.', config: {},
      toolFn: async () => { toolCalls += 1; return { available: true, headline: 'The Bakersfield file' }; },
    };
    let objectArgs: any = null;
    const result = await runCohostedCapability({
      capability, host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
      runAgent: async () => { throw new Error('pool mode must not run the skill tool loop'); },
      runObject: async (args: any) => { objectArgs = args; return full; },
    });
    assert.equal(result.aired, true);
    assert.equal(toolCalls, 1, 'the tool is called in code, exactly once');
    assert.equal(objectArgs.tools, undefined, 'the single structured call is offered no tools');
    assert.match(String(objectArgs.prompt), /Bakersfield/, 'the fetched source data is inlined into the prompt');
    assert.ok(objectArgs.signal, 'the unbounded djObject call carries a deadline signal');
  } finally {
    await settings.update({ llm: { pickerAgent: true, segmentRuntime: 'agentic' } });
  }
});

test('pool mode stands a grounded discussion down BEFORE any model call', async () => {
  const settings = await import('../src/settings.js');
  await settings.update({ llm: { pickerAgent: false, segmentRuntime: 'direct' } });
  try {
    for (const returned of [{ available: false }, { error: 'search offline' }]) {
      const capability = {
        kind: 'case-discussion', desc: 'Discuss one case.', toolName: 'skill_case_discussion',
        toolDesc: 'Search for one historical case.', config: {},
        toolFn: async () => returned,
      };
      const result = await runCohostedCapability({
        capability, host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
        runAgent: async () => { throw new Error('no tool loop in pool mode'); },
        runObject: async () => { throw new Error('a model must not be asked to write from unusable data'); },
      });
      assert.equal(result.aired, false);
      assert.equal(result.lines, null);
      assert.ok(result.reason);
    }
  } finally {
    await settings.update({ llm: { pickerAgent: true, segmentRuntime: 'agentic' } });
  }
});

test('show rubric stands down before either model path when its source is empty', async () => {
  const capability = {
    kind: 'pervy-signal-notes', requiresData: false, config: { requiresData: 'false' },
    toolFn: async () => ({ found: false, clubMeta: { year: 2000 }, webAnswer: null, webSources: [] }),
  };
  const result = await runCohostedCapability({
    capability, host, guests, context: {}, situation: 'Now.', segmentState: {}, forced: true,
    runAgent: async () => { throw new Error('must not generate without evidence'); },
    runObject: async () => { throw new Error('must not generate without evidence'); },
  });
  assert.equal(result.aired, false);
  assert.equal(result.lines, null);
});

test('all Russian pinned show rubrics still stand down on missing web evidence', async () => {
  const ruHost = { id: 'p_ru_host', name: 'Ведущий', language: 'Russian', tts: { engine: 'piper' } };
  const ruGuest = { id: 'p_ru_guest', name: 'Гость', language: 'Russian', tts: { engine: 'piper' } };
  const evidence = {
    mode: 'local-programme-evidence',
    tracks: {
      current: { id: 'track', title: 'Ночь', artist: 'Группа', album: null, year: 2001, bpm: null, musicalKey: null },
      previous: null,
      next: null,
    },
    queue: { depth: 0, nextOrigin: null },
    picker: { rationale: 'перемена тембра после мягкой концовки', trackId: 'track', title: 'Ночь', artist: 'Группа' },
    episode: {
      show: { id: 'show', name: 'Программа', topic: 'Музыка и память' },
      featureTopic: 'Музыкальный контекст',
      angle: null,
      preparationSubject: null,
      editorial: null,
    },
  } as never;
  for (const kind of ['pervy-signal-notes', 'blyuz-stoyka-vinyl', 'bez-granits-dossier',
    'jimmy-club-session', 'podval-underground-dig', 'posledniy-seans-archive']) {
    const result = await runCohostedCapability({
      capability: {
        kind, requiresData: false, config: { requiresData: 'false' },
        toolFn: async () => ({ found: false, clubMeta: { year: 2001 }, webAnswer: null, webSources: [] }),
      },
      host: ruHost, guests: [ruGuest], context: {}, situation: 'Программа сейчас.', segmentState: {},
      forced: true, programmeEvidence: evidence,
      runAgent: async () => { throw new Error('show rubrics must not use the tool-loop path'); },
      runObject: async () => { throw new Error('missing source evidence must never reach the model'); },
    });
    assert.equal(result.aired, false, kind);
    assert.equal(result.evidence, 'none');
    assert.equal(result.outcome, 'no_data');
  }
});

test('a forced prompt-only discussion cannot decline or omit dialogue', async () => {
  await assert.rejects(
    runCohostedCapability({
      capability: { kind: 'case-discussion', desc: 'Discuss one case.' },
      host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
      runAgent: async () => ({ object: { reason: 'No.', air: false, lines: [] }, steps: 0, toolCalls: [] }),
    }),
    /produced no co-hosted discussion|declined/i,
  );
});


test('a solo show stands a forced co-hosted skill down — reported, not thrown', async () => {
  // The #1412 shape: a forced skill with nothing to say answers
  // `{aired: false, reason}` and POST /dj/skill returns 200 with the reason.
  // A solo hour is a normal, transient state, so it belongs in that shape
  // rather than in the 500 + red-booth-log path reserved for a misconfigured
  // skill (a missing API key, which cap.ready() still throws for).
  const { writeSkillFile } = await import('../src/skills/scaffold.js');
  const { loadSkills } = await import('../src/skills/loader.js');
  const { runCapability } = await import('../src/skills/_agent.js');
  const { queue } = await import('../src/broadcast/queue.js');
  await writeSkillFile({ kind: 'solo-refusal', brief: 'Discuss one case.', cohosts: true });
  await loadSkills();

  queue.djLog = [];
  const run = await runCapability('solo-refusal', {});
  assert.equal(run.aired, false, 'no model or TTS work happened');
  assert.equal(run.text, null);
  assert.match(String(run.reason), /requires a co-hosted show/);
  assert.ok(
    queue.djLog.some((e: any) => e.kind === 'scheduler' && /stood down — requires a co-hosted show/.test(e.message)),
    'the stand-down is in the booth log, not as an error',
  );
  assert.ok(
    !queue.djLog.some((e: any) => e.kind === 'error'),
    'a solo hour is not an error condition',
  );
});

const answering = (lines: { speaker: string; text: string }[]) => ({
  capability: { kind: 'case-discussion', desc: 'Discuss one case.' },
  host, guests, context: {}, situation: 'The current moment.', segmentState: {}, forced: true,
  runAgent: async () => ({ object: { reason: 'Tests.', air: true, lines }, steps: 0, toolCalls: [] }),
});

test('a discussion of nothing but stand-ins is a stand-down, even when forced', async () => {
  // A speaker label is what a model adds most readily, so it comes off first.
  const result = await runCohostedCapability(answering([
    { speaker: 'p_host', text: 'placeholder' },
    { speaker: 'p_ada', text: 'Ada: TBD' },
    { speaker: 'p_sol', text: '[Insert reply here]' },
  ]));
  assert.equal(result.aired, false);
  assert.equal(result.lines, null);
  assert.match(String(result.reason), /stand-in/);
});

test('a stand-in among real lines is left out of what the run reports', async () => {
  const result = await runCohostedCapability(answering([
    full.lines[0],
    { speaker: 'p_ada', text: 'placeholder' },
    full.lines[2],
  ]));
  assert.equal(result.aired, true);
  assert.deepEqual(result.lines?.map((line) => line.persona.id), ['p_host', 'p_sol']);
});

test('the programme producer is only offered a co-hosted kind when the episode has guests', async () => {
  // The producer plans an hour around the kinds it is shown. Offering a
  // co-hosted skill to a solo episode plans a feature the beat can only fall
  // back out of, and the fallback is straight talk with no data behind it.
  const settings = await import('../src/settings.js');
  const { writeSkillFile } = await import('../src/skills/scaffold.js');
  const { loadSkills } = await import('../src/skills/loader.js');
  const { featureKindMenu } = await import('../src/broadcast/programme.js');
  await writeSkillFile({ kind: 'menu-cohosted', brief: 'Discuss one case.', cohosts: true });
  await writeSkillFile({ kind: 'menu-solo', brief: 'Talk about one thing.' });
  await loadSkills();
  await settings.update({ skills: { enabled: { 'menu-cohosted': true, 'menu-solo': true } } });

  const kinds = (hasCohosts: boolean) => featureKindMenu(null, hasCohosts).map(c => c.kind);
  assert.ok(kinds(true).includes('menu-cohosted'), 'a guest episode may plan the co-hosted feature');
  assert.ok(!kinds(false).includes('menu-cohosted'), 'a solo episode is never offered it');
  assert.ok(kinds(false).includes('menu-solo'), 'ordinary skills stay on the solo menu');
});
