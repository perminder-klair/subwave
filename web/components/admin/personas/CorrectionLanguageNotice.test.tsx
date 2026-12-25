import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { CorrectionLanguageNotice } from './CorrectionLanguageNotice';
import { personaFromSettings } from './helpers';
import { settingsKeys, type CorrectionLanguagesResponse } from '../settings/queries';
import type { PersonasFormValues } from './types';

const persona = (language: string) => ({ ...personaFromSettings({ id: 'p_mx', name: 'Manolo X', soul: 'Warm.' }, []), language });

// Rendered once with the answer the controller would give already cached, as
// the static render runs no effects and no fetch.
function render(saved: string, typed: string, answer: CorrectionLanguagesResponse | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  if (answer) client.setQueryData(settingsKeys.correctionLanguages(saved, typed), answer);
  function Form() {
    const form = useForm<PersonasFormValues>({ defaultValues: { personas: [persona(saved)], djPrompts: [] } });
    return createElement(CorrectionLanguageNotice, {
      control: form.control,
      personaId: 'p_mx',
      language: typed,
      adminFetch: (() => { throw new Error('no fetch in a static render'); }) as never,
    });
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Form)));
}

const greekToEnglish: CorrectionLanguagesResponse = {
  languages: [],
  change: { from: { code: 'el', label: 'Greek' }, to: { code: 'en', label: 'English' }, stopping: 3, starting: 1, everyLanguage: 2 },
};

test('a DJ moving from Greek to English is told which rules stop, start and follow', () => {
  const html = render('Greek', 'English', greekToEnglish);
  assert.match(html, /3 rules set for Greek will stop applying to this DJ/);
  assert.match(html, /1 rule set for English will start applying/);
  assert.match(html, /2 rules for every language will now apply to English lines too/);
  assert.match(html, /href="\/admin\/moods\?tab=speech"/);
});

test('no notice while the language is unchanged, or when no rule is concerned', () => {
  assert.equal(render('Greek', 'Greek', greekToEnglish), '');
  const none: CorrectionLanguagesResponse = {
    languages: [],
    change: { from: { code: 'el', label: 'Greek' }, to: { code: 'en', label: 'English' }, stopping: 0, starting: 0, everyLanguage: 0 },
  };
  assert.equal(render('Greek', 'English', none), '');
  // One language written two ways: the controller answers no change.
  assert.equal(render('Greek', 'Ελληνικά', { languages: [], change: null }), '');
});

test('a language the station cannot place says only every-language rules will apply', () => {
  const html = render('Greek', 'Klingon', {
    languages: [],
    change: { from: { code: 'el', label: 'Greek' }, to: { code: null, label: 'Klingon' }, stopping: 2, starting: 0, everyLanguage: 0 },
  });
  assert.match(html, /2 rules set for Greek will stop applying/);
  assert.match(html, /Klingon is not a language the station recognises/);
});
