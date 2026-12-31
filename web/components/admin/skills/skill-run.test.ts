// The one reading of POST /dj/skill's answer (skill-run.ts), shared by the
// Skills page and the Dash. The held line is the case the Dash got wrong: it
// also carries `aired: false`, and must not read as a skill with nothing to say.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skillRunToast } from './skill-run';

test('a line held for the next break says so, not that the skill was silent', () => {
  const held = { aired: false, queued: true, deferred: true, spoken: 'Rain by six.', reason: 'the forecast turned' };
  assert.deepEqual(skillRunToast('Weather', held), { tone: 'ok', message: 'Queued for the next break: “Rain by six.”' });
  assert.deepEqual(
    skillRunToast('Weather', { ...held, spoken: null }),
    { tone: 'ok', message: 'Weather queued for the next break' },
  );
});

test('a skill with nothing to say is an info toast with the route\'s reason', () => {
  assert.deepEqual(
    skillRunToast('News', { aired: false, queued: false, deferred: false, spoken: null, reason: 'the feed was empty' }),
    { tone: 'info', message: 'News stayed silent — the feed was empty' },
  );
  assert.deepEqual(
    skillRunToast('News', { aired: false }),
    { tone: 'info', message: 'News stayed silent — nothing usable to speak from' },
  );
});

test('a line that went to air quotes it, or names the skill when none came back', () => {
  assert.deepEqual(
    skillRunToast('Curiosity', { aired: true, queued: true, deferred: false, spoken: 'Octopuses have three hearts.' }),
    { tone: 'ok', message: 'On air: “Octopuses have three hearts.”' },
  );
  assert.deepEqual(skillRunToast('Curiosity', {}), { tone: 'ok', message: 'Curiosity fired' });
});

test('queued without deferred is an aired line, not a held one', () => {
  assert.equal(skillRunToast('Weather', { aired: true, queued: true, deferred: false }).message, 'Weather fired');
});
