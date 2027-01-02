// A co-hosted capability takes a pauseTalk show's silent break only when its
// caller opts in (#2435). runCapability's co-hosted branch used to pass
// `pauseTalkEligible: true` whatever the caller asked, so a programme feature
// beat, which passes false to keep its ducked placement, took a break on a
// co-hosted show. These drive the real programme beat and the real runner with
// the model stubbed, and read where the exchange was held.
//
// Run: npm test -- cohosted-pause-talk-eligibility

import type { SessionContext } from '../src/broadcast/session.js';
import assert from 'node:assert/strict';
import { after, beforeEach, test, type TestContext } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { weekFor } from './test-utils/fixtures.js';

const root = createTempDir(join(tmpdir(), 'subwave-cohosted-pause-talk-'));
process.env.STATE_DIR = root;

const SKILL = 'duo-feature';
mkdirSync(join(root, 'skills', SKILL), { recursive: true });
writeFileSync(join(root, 'skills', SKILL, 'SKILL.md'), `---\nname: ${SKILL}\ncooldown: 60\ncohosts: true\n---\nDiscuss the feature.\n`);

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const programme = await import('../src/broadcast/programme.js');
const { queue } = await import('../src/broadcast/queue.js');
const { withTalkAir } = await import('../src/broadcast/talk-air.js');
const { loadSkills } = await import('../src/skills/loader.js');
const { runCapability } = await import('../src/skills/_agent.js');
const { primaryLeg } = await import('../src/llm/internal/provider/legs.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');
const { getFullContext } = await import('../src/context.js');

type Seams = { _speak: (text: string) => Promise<string> };
const seams = queue as unknown as Seams;
const realSpeak = seams._speak;

const template = settings.get().personas[0];
const HOST = { ...template, id: 'p_host', name: 'Manolo X', language: '', frequency: 'aggressive', skills: [SKILL] };
const GUEST = { ...template, id: 'p_guest', name: 'Niki', language: '', frequency: 'aggressive', skills: [SKILL] };
const SHOW = 's_cohosted_pause';

// Each line renders 6s, so the two-line exchange clears a 5s bar on air.
const wav = join(root, 'line.wav');
await writeSilentWav(wav, 6_000);

await settings.update({
  timezone: 'UTC',
  personas: [HOST, GUEST], activePersonaId: HOST.id,
  shows: [{
    id: SHOW, name: 'Pause Duo', topic: 'tests', personaId: HOST.id, guestPersonaIds: [GUEST.id],
    programme: true, pauseTalk: true,
  }],
  schedule: weekFor(SHOW), scheduleOverride: null,
  pauseTalkMinSeconds: 5,
  tts: { enabled: true },
  sfx: { enabled: false },
  skills: { enabled: { [SKILL]: true } },
  llm: {
    provider: 'openai-compatible', compatibleMode: 'local', baseUrl: 'http://cohosted-pause.invalid/v1',
    model: 'stub', fallback: { enabled: false }, dailyTokenCap: 0, segmentRuntime: 'agent',
  },
} as never);
await loadSkills();

// Answers every call with a real two-line discussion.
function stubModel(t: TestContext) {
  const reply = {
    reason: 'tests', air: true,
    lines: [{ speaker: HOST.id, text: 'Tonight\'s feature opens here.' }, { speaker: GUEST.id, text: 'And here is the reply.' }],
  };
  const leg = primaryLeg();
  for (const model of new Set([leg.model, leg.noThinkModel])) {
    t.mock.method(model as never, 'doGenerate', (async (options: { tools?: { name: string }[] }) => {
      const finish = options.tools?.find(tool => tool.name === 'done' || tool.name === 'emit');
      return {
        content: finish
          ? [{ type: 'tool-call', toolCallId: 'finish', toolName: finish.name, input: JSON.stringify(reply) }]
          : [{ type: 'text', text: JSON.stringify(reply) }],
        finishReason: { unified: finish ? 'tool-calls' : 'stop', raw: 'stop' },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
        warnings: [],
      };
    }) as never);
  }
}

// Every deliverExchange opt-in, as the runner passed it.
function spyDeliveries(t: TestContext) {
  const asked: (boolean | undefined)[] = [];
  const real = queue.deliverExchange.bind(queue);
  t.mock.method(queue, 'deliverExchange', (lines: never, kind: string, opts: { pauseTalkEligible?: boolean } = {}) => {
    asked.push(opts.pauseTalkEligible);
    return real(lines, kind, opts as never);
  });
  return asked;
}

async function startEpisode(): Promise<SessionContext> {
  const ctx = await getFullContext(new Date()) as SessionContext;
  session.start(ctx);
  session.attachProgramme({
    status: 'ok',
    plan: { angle: 'Angle', introNote: 'i', outroNote: 'o', features: [{ topic: 'The feature', kind: SKILL }] },
    beats: {}, introAiredAt: ctx.at,
  } as never);
  return ctx;
}

beforeEach(() => {
  queue.senderBusy = true; // keep the test off the real drain
  queue.upcoming = [];
  queue.current = null;
  queue.djLog = [];
  queue._pendingVoice = null;
  seams._speak = async () => wav;
});

after(async () => {
  queue._pendingVoice = null;
  seams._speak = realSpeak;
  queue.senderBusy = false;
  queue.pendingForceDrain = false;
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

test('a programme beat running a co-hosted capability keeps its ducked placement on a pauseTalk show', async t => {
  stubModel(t);
  const asked = spyDeliveries(t);
  const ctx = await startEpisode();

  await withTalkAir('next-track', () => programme.runFeature(queue, ctx, { hourIndex: 0, now: new Date() }));

  assert.deepEqual(asked, [false], 'the beat\'s opt-out reaches the exchange');
  const held = queue._pendingVoice;
  assert.ok(held, 'the exchange is held for the boundary');
  assert.equal(held.exchange, true);
  assert.equal(held.clips.length, 2);
  assert.equal(held.pauseTalk, false, 'a programme beat never takes a silent break');
});

test('the same co-hosted capability run by itself takes the break', async t => {
  stubModel(t);
  const asked = spyDeliveries(t);
  await startEpisode();

  const run = await withTalkAir('next-track', async () => runCapability(SKILL, await getFullContext(new Date())));

  assert.equal(run.queued, true, String(run.reason));
  assert.deepEqual(asked, [true], 'a skill run keeps its default opt-in');
  assert.equal(queue._pendingVoice?.pauseTalk, true, 'a co-hosted skill segment takes the break');
});

// Its schedule changed between writing and air: the run stands down with a
// reason, and keeps its cooldown, because nothing went out. It used to be booked
// as aired.
test('a co-hosted skill whose exchange was withdrawn stands down instead of failing or counting as aired', async t => {
  stubModel(t);
  const ctx = await startEpisode();
  t.mock.method(queue, 'deliverExchange', async () => ({ accepted: false, reason: 'withdrawn' }));
  const run = await runCapability(SKILL, ctx);
  assert.equal(run.aired, false);
  assert.equal(run.text, null);
  assert.match(run.reason!, /changed before air/);
});
