// A station ident is never shown the clock reading it is told not to say
// (#2763). Handed "Local time: 10:45 am" two lines above "never the hour and
// never the minutes", a 9B model aired "Ten minutes past ten" at 10:45. The
// ident's prompt now withholds the reading (buildContextLines clockReading:
// false, which keeps the tags) and states the ban with it, in a handoff's words
// (handoffClockClause, #2724): a model only denied the time invents one, a
// model only told not to say it says it anyway.
// Run: npm test -- ident-clock
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-ident-clock-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const contextHelpers = await import('../src/context.js');
const { stationIdPrompt } = await import('../src/llm/internal/prompts/scripts.js');

const HOST = { id: 'p_ident', name: 'Marlowe' };

// The issue's moment, 10:45 on a December morning, Pacific time. isDark is
// forced on so the tags line has something to keep.
function liveContext() {
  const at = new Date('2026-12-23T18:45:00.000Z');
  return {
    at: at.toISOString(),
    date: contextHelpers.getDateContext(at),
    clock: { ...contextHelpers.getClockContext(at), isDark: true },
    time: contextHelpers.getTimeContext(at),
    listeners: { count: 3 },
  };
}

before(async () => {
  await settings.load();
});
after(async () => {
  await removeTempDir(stateRoot);
});

test('the ident prompt has no Local time line in either locale, and keeps the part of the day and the tags', async () => {
  for (const locale of ['en-GB', 'en-US'] as const) {
    await settings.update({ timezone: 'America/Los_Angeles', locale, djSpeakClock: true } as never);
    const context = liveContext();
    assert.equal(context.clock.display, locale === 'en-US' ? '10:45 am' : '10:45', 'the fixture is the issue\'s reading');
    const prompt = stationIdPrompt({ context, persona: HOST });
    assert.doesNotMatch(prompt, /Local time:/, prompt);
    assert.doesNotMatch(prompt, /\b10:45\b/, prompt);
    assert.match(prompt, /^Vibe: after dark$/m, 'the tags stay, under their own heading');
    assert.match(prompt, /^Time of day: in the morning\b/m, 'the part of the day stays');
    assert.match(prompt, /If you mention the time, say only "in the morning": never an hour, never minutes, because no clock time was supplied\./);
  }
});

test('an ident whose context has no part of the day is told no time was supplied', async () => {
  await settings.update({ djSpeakClock: true } as never);
  const prompt = stationIdPrompt({ context: { clock: { display: '10:45 am', hhmm: '10:45' } }, persona: HOST });
  assert.doesNotMatch(prompt, /Local time:|10:45/, prompt);
  assert.match(prompt, /Do not state a clock time; none was supplied\./);
  assert.doesNotMatch(prompt, /name only the part of the day/, 'never asked to guess a part of the day it was not given');
});

test('with the clock switched off the ident has no reading and no clock rule, as before', async () => {
  await settings.update({ djSpeakClock: false } as never);
  try {
    const prompt = stationIdPrompt({ context: liveContext(), persona: HOST });
    assert.doesNotMatch(prompt, /Local time:|10:45/, prompt);
    assert.match(prompt, /^Vibe: after dark$/m);
    assert.doesNotMatch(prompt, /mention the time|clock time/, prompt);
  } finally {
    await settings.update({ djSpeakClock: true } as never);
  }
});
