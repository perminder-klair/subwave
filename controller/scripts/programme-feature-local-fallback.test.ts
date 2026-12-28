// Programme source-rubrics may use a bounded station-local packet only for the
// programme feature. Delivery acceptance claims the beat; model/data/placement
// refusal leaves it pending. The post-air queue path owns the aired/duration event.

import assert from 'node:assert/strict';
import test, { after, beforeEach, type TestContext } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-programme-local-feature-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const programme = await import('../src/broadcast/programme.js');
const { queue } = await import('../src/broadcast/queue.js');
const registry = await import('../src/skills/registry.js');
const { getFullContext } = await import('../src/context.js');
const { primaryLeg } = await import('../src/llm/internal/provider/legs.js');

const kinds = [
  'pervy-signal-notes',
  'blyuz-stoyka-vinyl',
  'bez-granits-dossier',
  'jimmy-club-session',
  'podval-underground-dig',
  'posledniy-seans-archive',
];
const template = settings.get().personas[0];
const showId = 's_local_feature';
let activeKind = kinds[0];
const host = {
  ...template, id: 'p_ru_feature', name: 'Анна', language: 'Russian',
  frequency: 'aggressive', skills: kinds,
};

function currentSchedule() {
  const now = new Date();
  const schedule = Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, Array(24).fill(null)]));
  schedule[now.getUTCDay()][now.getUTCHours()] = showId;
  return schedule;
}

async function configure(kind: string) {
  activeKind = kind;
  await settings.update({
    timezone: 'UTC',
    personas: [host],
    activePersonaId: host.id,
    shows: [{
      id: showId, name: 'Локальная программа', topic: 'Музыка и контекст',
      personaId: host.id, programme: true, segmentSkill: kind,
    }],
    schedule: currentSchedule(), scheduleOverride: null,
    skills: { enabled: Object.fromEntries(kinds.map(k => [k, k === kind])) },
    tts: { enabled: true }, sfx: { enabled: false },
    llm: {
      provider: 'openai-compatible', compatibleMode: 'local',
      baseUrl: 'http://programme-feature.invalid/v1', model: 'fixture',
      fallback: { enabled: false }, dailyTokenCap: 0, pauseWhenEmpty: false,
      segmentRuntime: 'direct',
    },
  } as never);
}

function capability(kind: string, toolFn: () => unknown, extra: Record<string, unknown> = {}) {
  registry.replaceLoadedCapabilities([{
    skill: kind, kind, label: kind, desc: 'Локальная музыкальная рубрика.',
    enabled: true, seeded: false, requiresData: false,
    config: { requiresData: 'false' }, toolFn, ...extra,
  }] as never);
}

function queueTrack(id: string) {
  return {
    qid: id,
    aiPicked: true,
    track: { id, title: `Трек ${id}`, artist: 'Группа Тест', album: 'Альбом', year: 2001 },
  } as never;
}

function stubModel(t: TestContext, object: Record<string, unknown>, onPrompt?: (prompt: string) => void) {
  const leg = primaryLeg();
  let calls = 0;
  for (const model of new Set([leg.model, leg.noThinkModel])) {
    t.mock.method(model as never, 'doGenerate', (async (options: any) => {
      calls++;
      onPrompt?.(JSON.stringify(options.prompt || options.messages || []));
      return {
        content: [{ type: 'text', text: JSON.stringify(object) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      };
    }) as never);
  }
  return () => calls;
}

async function startEpisode() {
  const ctx = await getFullContext(new Date());
  session.start(ctx);
  session.attachProgramme({
    status: 'ok',
    plan: {
      angle: 'Музыкальная смена тембра',
      introNote: 'open',
      outroNote: 'close',
      features: [{ topic: 'Контекст местной записи', kind: activeKind }],
    },
    beats: {},
    introAiredAt: ctx.at,
  } as never);
  return ctx;
}

function localQueue() {
  queue.current = queueTrack('current');
  queue.history = [queueTrack('previous') as never];
  queue.upcoming = [queueTrack('next') as never];
}

function acceptedSpeech(t: TestContext) {
  t.mock.method(queue, 'announce', async () => ({
    accepted: true, deferred: false, completed: Promise.resolve(true),
  }));
}

beforeEach(async () => {
  queue.djLog = [];
  queue.current = null;
  queue.history = [];
  queue.upcoming = [];
});

after(() => removeTempDir(root));

for (const kind of kinds) {
  test(`${kind} uses local programme evidence when web is absent`, async t => {
    await configure(kind);
    capability(kind, () => ({
      found: false,
      clubMeta: { year: 2001 },
      webAnswer: null,
      webSources: [],
    }));
    localQueue();
    let prompt = '';
    const calls = stubModel(t, {
      reason: 'Локальный контекст достаточен.',
      air: true,
      text: 'Этот трек продолжает смену тембра, которую уже слышно в очереди.',
      sfx: null,
    }, value => { prompt = value; });
    acceptedSpeech(t);
    const ctx = await startEpisode();
    session.appendTurn({
      role: 'dj', kind: 'pick',
      text: 'Переход выбран ради более сухого тембра.',
      meta: { trackId: 'current', title: 'Трек current', artist: 'Группа Тест' },
    });

    await programme.featureTick(queue, ctx);

    assert.ok(calls() > 0);
    assert.match(prompt, /local-programme-evidence/);
    assert.match(prompt, /clubMeta/);
    assert.match(prompt, /Трек current/);
    assert.match(prompt, /более сухого тембра/);
    assert.equal(session.getProgramme()?.beats?.['feature:0'], true);
    const queued = queue.djLog.find(entry => entry.meta?.reason === 'queued');
    assert.equal(queued?.meta?.evidence, 'local');
  });
}

test('a source failure can recover from queue evidence and is still observable', async t => {
  const kind = kinds[0];
  await configure(kind);
  capability(kind, () => { throw new Error('search provider offline'); });
  localQueue();
  stubModel(t, {
    reason: 'Только локальные факты.', air: true,
    text: 'По очереди слышно, как следующий шаг меняет тембр.', sfx: null,
  });
  acceptedSpeech(t);
  const ctx = await startEpisode();

  await programme.featureTick(queue, ctx);

  assert.equal(session.getProgramme()?.beats?.['feature:0'], true);
  assert.ok(queue.djLog.some(entry => entry.meta?.reason === 'source_failure' && entry.meta?.recovered === true));
  assert.ok(queue.djLog.some(entry => entry.meta?.reason === 'queued' && entry.meta?.evidence === 'local'));
});

test('a not-ready web source recovers locally without calling its tool', async t => {
  const kind = kinds[0];
  await configure(kind);
  let toolCalls = 0;
  capability(kind, () => {
    toolCalls++;
    return { found: false };
  }, { ready: () => false, requiresKey: 'SEARCH_API_KEY' });
  localQueue();
  stubModel(t, { reason: 'Локальная замена ключу.', air: true, text: 'Очередь даёт проверяемый локальный контекст.', sfx: null });
  acceptedSpeech(t);
  const ctx = await startEpisode();

  await programme.featureTick(queue, ctx);

  assert.equal(toolCalls, 0);
  assert.equal(session.getProgramme()?.beats?.['feature:0'], true);
  assert.ok(queue.djLog.some(entry => entry.meta?.reason === 'source_failure' && entry.meta?.recovered === true));
});

test('no local data keeps the programme beat pending', async t => {
  const kind = kinds[0];
  await configure(kind);
  capability(kind, () => ({ found: false, webAnswer: null, webSources: [] }));
  const calls = stubModel(t, { reason: 'unreachable', air: true, text: 'No.', sfx: null });
  const ctx = await startEpisode();

  await programme.featureTick(queue, ctx);

  assert.equal(calls(), 0);
  assert.equal(session.getProgramme()?.beats?.['feature:0'], undefined);
  assert.ok(queue.djLog.some(entry => entry.meta?.reason === 'no_data'));
});

test('a model standdown keeps the programme beat pending', async t => {
  const kind = kinds[0];
  await configure(kind);
  capability(kind, () => ({ found: false, clubMeta: { year: 2001 }, webAnswer: null, webSources: [] }));
  localQueue();
  stubModel(t, { reason: 'Недостаточно материала.', air: false, text: '', sfx: null });
  const ctx = await startEpisode();

  await programme.featureTick(queue, ctx);

  assert.equal(session.getProgramme()?.beats?.['feature:0'], undefined);
  assert.ok(queue.djLog.some(entry => entry.meta?.reason === 'model_standdown'));
});

test('a queue refusal is placement_refused and does not consume the beat', async t => {
  const kind = kinds[0];
  await configure(kind);
  capability(kind, () => ({ found: false, clubMeta: { year: 2001 }, webAnswer: null, webSources: [] }));
  localQueue();
  stubModel(t, { reason: 'Текст готов.', air: true, text: 'Локальный текст.', sfx: null });
  t.mock.method(queue, 'announce', async () => ({
    accepted: false, deferred: false, completed: Promise.resolve(false),
  }));
  const ctx = await startEpisode();

  await programme.featureTick(queue, ctx);

  assert.equal(session.getProgramme()?.beats?.['feature:0'], undefined);
  assert.ok(queue.djLog.some(entry => entry.meta?.reason === 'placement_refused'));
});

test('concurrent feature ticks share an in-flight claim without persisting a false beat', async t => {
  const kind = kinds[0];
  await configure(kind);
  capability(kind, () => ({ found: false, clubMeta: { year: 2001 }, webAnswer: null, webSources: [] }));
  localQueue();
  stubModel(t, { reason: 'Готово.', air: true, text: 'Локальный текст.', sfx: null });
  let announceCalls = 0;
  let release!: (value: any) => void;
  t.mock.method(queue, 'announce', async () => {
    announceCalls++;
    return new Promise(resolve => { release = resolve; });
  });
  const ctx = await startEpisode();

  const first = programme.featureTick(queue, ctx);
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  const second = programme.featureTick(queue, ctx);
  await second;
  assert.equal(announceCalls, 1, 'a simultaneous tick does not generate/queue another line');
  assert.equal(session.getProgramme()?.beats?.['feature:0'], undefined, 'in-flight work is not a persisted beat');

  release({ accepted: true, deferred: false, completed: Promise.resolve(true) });
  await first;
  assert.equal(session.getProgramme()?.beats?.['feature:0'], true);
});

test('valid external evidence keeps the web path and beats local fallback', async t => {
  const kind = kinds[0];
  await configure(kind);
  capability(kind, () => ({
    found: true,
    webAnswer: 'A verified external fact.',
    webSources: [{ title: 'Source title', url: 'https://example.invalid/source' }],
    clubMeta: { year: 2001 },
  }));
  localQueue();
  let prompt = '';
  stubModel(t, { reason: 'External source.', air: true, text: 'A verified sourced line.', sfx: null },
    value => { prompt = value; });
  acceptedSpeech(t);
  const ctx = await startEpisode();

  await programme.featureTick(queue, ctx);

  assert.match(prompt, /verified external fact/);
  assert.doesNotMatch(prompt, /local-programme-evidence/);
  assert.equal(queue.djLog.find(entry => entry.meta?.reason === 'queued')?.meta?.evidence, 'web');
  assert.equal(session.getProgramme()?.beats?.['feature:0'], true);
});

test('the post-air programme event owns aired and speech duration', async () => {
  await configure(kinds[0]);
  queue.djLog = [];
  const completed = await queue.onSpoken({
    aired: Promise.resolve(Date.now()),
    clipMs: 4321,
    voiceId: 'programme-test',
  } as never, {
    kind: 'programme-feature',
    channel: 'say',
    text: 'Программа говорит.',
    meta: {},
    persona: null,
  } as never);

  assert.equal(completed, true);
  const event = queue.djLog.find(entry =>
    entry.kind === 'scheduler'
    && entry.meta?.reason === 'aired'
    && entry.meta?.speech_duration_ms === 4321);
  assert.ok(event);
});
