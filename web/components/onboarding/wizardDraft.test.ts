// What a reload of the wizard keeps (wizardDraft.ts): the answers given, never
// a password or key, and the step that needs one typed again.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DATA, STEP_ORDER, type StepId, type WizardData } from './useWizard';
import { musicFromSaved } from './wizardMusic';
import { answersOf, reopenAt, secretsTyped, withAnswers, type WizardDraft } from './wizardDraft';

const jf = { plugin: 'jellyfin', config: { url: 'http://jf', apiKey: 'JF-SECRET' }, secretsSet: [] };
const FULL: WizardData = {
  ...DEFAULT_DATA,
  dj: { ...DEFAULT_DATA.dj, stationName: 'Inkwell FM' },
  navidrome: { url: 'http://nd', user: 'u', pass: 'ND-SECRET' },
  llm: { ...DEFAULT_DATA.llm, provider: 'openai', model: 'm', apiKey: 'LLM-SECRET' },
  tts: { ...DEFAULT_DATA.tts, cloud: { ...DEFAULT_DATA.tts.cloud, enabled: true, apiKey: 'TTS-SECRET' } },
  apiKeys: { X: 'ENV-SECRET' },
};
const JELLY: WizardData = { ...FULL, music: { ...DEFAULT_DATA.music, mode: 'router', sources: [jf], label: 'Jellyfin', secretKeys: ['apiKey'] } };

test('no password or key is ever kept', () => {
  for (const data of [FULL, JELLY]) {
    const kept = JSON.stringify(answersOf(data, STEP_ORDER));
    assert.doesNotMatch(kept, /SECRET/);
    assert.match(kept, /Inkwell FM/);
    assert.match(kept, /http:\/\/nd/);
  }
  assert.match(JSON.stringify(answersOf(JELLY, STEP_ORDER)), /http:\/\/jf/);
});

test('only the steps gone through are kept', () => {
  assert.deepEqual(Object.keys(answersOf(FULL, ['dj'])), ['dj', 'locationGuessed']);
  assert.deepEqual(answersOf(FULL, []), {});
});

test('a typed password or key marks its step, a blank one does not', () => {
  assert.deepEqual(secretsTyped(FULL, STEP_ORDER), ['navidrome', 'llm', 'tts']);
  assert.deepEqual(secretsTyped(JELLY, ['dj', 'navidrome']), ['navidrome']);
  assert.deepEqual(secretsTyped(FULL, ['dj']), []);
  assert.deepEqual(secretsTyped(DEFAULT_DATA, STEP_ORDER), []);
});

test('the wizard opens where it was, or on the first step that needs its password again', () => {
  const draft = (step: StepId, retype: StepId[]): WizardDraft => ({ v: 1, at: '', answered: [], retype, step, reached: 'review', data: {} });
  assert.deepEqual(reopenAt(draft('tts', []), STEP_ORDER), { step: 3, reached: 4 });
  assert.deepEqual(reopenAt(draft('tts', ['llm', 'navidrome']), STEP_ORDER), { step: 1, reached: 1 });
  assert.deepEqual(reopenAt(draft('dj', ['navidrome']), STEP_ORDER), { step: 0, reached: 1 });
});

test('music that was not changed stays the station\'s own, a combination included', () => {
  const plex = { plugin: 'plex', config: { url: 'http://px' }, secretsSet: ['token'] };
  const data = { ...DEFAULT_DATA, music: musicFromSaved({ mode: 'router', merge: true, sources: [{ ...jf, config: { url: 'http://jf' } }, plex] }, null) };
  const reload = (d: WizardData) => withAnswers(data, JSON.parse(JSON.stringify(answersOf(d, ['dj', 'navidrome']))));
  assert.equal(reload(data).music, data.music);
  const changed = reload({ ...data, music: { ...data.music, mode: 'navidrome', label: '' } });
  assert.equal(changed.music.mode, 'navidrome');
  assert.equal(changed.music.saved, data.music.saved);
});
