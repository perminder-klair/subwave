// A speech correction limited to one language (audio/correction-language.ts):
// it applies only to lines voiced in that language, a rule without one to
// every line as before, and the field survives a save and a cold load.
// Run: `npm test -- correction-language`.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { coldLoadSettings } from './test-utils/settings.js';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-correction-language-'));
process.env.STATE_DIR = stateRoot;

const { normalizeForSpeech } = await import('../src/audio/speech-text.js');
const {
  correctionLanguageOf, correctionLanguagesOnAir, correctionLanguageChange, correctionsForLine,
} = await import('../src/audio/correction-language.js');
const { normalizeTtsCorrections, validateTtsCorrectionsStrict } = await import('../src/settings/vocab.js');
const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');

// The station's own case: a Greek respelling of a host's name.
const GREEK_NAME = { from: 'Manolo X', to: 'Μανόλο Ίξ', language: 'el' };
const EVERYWHERE = { from: 'GHz', to: 'gigahertz' };

test('a rule set for Greek respells a Greek line and leaves an English one alone', () => {
  const rules = [GREEK_NAME];
  assert.equal(normalizeForSpeech('Next up, Manolo X.', rules, 'English'), 'Next up, Manolo X.');
  assert.equal(normalizeForSpeech('Next up, Manolo X.', rules, ''), 'Next up, Manolo X.');
  assert.equal(normalizeForSpeech('Ακούτε τον Manolo X.', rules, 'Greek'), 'Ακούτε τον Μανόλο Ίξ.');
  assert.equal(normalizeForSpeech('Ακούτε τον Manolo X.', rules, 'Ελληνικά'), 'Ακούτε τον Μανόλο Ίξ.');
});

test('a rule without a language applies to every line, as before the field', () => {
  for (const lang of ['', 'English', 'Greek', 'Klingon']) {
    assert.match(normalizeForSpeech('5 GHz', [EVERYWHERE], lang), /gigahertz/, lang);
  }
});

test('the station voices (no language) speak English, so an English rule reaches them', () => {
  const rule = { from: 'DJ', to: 'deejay', language: 'en' };
  assert.equal(normalizeForSpeech('Your DJ tonight', [rule], ''), 'Your deejay tonight');
  assert.equal(normalizeForSpeech('Your DJ tonight', [rule], 'Greek'), 'Your DJ tonight');
});

test('a line in a language the matcher cannot place gets only the every-language rules', () => {
  const rules = [GREEK_NAME, { from: 'Manolo X', to: 'Manolo Ex', language: 'en' }, EVERYWHERE];
  assert.equal(normalizeForSpeech('Manolo X at 5 GHz', rules, 'Klingon'), 'Manolo X at 5 gigahertz');
});

test('a rule language nobody can place matches no line, never every line', () => {
  const rules = [{ from: 'Manolo X', to: 'nope', language: 'Klingonese' }];
  for (const lang of ['', 'English', 'Greek', 'Klingonese']) {
    assert.equal(normalizeForSpeech('Manolo X', rules, lang), 'Manolo X', lang);
  }
});

test('languages compare by base code: names, native names, codes and regions agree', () => {
  for (const x of ['Greek', 'Ελληνικά', 'el', 'Greek (Cyprus)', 'ell']) assert.equal(correctionLanguageOf(x), 'el', x);
  for (const x of ['', 'English', 'en', 'en-GB']) assert.equal(correctionLanguageOf(x), 'en', x);
  assert.equal(correctionLanguageOf('pt-BR'), 'pt');
  assert.equal(correctionLanguageOf('Klingon'), null);
});

test('load path: a language is stored as its code, a blank one as no field, an unknown one as written', () => {
  assert.deepEqual(
    normalizeTtsCorrections([
      { from: 'a', to: 'b', language: 'Greek' },
      { from: 'c', to: 'd', language: '  ' },
      { from: 'e', to: 'f' },
      { from: 'g', to: 'h', language: 'Klingonese' },
      { from: 'i', to: 'j', language: 42 },
    ]),
    [
      { from: 'a', to: 'b', language: 'el' },
      { from: 'c', to: 'd' },
      { from: 'e', to: 'f' },
      { from: 'g', to: 'h', language: 'Klingonese' },
      { from: 'i', to: 'j' },
    ],
  );
});

test('save path: a name or code is stored as the code; an unknown language is refused', () => {
  assert.deepEqual(
    validateTtsCorrectionsStrict([
      { from: 'a', to: 'b', language: 'Ελληνικά' },
      { from: 'c', to: 'd', language: 'en' },
      { from: 'e', to: 'f', language: '' },
      { from: 'g', to: 'h', language: null },
      { from: 'i', to: 'j' },
    ]),
    [
      { from: 'a', to: 'b', language: 'el' },
      { from: 'c', to: 'd', language: 'en' },
      { from: 'e', to: 'f' },
      { from: 'g', to: 'h' },
      { from: 'i', to: 'j' },
    ],
  );
  assert.throws(
    () => validateTtsCorrectionsStrict([{ from: 'a', to: 'b' }, { from: 'c', to: 'd', language: 'Klingonese' }]),
    /tts\.corrections\[1\]\.language "Klingonese" is not a language/,
  );
  assert.throws(() => validateTtsCorrectionsStrict([{ from: 'a', to: 'b', language: 7 }]), /language must be a string/);
});

test('a rule language survives a save and a controller restart', async () => {
  await coldLoadSettings({});
  await settings.update({ tts: { corrections: [{ from: 'Manolo X', to: 'Μανόλο Ίξ', language: 'Greek' }, EVERYWHERE] } });
  setCache(null);
  await settings.load();
  assert.deepEqual(settings.get().tts.corrections, [{ from: 'Manolo X', to: 'Μανόλο Ίξ', language: 'el' }, EVERYWHERE]);
});

test('a list saved before the field loads unchanged, with no language key added', async () => {
  const s = await coldLoadSettings({ tts: { corrections: [{ from: 'Hozier', to: 'Ho-zeer' }] } });
  assert.deepEqual(s.tts.corrections, [{ from: 'Hozier', to: 'Ho-zeer' }]);
  assert.equal('language' in s.tts.corrections[0], false);
});

test('the pick list: English always, then each main language once, a mix and an unknown left out', () => {
  const list = correctionLanguagesOnAir([
    { name: 'Manolo X', language: 'Greek', alsoSpeaks: 'French' },
    { name: 'Tom Avro', language: '' },
    { name: 'Eleni', language: 'Ελληνικά' },
    { name: 'Worf', language: 'Klingon' },
  ]);
  assert.deepEqual(list, [
    { code: 'en', label: 'English', personas: ['Tom Avro'] },
    { code: 'el', label: 'Greek', personas: ['Manolo X', 'Eleni'] },
  ]);
  assert.deepEqual(correctionLanguagesOnAir([]), [{ code: 'en', label: 'English', personas: [] }]);
});

test('a persona language change counts the rules that stop, start and stay', () => {
  const rules = [GREEK_NAME, { from: 'DJ', to: 'ντιτζέι', language: 'el' }, { from: 'EP', to: 'ee-pee', language: 'en' }, EVERYWHERE];
  assert.deepEqual(correctionLanguageChange('Greek', 'English', rules), {
    from: { code: 'el', label: 'Greek' },
    to: { code: 'en', label: 'English' },
    stopping: 2,
    starting: 1,
    everyLanguage: 1,
  });
  // One language however it is written: no change.
  assert.equal(correctionLanguageChange('Greek', 'Ελληνικά', rules), null);
  assert.equal(correctionLanguageChange('', 'English', rules), null);
  // To a language nobody can place: its rules stop, none start.
  assert.deepEqual(correctionLanguageChange('Greek', 'Klingon', rules)?.to, { code: null, label: 'Klingon' });
  assert.equal(correctionLanguageChange('Greek', 'Klingon', rules)?.starting, 0);
});

test('the admin test reads a line as one language in a voice that speaks another', () => {
  // A Greek voice reading a line as English: the line language picks the rules,
  // and the voice's own language never filters them a second time.
  const englishName = { from: 'Manolo X', to: 'Manolo Ex', language: 'en' };
  const rules = [GREEK_NAME, englishName, EVERYWHERE];
  const asEnglish = correctionsForLine(rules, 'en');
  assert.deepEqual(asEnglish, [{ from: 'Manolo X', to: 'Manolo Ex' }, { from: 'GHz', to: 'gigahertz' }]);
  assert.equal(normalizeForSpeech('Manolo X at 5 GHz', asEnglish, 'Greek'), 'Manolo Ex at 5 gigahertz');
  // And read as Greek by an English voice, the Greek rule applies.
  const asGreek = correctionsForLine(rules, 'Ελληνικά');
  assert.equal(normalizeForSpeech('Manolo X', asGreek, 'English'), 'Μανόλο Ίξ');
  // A line language the matcher cannot place gets only the all-language rules.
  assert.deepEqual(correctionsForLine(rules, 'Klingonese'), [{ from: 'GHz', to: 'gigahertz' }]);
});
