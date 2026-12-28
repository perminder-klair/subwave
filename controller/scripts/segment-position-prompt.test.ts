// A skill segment is worded for where it lands on the track on air (#2756).
//
// The report: on a default station the segment row fired at 6:35:00, 32s
// before the end of "Hey Boy Hey Girl", and the now-playing dig aired at
// 6:35:13: "And now, from the chemical fog of '99, The Chemical Brothers' Hey
// Boy Hey Girl". The writer had been told the line was a "between-track"
// segment and that the track was "On air now", whichever placement it had.
//
// What is pinned, through the real director and forced-run paths with only the
// model calls and the voice path stubbed:
//   1. mid-track, the on-air line is the line as it always was, word for word;
//   2. with too little of the track left for an immediate line, an automatic
//      run of the dig stands down before anything is written (the director is
//      not offered it, a cron fire stands down), other skills are still
//      offered and told the track is ending, and an operator's Run now still
//      writes, worded for the end of the track;
//   3. under a `next-track` talk-air scope the dig is offered near the end,
//      told it airs after the track, and the held clip is stamped with that
//      track, while a held segment about no track carries no stamp;
//   4. neither director prompt calls every segment "between-track".
// Run: `npm test -- segment-position-prompt`.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';
import type { SessionContext } from '../src/broadcast/session.js';

const root = process.env.STATE_DIR ?? '';
if (!root) throw new Error('STATE_DIR is unset: run this file through `npm test -- segment-position-prompt`');

// The dig under its own kind, with a tool that reads the track on air and
// reaches no network, and a skill about no track to offer beside it.
function writeSkill(slug: string, tool: string | null) {
  const dir = join(root, 'skills', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), ['---', `name: ${slug}`, 'cooldown: 0', '---', `One line about ${slug}.`, ''].join('\n'));
  if (tool) writeFileSync(join(dir, 'tool.mjs'), tool);
}
// `requiresData = false` keeps a forced run on the stubbable forcedDirectorAgent:
// grounding is skill-abstain.test.ts's subject, not this file's.
writeSkill('now-playing-dig', [
  "export const description = 'A detail about the track on air.';",
  'export const requiresData = false;',
  'export default async (ctx, state, services) => {',
  '  const t = services.nowPlaying();',
  "  return t ? { artist: t.artist, title: t.title, answer: 'It reached number 3 in the UK.' } : { available: false };",
  '};',
  '',
].join('\n'));
writeSkill('plain-solo', null);

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { withTalkAir } = await import('../src/broadcast/talk-air.js');
const { withOperatorPress } = await import('../src/broadcast/operator-lines.js');
const { loadSkills, loadedCapabilities } = await import('../src/skills/loader.js');
const {
  agenticTick, directorAgent, directorSystem, forcedDirectorAgent, runCapability, simpleSystem,
} = await import('../src/skills/_agent.js');

const SHOW = 's_position';
const HBHG = { id: 'hbhg', title: 'Hey Boy Hey Girl', artist: 'The Chemical Brothers', duration: 291 };
const MID_LINE = 'On air now: "Hey Boy Hey Girl" by The Chemical Brothers';

function week() {
  const out: Record<number, string[]> = {};
  for (let day = 0; day < 7; day++) out[day] = Array(24).fill(SHOW);
  return out;
}
function ctx() {
  return {
    at: new Date().toISOString(),
    time: { period: 'day', vibe: 'day', mood: 'calm' },
    clock: {}, weather: null, festival: null, dominantMood: 'calm',
    activeShow: { id: SHOW, name: 'Position Show', topic: 'tests' },
  } as unknown as SessionContext;
}

// "Hey Boy Hey Girl" on air with this many seconds of it left.
function onAirWithLeft(seconds: number) {
  (queue as any).current = {
    track: { ...HBHG },
    startedAt: new Date(Date.now() - (HBHG.duration - seconds) * 1000).toISOString(),
    source: 'dj',
  };
  const left = queue.remainingSecOnAir();
  assert.ok(left != null && Math.abs(left - seconds) < 2, `the clock reads ${left}s left`);
}

interface VoicePath {
  _speak: (text: string, opts?: unknown) => Promise<string>;
  _airVoice: (file: string, wav: string, text: string, gain: number, opts?: { onQueued?: (q: unknown) => void }) => Promise<unknown>;
}
const voicePath = queue as unknown as VoicePath;
const realSpeak = voicePath._speak;
const realAirVoice = voicePath._airVoice;
const realDirectorRun = directorAgent.run;
const realForcedRun = forcedDirectorAgent.run;

// What each model call was handed: the kinds offered and the user turn.
const directorRuns: { kinds: string[]; situation: string }[] = [];
const forcedRuns: string[] = [];
function stubAgents(segment: { kind: string; text: string } | null = null) {
  directorAgent.run = (async (args: any) => {
    directorRuns.push({ kinds: args.caps.map((c: any) => c.kind), situation: args.messages[0].content });
    return {
      object: segment
        ? { air: true, reason: 'worth saying', segment: { ...segment, sfx: null } }
        : { air: false, reason: 'test: stay silent', segment: { kind: '', text: '', sfx: null } },
      steps: 1, toolCalls: [], extras: undefined,
    };
  }) as typeof directorAgent.run;
  forcedDirectorAgent.run = (async (args: any) => {
    forcedRuns.push(args.messages[0].content);
    return { object: { text: 'That was the Chemical Brothers.', sfx: null }, steps: 1, toolCalls: [], extras: undefined };
  }) as typeof forcedDirectorAgent.run;
}
const lines = (situation: string) => situation.split('\n');

const template = settings.get().personas[0];
const HOST = { ...template, id: 'p_host', name: 'Host', skills: ['now-playing-dig', 'plain-solo'], frequency: 'aggressive' };

beforeEach(async () => {
  directorRuns.length = 0;
  forcedRuns.length = 0;
  let renders = 0;
  voicePath._speak = async () => `/tmp/segment-position-${++renders}.wav`;
  voicePath._airVoice = async (_file, _wav, _text, _gain, opts) => {
    const id = `voice-${renders}`;
    opts?.onQueued?.({ voiceId: id, clipMs: 1_000, estimatedAirInMs: 0 });
    return { voiceId: id, clipMs: 1_000, aired: Promise.resolve(null) };
  };
  queue.upcoming = [];
  queue.history = [];
  queue.djLog = [];
  (queue as any)._pendingVoice = null;
  await settings.load();
  await settings.update({
    personas: [HOST], activePersonaId: HOST.id,
    shows: [{ id: SHOW, name: 'Position Show', topic: 'tests', personaId: HOST.id, guestPersonaIds: [] }],
    schedule: week(), scheduleOverride: null,
    skills: { enabled: { 'now-playing-dig': true, 'plain-solo': true } },
    sfx: { enabled: false },
  } as never);
  session.start(ctx());
  await loadSkills();
});

after(async () => {
  directorAgent.run = realDirectorRun;
  forcedDirectorAgent.run = realForcedRun;
  voicePath._speak = realSpeak;
  voicePath._airVoice = realAirVoice;
  (queue as any)._pendingVoice = null;
  await removeTempDir(root);
});

test('mid-track: the dig is offered, and the on-air line is the line as it always was', async () => {
  stubAgents();
  onAirWithLeft(200);
  await agenticTick(ctx());
  assert.equal(directorRuns.length, 1);
  assert.deepEqual(directorRuns[0].kinds.sort(), ['now-playing-dig', 'plain-solo']);
  assert.ok(lines(directorRuns[0].situation).includes(MID_LINE), directorRuns[0].situation);
});

test('too little left for an immediate line: the director is not offered the dig, and says why', async () => {
  stubAgents();
  onAirWithLeft(32);
  await agenticTick(ctx());
  assert.equal(directorRuns.length, 1, 'the other skill is still on offer');
  assert.deepEqual(directorRuns[0].kinds, ['plain-solo']);
  assert.ok(
    queue.djLog.some(e => /^\[segment\] now-playing-dig not offered — only 3[12]s of "Hey Boy Hey Girl" left, too little to write, render and air a line about it$/.test(e.message)),
    queue.djLog.map(e => e.message).join('\n'),
  );
  const situation = directorRuns[0].situation;
  assert.ok(!lines(situation).includes(MID_LINE));
  assert.match(situation, /^On air now, and ending as this airs: "Hey Boy Hey Girl" by The Chemical Brothers \(.*never as starting, playing next or coming up\)$/m);
});

test('the same moment stands down an automatic forced run (a cron fire) before anything is written', async () => {
  stubAgents();
  onAirWithLeft(32);
  const run = await runCapability('now-playing-dig', ctx(), { automaticHostSpeech: true });
  assert.equal(run.aired, false);
  assert.match(run.reason ?? '', /too little to write, render and air a line about it/);
  assert.equal(forcedRuns.length, 0, 'no model call');
});

test('an operator Run now is exempt and still writes, worded for the end of the track', async () => {
  stubAgents();
  onAirWithLeft(32);
  const run = await withOperatorPress({ action: 'skill' }, () => runCapability('now-playing-dig', ctx()));
  assert.equal(run.queued, true);
  assert.equal(forcedRuns.length, 1);
  assert.match(forcedRuns[0], /^On air now, and ending as this airs: "Hey Boy Hey Girl" by The Chemical Brothers/m);
});

test('a held segment about no track carries no stamp', async () => {
  stubAgents();
  onAirWithLeft(32);
  await withTalkAir('next-track', () => runCapability('plain-solo', ctx(), { automaticHostSpeech: true }));
  const held = (queue as any)._pendingVoice;
  assert.equal(held?.kind, 'plain-solo', 'held for the next track boundary');
  assert.equal(held.about, null);
});

test('between tracks: the dig is offered near the end, told it airs after, and held stamped with its track', async () => {
  stubAgents({ kind: 'now-playing-dig', text: 'That was the Chemical Brothers, number 3 in the UK.' });
  onAirWithLeft(32);
  await withTalkAir('next-track', () => agenticTick(ctx()));
  assert.equal(directorRuns.length, 1);
  assert.deepEqual(directorRuns[0].kinds.sort(), ['now-playing-dig', 'plain-solo'], 'judged at its change instead');
  assert.match(directorRuns[0].situation, /^On air now, and over by the time this airs: "Hey Boy Hey Girl" by The Chemical Brothers \(.*a back-announce.*\)$/m);
  const held = (queue as any)._pendingVoice;
  assert.equal(held?.kind, 'now-playing-dig');
  assert.deepEqual(held.about, { id: 'hbhg', title: 'Hey Boy Hey Girl', artist: 'The Chemical Brothers' });
});

test('neither director prompt calls every segment "between-track"', () => {
  const caps = loadedCapabilities();
  assert.ok(!directorSystem(HOST, caps, 'normal', []).includes('between-track'));
  for (const cap of caps) assert.ok(!simpleSystem(HOST, cap, 'normal', []).includes('between-track'), cap.kind);
});
