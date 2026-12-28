import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-russian-programme-plan-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const programme = await import('../src/broadcast/programme.js');
const { getFullContext } = await import('../src/context.js');
const { PROGRAMME_FORMAT_KINDS } = await import('../src/broadcast/programme-format.js');

const template = settings.get().personas[0];
const host = {
  ...template,
  id: 'p_russian_programme',
  name: 'Анна',
  language: 'Russian',
  frequency: 'aggressive',
  skills: [...PROGRAMME_FORMAT_KINDS],
};
const basePersonas = settings.get().personas;

try {
  await settings.load();
  for (const [index, kind] of PROGRAMME_FORMAT_KINDS.entries()) {
    const now = new Date();
    const showId = `s_author_${index}`;
    await settings.update({
      timezone: 'UTC',
      personas: [...basePersonas, host],
      activePersonaId: host.id,
      shows: [...settings.get().shows.filter(show => show.id !== showId), {
        id: showId,
        name: kind,
        topic: 'Проверенная рамка выпуска',
        personaId: host.id,
        programme: true,
        segmentSkill: kind,
      }],
      scheduleOverride: { showId, startedAt: now.getTime(), expiresAt: now.getTime() + 3_600_000 },
      skills: { enabled: { [kind]: true } },
      tts: { enabled: true },
      sfx: { enabled: false },
      llm: {
        provider: 'openai-compatible',
        compatibleMode: 'local',
        baseUrl: 'http://programme-plan.invalid/v1',
        model: 'fixture',
        fallback: { enabled: false },
        dailyTokenCap: 0,
        pauseWhenEmpty: false,
        segmentRuntime: 'direct',
      },
    } as never);

    const ctx = await getFullContext(now);
    session.start(ctx);
    let calls = 0;
    await programme.ensurePlan(ctx, now, {
      generateProgrammePlan: async (args) => {
        calls++;
        assert.equal(args.pinnedKind, kind);
        assert.equal(args.host.language, 'Russian');
        return {
          angle: 'Проверенный ракурс выпуска',
          introNote: 'Обещаем вопрос',
          features: [{ topic: 'Первый смысловой блок', kind }],
          outroNote: 'Возвращаемся к вопросу',
          episodeBrief: {
            topic: 'Проверенная рамка выпуска',
            mainQuestion: 'Что меняется, если слушать через этот вопрос?',
            blocks: ['наблюдение', 'контраст', 'возврат'],
            uncertainties: ['Часть контекста не подтверждена.'],
            openingHook: 'Начнём с вопроса.',
            closingCallback: 'Вернёмся к исходному вопросу.',
          },
        };
      },
    });

    assert.equal(calls, 1, `${kind} still buys a producer plan`);
    assert.equal(session.getProgramme()?.status, 'ok');
    assert.ok(session.getProgramme()?.plan, `${kind} no longer writes plan:null`);
    assert.equal(session.getProgramme()?.episodeBrief?.formatKind, kind);
    assert.equal(session.getProgramme()?.episodeBrief?.blocks.length, 3);
    assert.equal(session.getProgramme()?.episodeBrief?.mainQuestion, 'Что меняется, если слушать через этот вопрос?');
  }
  console.log('programme-russian-plan: OK');
} finally {
  await removeTempDir(root);
}
