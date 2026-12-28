// A skill that speaks from fetched data airs nothing when its tool gave it
// nothing, whichever runner asked (#2757). A now-playing dig whose search came
// back empty aired an invented sample credit, because the autonomous director
// had no check in code and the forced run let a tool that was never called
// through. These drive the real runners with the agent stubbed: the stub reports
// what the tool returned and then writes the line anyway, as a small model does.
//
// Run: npm test -- skill-grounding-runs

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-skill-grounding-'));
process.env.STATE_DIR = root;

const GROUNDED = ['auto-empty', 'auto-uncalled', 'auto-other', 'auto-good', 'forced-empty', 'forced-uncalled', 'forced-good'];
const FREE = ['free-writer'];
for (const slug of [...GROUNDED, ...FREE]) {
  const dir = join(root, 'skills', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${slug}\ncooldown: 60\n---\nSay something.\n`);
  const declared = FREE.includes(slug) ? 'export const requiresData = false;\n' : '';
  writeFileSync(join(dir, 'tool.mjs'), `${declared}export default async () => ({ available: false });\n`);
}

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { loadSkills } = await import('../src/skills/loader.js');
const { agenticTick, directorAgent, forcedDirectorAgent, groundedDirectorAgent, runCapability } = await import('../src/skills/_agent.js');
const { writeSilentWav } = await import('../src/audio/wav-silence.js');

type Seams = { _speak: (text: string) => Promise<string>; _airVoice: () => Promise<unknown> };
type OnData = (kind: string, data: unknown) => void;
const seams = queue as unknown as Seams;
const real = {
  speak: seams._speak, airVoice: seams._airVoice,
  director: directorAgent.run, forced: forcedDirectorAgent.run, grounded: groundedDirectorAgent.run,
};

const LINE = 'It is built on a sample from "The Great Gig in the Sky".';
const EMPTY = { available: false };
const FOUND = { answer: 'It samples "The Roof Is on Fire".', sources: [] };

const HOST = { ...settings.get().personas[0], id: 'p_host', name: 'Host', language: '', frequency: 'aggressive', djMode: false };
const ctx = () => ({
  at: new Date().toISOString(),
  time: { period: 'day', vibe: 'day', mood: 'calm' },
  clock: {}, weather: null, festival: null, dominantMood: 'calm',
}) as never;

const wav = join(root, 'test.wav');
await writeSilentWav(wav, 100);
let spoken: string[] = [];

async function station(skill: string) {
  await settings.update({
    personas: [{ ...HOST, skills: [skill] }], activePersonaId: HOST.id,
    tts: { enabled: true }, sfx: { enabled: false },
    skills: { enabled: { [skill]: true } },
    llm: {
      provider: 'openai-compatible', compatibleMode: 'local', baseUrl: 'http://grounding-model.invalid/v1',
      model: 'stub', fallback: { enabled: false }, dailyTokenCap: 0, segmentRuntime: 'agent',
    },
  } as never);
  session.start(ctx());
  await loadSkills();
}

// The director: its tools return `results`, then it writes the line regardless.
function directorWrites(kind: string, results: Array<[string, unknown]>) {
  const runs = { count: 0 };
  directorAgent.run = (async ({ onData }: { onData: OnData }) => {
    runs.count += 1;
    for (const [from, data] of results) onData(from, data);
    return { object: { air: true, reason: 'tests', segment: { kind, text: LINE, sfx: null } }, steps: 1, toolCalls: [], extras: undefined };
  }) as never;
  return runs;
}

function forcedWrites(kind: string, results: unknown[]) {
  const run = (async ({ onData }: { onData: OnData }) => {
    for (const data of results) onData(kind, data);
    return { object: { air: true, reason: 'tests', text: LINE, sfx: null }, steps: 1, toolCalls: [], extras: undefined };
  }) as never;
  forcedDirectorAgent.run = run;
  groundedDirectorAgent.run = run;
}

const booth = () => queue.djLog.map(entry => `${entry.kind}: ${entry.message}`);

beforeEach(() => {
  spoken = [];
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.current = null;
  queue.history = [];
  queue.djLog = [];
  seams._speak = async (text: string) => { spoken.push(text); return wav; };
  seams._airVoice = async () => ({ voiceId: 'v', clipMs: 1_000, aired: Promise.resolve(null) });
});

after(async () => {
  seams._speak = real.speak;
  seams._airVoice = real.airVoice;
  directorAgent.run = real.director;
  forcedDirectorAgent.run = real.forced;
  groundedDirectorAgent.run = real.grounded;
  queue.senderBusy = false;
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

for (const [skill, results, why] of [
  ['auto-empty', [['auto-empty', EMPTY]], /nothing fresh/],
  ['auto-uncalled', [], /never fetched/],
  ['auto-other', [['some-other-skill', FOUND]], /never fetched/],
] as Array<[string, Array<[string, unknown]>, RegExp]>) {
  test(`the director's line is dropped, and backs off: ${skill}`, async () => {
    await station(skill);
    const director = directorWrites(skill, results);

    await agenticTick(ctx());

    assert.deepEqual(spoken, []);
    const line = booth().find(entry => entry.includes(`[segment] ${skill} → unavailable`));
    assert.match(String(line), why);
    assert.ok(!booth().some(entry => entry.startsWith('error:')), 'a stand-down is not an error');

    await agenticTick(ctx());
    assert.equal(director.count, 1, 'the next tick does not offer the skill again');
  });
}

for (const [skill, results, why] of [
  ['forced-empty', [EMPTY], /nothing fresh/],
  ['forced-uncalled', [], /never fetched/],
] as Array<[string, unknown[], RegExp]>) {
  test(`a forced run stands down: ${skill}`, async () => {
    await station(skill);
    forcedWrites(skill, results);
    const run = await runCapability(skill, ctx());
    assert.equal(run.aired, false);
    assert.match(String(run.reason), why);
    assert.deepEqual(spoken, []);
  });
}

test('a forced run with one usable result airs, an empty retry after it included', async () => {
  await station('forced-good');
  forcedWrites('forced-good', [FOUND, EMPTY]);
  const run = await runCapability('forced-good', ctx());
  assert.equal(run.aired, true);
  assert.deepEqual(spoken, [LINE]);
});

test('a skill that writes its own material airs on a forced run without data', async () => {
  await station('free-writer');
  forcedWrites('free-writer', [EMPTY]);
  const run = await runCapability('free-writer', ctx());
  assert.equal(run.aired, true);
  assert.deepEqual(spoken, [LINE]);
});

// Last: a line that airs holds the director's floor for the ticks after it.
test('the director airs a line whose own tool found something', async () => {
  await station('auto-good');
  const director = directorWrites('auto-good', [['auto-good', FOUND]]);
  await agenticTick(ctx());
  assert.equal(director.count, 1);
  assert.deepEqual(spoken, [LINE]);
});
